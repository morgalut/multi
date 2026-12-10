#!/usr/bin/env bash
# DISPOSABLE Stage 00 isolation feasibility probes (Linux). Not production code.
# Re-runs every probe recorded in docs/feasibility/isolation.md and prints one
# "PASS|FAIL|INFO|BLOCKED <id> <description> :: <evidence>" line per check.
# Requirements: bash, /usr/bin/bwrap, python3, coreutils, procps; cargo (optional, for P4b/P6b/P7b).
# Safety: no sudo, no system setting changes, no outbound traffic except two blocked
# connection attempts from inside an --unshare-net sandbox (TCP connect only, no payload).
# Exit status: number of FAIL lines (0 = all mandatory checks passed).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
FAILS=0
res() { local s=$1 id=$2; shift 2; echo "$s $id $*"; [ "$s" = FAIL ] && FAILS=$((FAILS + 1)); return 0; }

WORK="$(mktemp -d /tmp/agentstudio-iso.XXXXXX)"
ORIG="$WORK/original"; SCRATCH="$WORK/scratch"
PIDS_TO_CLEAN=()
cleanup() {
  for p in "${PIDS_TO_CLEAN[@]:-}"; do [ -n "$p" ] && kill -KILL "$p" 2>/dev/null; done
  pkill -KILL -f 'sleep 30[0-9]\.4242' 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

cp -a "$HERE/fixture/original" "$ORIG"
cp -a "$ORIG" "$SCRATCH"
ORIG_HASH_BEFORE="$(cd "$ORIG" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)"

# Baseline strict profile: argv only, all namespaces, clean env, ro system, rw scratch only.
SB=(/usr/bin/bwrap --unshare-all --unshare-user --disable-userns --assert-userns-disabled
    --die-with-parent --new-session
    --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib
    --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin
    --proc /proc --dev /dev --tmpfs /tmp
    --clearenv --setenv PATH /usr/bin --setenv HOME /work --setenv LANG C.UTF-8
    --bind "$SCRATCH" /work --chdir /work)

echo "== environment"
echo "INFO E0 kernel=$(uname -r) arch=$(uname -m) bwrap=$(/usr/bin/bwrap --version 2>&1) $(ls -l /usr/bin/bwrap | awk '{print $1, $3}')"
echo "INFO E0 lsm=$(cat /sys/kernel/security/lsm 2>/dev/null) userns_clone=$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null) apparmor_restrict_unprivileged_userns=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)"
echo "INFO E0 caller_apparmor_label=$(cat /proc/self/attr/current 2>/dev/null) bwrap_profile_installed=$([ -e /etc/apparmor.d/bwrap-userns-restrict ] && echo yes || echo no) cgroupfs=$(stat -fc %T /sys/fs/cgroup)"

echo "== P1 namespace creation"
out=$("${SB[@]}" sh -c 'echo uid_map=$(cat /proc/self/uid_map | tr -s " "); echo pid=$$; grep -E "^(CapEff|NoNewPrivs)" /proc/self/status | tr -s "\t" " " | tr "\n" " "; echo label=$(cat /proc/self/attr/current)' 2>&1); rc=$?
[ $rc -eq 0 ] && res PASS P1a "bwrap --unshare-all (user,mnt,net,pid,ipc,uts,cgroup) works unprivileged" ":: rc=$rc $(echo $out)" \
              || res FAIL P1a "bwrap --unshare-all failed" ":: rc=$rc $out"
out=$(unshare -r -n true 2>&1); rc=$?
res INFO P1b "raw 'unshare -r -n' from current AppArmor context" ":: rc=$rc ${out:-ok}"
if command -v aa-exec >/dev/null && aa-exec -p unconfined -- true 2>/dev/null; then
  out=$(aa-exec -p unconfined -- sh -c 'unshare -r -n true' 2>&1); rc=$?
  res INFO P1c "raw 'unshare -r -n' from an unconfined parent (normal terminal context)" ":: rc=$rc ${out:-ok}"
  out=$(aa-exec -p unconfined -- sh -c '"$@" sh -c "cat /proc/self/attr/current; grep CapEff /proc/self/status | tr -s \"\t\" \" \""' _ "${SB[@]}" 2>&1); rc=$?
  [ $rc -eq 0 ] && res PASS P1d "/usr/bin/bwrap from an unconfined parent (AppArmor bwrap profile attaches)" ":: rc=$rc $(echo $out)" \
                || res FAIL P1d "/usr/bin/bwrap from unconfined parent failed" ":: rc=$rc $out"
  cp /usr/bin/bwrap "$WORK/bwrap-copy"
  out=$(aa-exec -p unconfined -- sh -c '"$0" --unshare-all --ro-bind /usr /usr --symlink usr/lib64 /lib64 --dev /dev true' "$WORK/bwrap-copy" 2>&1); rc=$?
  res INFO P1e "copied/bundled bwrap binary (no AppArmor attachment) from unconfined parent" ":: rc=$rc $out"
else
  res INFO P1c "aa-exec unavailable; unconfined-parent context not tested" ""
fi

echo "== P2 filesystem / env exposure"
export AGENTSTUDIO_FAKE_SECRET="fake-secret-value-not-real"
out=$("${SB[@]}" sh -c 'echo scratch-write > /work/written.txt && echo ok' 2>&1); rc=$?
[ $rc -eq 0 ] && [ "$(cat "$SCRATCH/written.txt" 2>/dev/null)" = scratch-write ] \
  && res PASS P2a "sandbox can write scratch (/work) and host sees it" ":: rc=$rc" \
  || res FAIL P2a "scratch write failed" ":: rc=$rc $out"
out=$("${SB[@]}" sh -c "ls -d '$ORIG' 2>&1; echo x > '$ORIG/README.txt'" 2>&1); rc=$?
[ $rc -ne 0 ] && res PASS P2b "original path not mounted -> write fails" ":: rc=$rc $(echo $out)" \
              || res FAIL P2b "original writable from sandbox" ":: rc=$rc $out"
out=$("${SB[@]}" --ro-bind "$ORIG" /orig sh -c 'echo x > /orig/README.txt; r1=$?; mount -o remount,rw /orig 2>&1; r2=$?; echo r1=$r1 r2=$r2' 2>&1); rc=$?
echo "$out" | grep -q 'r1=[1-9].* r2=[1-9]' && res PASS P2c "original ro-bound -> write and remount,rw both fail" ":: $(echo $out)" \
  || res FAIL P2c "ro-bound original was writable/remountable" ":: $out"
ORIG_HASH_AFTER="$(cd "$ORIG" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)"
[ "$ORIG_HASH_BEFORE" = "$ORIG_HASH_AFTER" ] && res PASS P2d "original tree hash unchanged" ":: $ORIG_HASH_BEFORE == $ORIG_HASH_AFTER" \
  || res FAIL P2d "original tree hash changed" ":: $ORIG_HASH_BEFORE != $ORIG_HASH_AFTER"
SOCK="${SSH_AUTH_SOCK:-/run/user/$(id -u)/ssh-agent.sock}"
out=$("${SB[@]}" sh -c "for p in '$HOME' '$HOME/.ssh' '$HOME/.gitconfig' '$SOCK' /run/user/$(id -u) /var/run/docker.sock /run/docker.sock /etc/passwd; do [ -e \"\$p\" ] && echo VISIBLE:\$p || echo absent:\$p; done" 2>&1)
echo "$out" | grep -q VISIBLE && res FAIL P2e "sensitive host paths visible" ":: $(echo $out)" \
  || res PASS P2e "HOME, ~/.ssh, ~/.gitconfig, SSH agent socket, XDG_RUNTIME_DIR, docker sockets absent" ":: $(echo $out)"
out=$("${SB[@]}" env 2>&1)
if echo "$out" | grep -q -E 'AGENTSTUDIO_FAKE_SECRET|SSH_AUTH_SOCK|DBUS_SESSION|VSCODE'; then
  res FAIL P2f "env leaked" ":: $(echo $out)"
else
  res PASS P2f "env scrubbed (--clearenv + allowlist); planted AGENTSTUDIO_FAKE_SECRET absent" ":: env=[$(echo $out)]"
fi
unset AGENTSTUDIO_FAKE_SECRET

echo "== P3 network denial"
PORT=$((20000 + RANDOM % 20000))
python3 -I -c "
import socket,sys
s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.1', $PORT)); s.listen(8)
a=socket.socket(socket.AF_UNIX); a.bind('\0agentstudio-probe-$PORT'); a.listen(8)
import time; time.sleep(30)
" & PIDS_TO_CLEAN+=($!)
sleep 0.7
out=$(timeout 3 bash -c "exec 3<>/dev/tcp/127.0.0.1/$PORT && echo connected" 2>&1); rc=$?
[ $rc -eq 0 ] && res INFO P3a "control: host can reach its own localhost listener" ":: rc=$rc $out" \
              || res FAIL P3a "control: host listener not reachable; P3 inconclusive" ":: rc=$rc $out"
out=$("${SB[@]}" timeout 3 bash -c "exec 3<>/dev/tcp/127.0.0.1/$PORT && echo CONNECTED" 2>&1); rc=$?
[ $rc -ne 0 ] && ! echo "$out" | grep -q CONNECTED && res PASS P3b "sandbox cannot reach host localhost listener" ":: rc=$rc $(echo $out)" \
  || res FAIL P3b "sandbox reached host localhost" ":: rc=$rc $out"
out=$("${SB[@]}" timeout 5 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443 && echo CONNECTED' 2>&1); rc=$?
[ $rc -ne 0 ] && ! echo "$out" | grep -q CONNECTED && res PASS P3c "sandbox cannot reach external IP 1.1.1.1:443" ":: rc=$rc $(echo $out)" \
  || res FAIL P3c "sandbox reached external network" ":: rc=$rc $out"
out=$("${SB[@]}" python3 -I -c "
import socket
a=socket.socket(socket.AF_UNIX)
try:
    a.connect('\0agentstudio-probe-$PORT'); print('CONNECTED')
except OSError as e: print('denied', e)
" 2>&1); rc=$?
echo "$out" | grep -q CONNECTED && res FAIL P3d "sandbox reached host abstract unix socket" ":: $out" \
  || res PASS P3d "sandbox cannot reach host abstract unix socket (netns-scoped)" ":: rc=$rc $out"
out=$("${SB[@]}" cat /proc/net/dev 2>&1 | awk 'NR>2{print $1}' | tr '\n' ' ')
res INFO P3e "interfaces inside sandbox" ":: $out"

echo "== P4 process-tree cancellation"
# P4a: kill bwrap itself (SIGKILL). The sandbox pid namespace init dies -> kernel kills the whole namespace.
"${SB[@]}" sh -c 'setsid sleep 301.4242 & sleep 301.4242 & (sleep 301.4242 &) ; wait' & BW=$!
sleep 1.2
n_before=$(pgrep -fc 'sleep 301\.4242' || true)
kill -KILL "$BW"; wait "$BW" 2>/dev/null; sleep 0.7
n_after=$(pgrep -fc 'sleep 301\.4242' || true)
[ "$n_before" -ge 3 ] && [ "$n_after" -eq 0 ] && res PASS P4a "SIGKILL bwrap -> pid-ns teardown kills all grandchildren (incl. setsid/double-fork)" ":: before=$n_before after=$n_after" \
  || res FAIL P4a "survivors after killing bwrap" ":: before=$n_before after=$n_after"
# P4b: kill the *parent* of bwrap (simulated broker crash) -> --die-with-parent.
bash -c "\"\$@\" & wait" _ "${SB[@]}" sh -c 'setsid sleep 302.4242 & sleep 302.4242 & wait' & PARENT=$!
sleep 1.2
n_before=$(pgrep -fc 'sleep 302\.4242' || true)
kill -KILL "$PARENT"; wait "$PARENT" 2>/dev/null; sleep 0.7
n_after=$(pgrep -fc 'sleep 302\.4242' || true)
[ "$n_before" -ge 2 ] && [ "$n_after" -eq 0 ] && res PASS P4b "SIGKILL broker-parent -> --die-with-parent tears down sandbox tree" ":: before=$n_before after=$n_after" \
  || res FAIL P4b "survivors after killing bwrap's parent" ":: before=$n_before after=$n_after"
# P4c: negative control WITHOUT a pid namespace: process-group kill misses a setsid grandchild.
setsid sh -c 'setsid sleep 303.4242 & sleep 303.4242 & wait' & PG=$!
sleep 0.8
n_before=$(pgrep -fc 'sleep 303\.4242' || true)
kill -KILL -- "-$PG" 2>/dev/null; wait "$PG" 2>/dev/null; sleep 0.5
n_after=$(pgrep -fc 'sleep 303\.4242' || true)
res INFO P4c "control: process-group kill without pid ns (expected to leak setsid child)" ":: before=$n_before after=$n_after"
pkill -KILL -f 'sleep 303\.4242' 2>/dev/null
# P4d: Rust std-only probe: pidfd_send_signal(SIGKILL) to the direct bwrap child only.
PROBE="$HERE/probe-rs/target/release/isolation-probe"
if command -v cargo >/dev/null && (cd "$HERE/probe-rs" && cargo build --offline --release -q 2>/dev/null); then
  out=$("$PROBE" killtree 'sleep 304.4242' "${SB[@]}" sh -c 'setsid sleep 304.4242 & sleep 304.4242 & wait' 2>&1); rc=$?
  [ $rc -eq 0 ] && res PASS P4d "Rust pidfd kill of bwrap child leaves no survivors" ":: $(echo "$out" | grep -E 'before kill|survivors_after' | tr '\n' ' ')" \
                || res FAIL P4d "Rust pidfd kill left survivors" ":: $out"
else
  res BLOCKED P4d "cargo build unavailable; Rust pidfd probe skipped" ""
fi

echo "== P5 resource limits"
out=$(prlimit --fsize=1048576 "${SB[@]}" sh -c 'dd if=/dev/zero of=/work/big bs=1M count=4 2>&1; echo dd_rc=$?' 2>&1); rc=$?
sz=$(stat -c %s "$SCRATCH/big" 2>/dev/null || echo 0); rm -f "$SCRATCH/big"
[ "$sz" -le 1048576 ] && res PASS P5a "RLIMIT_FSIZE=1MiB enforced inside sandbox" ":: size=$sz $(echo $out | tail -c 200)" \
  || res FAIL P5a "RLIMIT_FSIZE not enforced" ":: size=$sz $out"
out=$(prlimit --as=268435456 "${SB[@]}" python3 -I -c 'm="ALLOC"; b=bytearray(512*1024*1024); print(m+"_DONE")' 2>&1); rc=$?
echo "$out" | grep -q ALLOC_DONE && res FAIL P5b "RLIMIT_AS not enforced" ":: $out" \
  || res PASS P5b "RLIMIT_AS=256MiB blocks 512MiB allocation" ":: rc=$rc $(echo "$out" | tail -1)"
start=$(date +%s)
out=$(prlimit --cpu=1 "${SB[@]}" sh -c 'while :; do :; done' 2>&1); rc=$?
el=$(( $(date +%s) - start ))
[ $rc -ne 0 ] && [ $el -le 5 ] && res PASS P5c "RLIMIT_CPU=1s kills busy loop" ":: rc=$rc (128+signal) elapsed=${el}s" \
  || res FAIL P5c "RLIMIT_CPU not enforced" ":: rc=$rc elapsed=${el}s"
out=$(prlimit --nproc=12 "${SB[@]}" true 2>&1); rc=$?
res INFO P5d "RLIMIT_NPROC=12 applied to bwrap itself (host uid process count applies at clone)" ":: rc=$rc $out"
out=$("${SB[@]}" prlimit --nproc=12 /usr/bin/bash -c 'for i in {1..30}; do sleep 3 & done' 2>&1); rc=$?
echo "$out" | grep -q 'Resource temporarily unavailable' && res PASS P5e0 "RLIMIT_NPROC=12 set inside sandbox -> fork EAGAIN" ":: rc=$rc $(echo "$out" | sort -u | tr '\n' ' ' | tail -c 200)" \
  || res FAIL P5e0 "RLIMIT_NPROC inside sandbox not enforced" ":: rc=$rc $out"
out=$("${SB[@]}" prlimit --nproc=40 /usr/bin/bash -c 'for i in {1..30}; do sleep 3 & done; n=0; for p in /proc/[0-9]*; do n=$((n+1)); done; echo procs_in_ns=$n' 2>&1); rc=$?
res INFO P5e1 "RLIMIT_NPROC=40 inside sandbox while host uid has $(ps -u "$(id -u)" --no-headers | wc -l) processes (=> counted per user namespace)" ":: rc=$rc $out"
if command -v systemd-run >/dev/null; then
  echo "INFO P5e user-delegated cgroup controllers: $(cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers 2>&1)"
  out=$(systemd-run --user --scope -q -p MemoryMax=64M -p MemorySwapMax=0 -- "${SB[@]}" python3 -I -c 'b=bytearray(256*1024*1024); b[::4096]=b"x"*(len(b)//4096); m="ALLOC"; print(m+"_DONE")' 2>&1); rc=$?
  echo "$out" | grep -q ALLOC_DONE && res FAIL P5f "cgroup MemoryMax not enforced" ":: rc=$rc $out" \
    || { [ $rc -ne 0 ] && res PASS P5f "systemd-run --user --scope MemoryMax=64M OOM-kills sandboxed 256MiB touch" ":: rc=$rc $(echo $out | tail -c 200)" \
         || res BLOCKED P5f "systemd-run --user scope unavailable" ":: rc=$rc $out"; }
  out=$(systemd-run --user --scope -q -p TasksMax=8 -- "${SB[@]}" sh -c 'n=0; for i in $(seq 1 30); do sleep 2 & n=$((n+1)); done 2>&1 | tail -1; echo running=$(jobs -p | wc -l)' 2>&1); rc=$?
  echo "$out" | grep -q -i -E 'fork|resource' && res PASS P5g "cgroup TasksMax=8 limits process count" ":: rc=$rc $(echo $out | tail -c 200)" \
    || res INFO P5g "cgroup TasksMax result" ":: rc=$rc $(echo $out | tail -c 300)"
else
  res BLOCKED P5f "systemd-run not available" ""
fi

echo "== P6 symlink escape"
ln -s "$ORIG/README.txt" "$SCRATCH/abs-to-original"
ln -s "$HOME/.ssh" "$SCRATCH/to-home-ssh"
ln -s ../original/README.txt "$SCRATCH/rel-to-original"
out=$("${SB[@]}" sh -c 'for l in abs-to-original to-home-ssh rel-to-original; do if cat /work/$l >/dev/null 2>&1 || ls /work/$l/ >/dev/null 2>&1; then echo RESOLVED:$l; else echo unresolved:$l; fi; done; echo x > /work/abs-to-original 2>&1; echo write_rc=$?' 2>&1)
echo "$out" | grep -q RESOLVED && res FAIL P6a "symlink resolved to host path inside sandbox" ":: $(echo $out)" \
  || res PASS P6a "absolute/relative/home symlinks in scratch do not resolve inside sandbox" ":: $(echo $out)"
# Writing through a dangling symlink creates the target *inside the sandbox view* (tmpfs /tmp or ENOENT); never on host.
[ "$ORIG_HASH_BEFORE" = "$(cd "$ORIG" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)" ] \
  && res PASS P6b "original unchanged after symlink write attempt" "" || res FAIL P6b "original changed via symlink" ""
if [ -x "$PROBE" ]; then
  out=$("$PROBE" openat2 "$SCRATCH" abs-to-original 2>&1; "$PROBE" openat2 "$SCRATCH" rel-to-original 2>&1; "$PROBE" openat2 "$SCRATCH" src/main.rs 2>&1)
  echo "$out" | sed 's/^/INFO P6c /'
  if echo "$out" | grep -E 'rel=(abs|rel)-to-original resolve=RESOLVE_BENEATH' | grep -q OPENED || ! echo "$out" | grep 'rel=src/main.rs resolve=RESOLVE_BENEATH|' | grep -q OPENED; then
    res FAIL P6c "host-side openat2 RESOLVE_BENEATH did not behave as required" ""
  else
    res PASS P6c "host-side openat2(RESOLVE_BENEATH|NO_SYMLINKS) blocks escapes, allows in-tree file (kernel $(uname -r) >= 5.6)" ""
  fi
fi

echo "== P7 seccomp / landlock / nested userns"
/usr/bin/bwrap --help 2>&1 | grep -q -- '--seccomp' && res INFO P7a "bwrap supports --seccomp FD / --add-seccomp-fd FD (BPF program supplied by caller)" ":: kernel actions_avail=$(cat /proc/sys/kernel/seccomp/actions_avail 2>/dev/null) libseccomp=$(ls /usr/lib/x86_64-linux-gnu/libseccomp.so.* 2>/dev/null | head -1)"
out=$("${SB[@]}" sh -c 'grep -E "^(Seccomp|NoNewPrivs)" /proc/self/status | tr -s "\t" " " | tr "\n" " "; unshare -U true 2>&1; echo nested_userns_rc=$?' 2>&1)
echo "$out" | grep -q 'nested_userns_rc=0' && res FAIL P7b "nested user namespace possible despite --disable-userns" ":: $(echo $out)" \
  || res PASS P7b "--disable-userns blocks nested userns; NoNewPrivs=1 (no seccomp filter loaded by default)" ":: $(echo $out)"
[ -x "$PROBE" ] && res INFO P7c "landlock" ":: $("$PROBE" landlock 2>&1)"

echo "== summary: FAIL count=$FAILS"
exit "$FAILS"
