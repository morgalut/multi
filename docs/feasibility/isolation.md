# Stage 00 feasibility: Linux OS isolation for strict execution

Status: **proposed** (Stage 00 evidence; not accepted). Scope: DESIGN.md §2.1, §4.1, §4.2, §4.3.
Related ADR: [`docs/adr/0004-linux-isolation.md`](../adr/0004-linux-isolation.md).
Reproduce: `bash prototypes/isolation/run-probes.sh` (exit status = number of FAIL lines).
Evidence of the recorded run: `prototypes/isolation/evidence/run-probes-2026-12-08.txt` (24 PASS, 0 FAIL, 0 BLOCKED, exit 0). The username in absolute paths has been replaced with `$HOME` for privacy. No other output was edited.

All prototypes are disposable Stage 00 probes, not production code. They used no sudo, made no sysctl, AppArmor or package changes, and used no Docker. The only network activity was blocked TCP connect attempts from inside a network-denied sandbox.

## 1. Environment (observed)

| Item | Value |
|---|---|
| Kernel / arch | Linux 7.0.0-44-generic, x86_64 (Ubuntu) |
| bubblewrap | `/usr/bin/bwrap` 0.11.1, `-rwxr-xr-x root` (**not setuid**) |
| LSMs (`/sys/kernel/security/lsm`) | `lockdown,capability,landlock,yama,apparmor,bpf,ima,evm` |
| `kernel.unprivileged_userns_clone` | 1 |
| `kernel.apparmor_restrict_unprivileged_userns` | 1 (Ubuntu userns restriction **enforced**) |
| AppArmor profiles present | `/etc/apparmor.d/bwrap-userns-restrict` (profiles `bwrap`, `unpriv_bwrap`, attached by path `/usr/bin/bwrap`), `unprivileged_userns`, `code` (profile `vscode`, `flags=(unconfined)` + `userns`) |
| Caller label of probe shell | `vscode (unconfined)`: the probes were launched from a VS Code process tree |
| cgroup | cgroup v2 (`cgroup2fs`). Controllers delegated to `user@1000.service`: `cpu memory pids` |
| seccomp | `actions_avail = kill_process kill_thread trap errno user_notif trace log allow`. `libseccomp.so.2.6.0` installed |
| Landlock | ABI version **8** (via `landlock_create_ruleset(NULL,0,VERSION)`) |
| Other | util-linux `unshare` 2.41.3, `prlimit`, `systemd-run`, python3, rustc/cargo 1.100.1, node 22.22.1. Coreutils are uutils (Rust) builds (`/usr/bin/sleep -> /usr/lib/cargo/bin/coreutils/sleep`). Docker 29.1.3 socket exists at `/run/docker.sock` (`root:docker 0660`) and is **not** used. |

## 2. Probes and results

Base strict profile used by all sandbox probes (argv-only, no shell string at the broker boundary):

```
/usr/bin/bwrap --unshare-all --unshare-user --disable-userns --assert-userns-disabled
  --die-with-parent --new-session
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib
  --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin
  --proc /proc --dev /dev --tmpfs /tmp
  --clearenv --setenv PATH /usr/bin --setenv HOME /work --setenv LANG C.UTF-8
  --bind <scratch> /work --chdir /work  <argv...>
```

The original is never mounted, apart from one explicit `--ro-bind` variant in P2c. `/etc`, `/home`, `/run` and `/var` are not mounted.

### P1: Namespace creation under the Ubuntu AppArmor userns restriction

| ID | Command (abridged) | Result | Evidence |
|---|---|---|---|
| P1a | base profile, `sh -c 'cat /proc/self/uid_map; ...'` | **PASS** rc=0 | `uid_map= 1000 0 1`, `pid=2`, `CapEff: 0000000000000000`, `NoNewPrivs: 1`, `label=bwrap//&unpriv_bwrap (enforce)` |
| P1b | `unshare -r -n true` (from the `vscode` context) | INFO rc=0 | Works only because the `vscode` AppArmor profile grants `userns`. A manual `unshare -r -m` mount test also succeeded with `CapEff: 000001ffffffffff` inside the namespace. |
| P1c | `aa-exec -p unconfined -- sh -c 'unshare -r -n true'` (simulates a normal unconfined launcher) | INFO rc=1 | `unshare: write failed /proc/self/uid_map: Operation not permitted` |
| P1d | `aa-exec -p unconfined -- sh -c '<base profile> ...'` | **PASS** rc=0 | `bwrap//&unpriv_bwrap (enforce) CapEff: 0000000000000000`: system `/usr/bin/bwrap` attaches to its AppArmor profile |
| P1e | Copy of bwrap at a different path, from an unconfined parent | INFO rc=1 | `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted` |

Conclusion: the only primitive that works in **both** launch contexts is the distro's `/usr/bin/bwrap`, because its path-attached AppArmor profile allows userns. Raw `unshare(2)` from the Rust broker would work only when the broker inherits a permissive label such as `vscode`. A bundled or relocated bwrap binary fails. The adapter must exec the system bwrap by absolute path and must not ship its own copy.

### P2: Filesystem and environment exposure

| ID | Check | Result | Evidence |
|---|---|---|---|
| P2a | Write `/work/written.txt` (scratch); host sees it | **PASS** | rc=0, host content matches |
| P2b | Write original path (not mounted) | **PASS** (denied) | `cannot access '/tmp/agentstudio-iso.*/original': No such file or directory`, rc=2 |
| P2c | Original `--ro-bind` at `/orig`: write, then `mount -o remount,rw /orig` | **PASS** (both denied) | `cannot create /orig/README.txt: Read-only file system` r1=2. `mount: /orig: must be superuser to use mount.` r2=32 |
| P2d | sha256 of original tree before/after all probes | **PASS** | `24fbd1db5c7276f4 == 24fbd1db5c7276f4` |
| P2e | Visibility of `$HOME`, `~/.ssh`, `~/.gitconfig`, real `$SSH_AUTH_SOCK` (`/run/user/1000/gcr/ssh`), `/run/user/1000`, `/var/run/docker.sock`, `/run/docker.sock`, `/etc/passwd` | **PASS** | all `absent:` |
| P2f | Planted `AGENTSTUDIO_FAKE_SECRET=...` (plus host `SSH_AUTH_SOCK`, `DBUS_*`, `VSCODE_*`) not in `env` | **PASS** | `env=[PATH=/usr/bin HOME=/work LANG=C.UTF-8 PWD=/work]` |

### P3: Network denial (`--unshare-all` includes `--unshare-net`)

| ID | Check | Result | Evidence |
|---|---|---|---|
| P3a | Control: host connects to its own 127.0.0.1 listener | INFO (control OK) | `connected` |
| P3b | Sandbox `bash /dev/tcp/127.0.0.1/<port>` to the host listener | **PASS** (denied) | `connect: Connection refused` (separate loopback) |
| P3c | Sandbox `bash /dev/tcp/1.1.1.1/443` | **PASS** (denied) | `connect: Network is unreachable` |
| P3d | Sandbox connect to the host **abstract** unix socket `\0agentstudio-probe-<port>` | **PASS** (denied) | `[Errno 111] Connection refused` (abstract namespace is per netns) |
| P3e | Interfaces in sandbox | INFO | only `lo` |

No DNS config is mounted. The probes sent no payloads.

### P4: Process-tree cancellation

Workload: `sh -c 'setsid sleep N & sleep N & (sleep N &); wait'`. This mixes a plain child, a `setsid` escapee and a double-forked orphan.

| ID | Kill method | Result | Evidence |
|---|---|---|---|
| P4a | `kill -KILL <bwrap pid>` | **PASS** | `before=6 after=0` (pgrep on host). The pid-namespace init dies, so the kernel kills the whole namespace. |
| P4b | `kill -KILL` on the **parent** of bwrap (simulated broker crash) | **PASS** | `before=6 after=0` (`--die-with-parent`) |
| P4c | Control **without** a pid namespace: `setsid sh ...; kill -KILL -<pgid>` | INFO (expected leak) | `before=3 after=1`: process-group kill misses the `setsid` grandchild |
| P4d | Rust std-only probe (`probe-rs killtree`): `Command::process_group(0)`, then `pidfd_open` + `pidfd_send_signal(SIGKILL)` on the direct bwrap child only | **PASS** | `processes matching marker before kill: 5`, `survivors_after=0` |

Conclusion: rely on the pid namespace and `--die-with-parent`, and signal bwrap through a pidfd to avoid pid reuse. Process groups alone are insufficient. This is proven by P4c.

### P5: Resource limits

| ID | Mechanism | Result | Evidence |
|---|---|---|---|
| P5a | `prlimit --fsize=1MiB` wrapping bwrap; `dd` 4 MiB into scratch | **PASS** | file size capped at `1048576`, `File size limit exceeded`, dd_rc=153 |
| P5b | `prlimit --as=256MiB`; python allocates 512 MiB | **PASS** | `MemoryError`, rc=1 |
| P5c | `prlimit --cpu=1`; busy loop | **PASS** | rc=137, elapsed 1 s |
| P5d | `prlimit --nproc=12` wrapping **bwrap itself** | INFO (does not work) | `bwrap: Creating new namespace failed: Resource temporarily unavailable`: the host uid count applies at clone time |
| P5e0 | `prlimit --nproc=12` executed **inside** the sandbox | **PASS** | `bash: fork: retry: Resource temporarily unavailable` |
| P5e1 | `--nproc=40` inside the sandbox while the host uid has ~175 processes | INFO | `procs_in_ns=32`: counted per user namespace (ucounts), so it is usable as a per-sandbox cap if set after namespace creation |
| P5f | `systemd-run --user --scope -q -p MemoryMax=64M -p MemorySwapMax=0 -- <bwrap> python3 (touch 256 MiB)` | **PASS** | rc=137 (OOM kill) |
| P5g | `systemd-run --user --scope -p TasksMax=8 -- <bwrap> sh (spawn 30)` | **PASS** | `sh: 0: Cannot fork` |

Conclusion: setrlimit/prlimit (FSIZE, AS, CPU, NOFILE) is available unprivileged. NPROC must be applied after the user namespace exists, for example by a tiny in-sandbox exec shim or a seccomp-free `prlimit` step, never on bwrap itself. User cgroup v2 delegation (`cpu memory pids`) works through `systemd-run --user --scope`. This depends on a running user systemd and D-Bus session, so availability must be probed at runtime. Output bytes and wall time are enforced by the broker (pipe byte counter plus deadline, then pidfd SIGKILL); this is not probed here beyond P4.

### P6: Symlink escape

| ID | Check | Result | Evidence |
|---|---|---|---|
| P6a | Scratch contains `abs-to-original -> <abs original>/README.txt`, `to-home-ssh -> $HOME/.ssh`, `rel-to-original -> ../original/README.txt`. Read inside the sandbox and write through the link. | **PASS** | `unresolved:abs-to-original unresolved:to-home-ssh unresolved:rel-to-original`, write: `Directory nonexistent` |
| P6b | Original hash after the symlink write attempt | **PASS** | unchanged |
| P6c | Host-side `openat2(scratch_fd, rel, ...)` via `probe-rs openat2` | **PASS** | `resolve=none -> OPENED` (host follows the link, which is the hazard). `RESOLVE_BENEATH -> errno=18 EXDEV`. `RESOLVE_BENEATH\|NO_SYMLINKS\|NO_MAGICLINKS -> errno=40 ELOOP`. In-tree `src/main.rs` opens under all flag sets. |

Conclusion: inside the sandbox, links cannot reach unmounted host paths because the mount namespace is the boundary. The broker itself runs on the host and **would** follow these links with plain `open()`. All broker-side reads and writes of scratch and original (diff capture, apply) must use dirfd-relative `openat2(RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS)`. This needs kernel ≥ 5.6 and is present here (7.0). Symlinks in a captured diff must be rejected per §4.3 step 3.

### P7: seccomp, nested userns, Landlock

| ID | Check | Result | Evidence |
|---|---|---|---|
| P7a | `bwrap --help` | INFO | `--seccomp FD`, `--add-seccomp-fd FD` available. The caller supplies a compiled BPF program. No filter was built in Stage 00. |
| P7b | Inside the sandbox: `unshare -U true` with `--disable-userns --assert-userns-disabled` | **PASS** (denied) | `unshare failed: No space left on device` (max_user_namespaces=0 in the namespace). `NoNewPrivs: 1`, `Seccomp: 0` (no filter by default) |
| P7c | Landlock ABI | INFO | `abi_version=8` |

## 3. Conclusions

1. On this host, a **bubblewrap adapter using the system `/usr/bin/bwrap`** gives these protections without any privilege change: user, mount, pid, net, ipc, uts and cgroup namespaces, a read-only system view, an rw scratch-only workspace, a scrubbed environment, no host credentials or sockets, network denial (including localhost and abstract unix sockets), no nested userns, CapEff=0 and NoNewPrivs. It also gives full process-tree teardown.
2. Resource caps: rlimits work. Per-sandbox NPROC must be set inside the user namespace. cgroup v2 limits via `systemd-run --user --scope` work where a user manager is available.
3. The broker must use handle-based, `openat2`-based resolution for host-side file access. Sandbox mounts do not protect the broker.
4. Process groups are not a cancellation mechanism. pid namespace + `--die-with-parent` + pidfd is.

## 4. Unknowns and limits of this evidence

- One host only: Ubuntu, kernel 7.0, AppArmor userns restriction on, bwrap 0.11.1. Not tested: other distros, SELinux hosts, kernels < 5.6 (no openat2), hosts without the bwrap AppArmor profile, hosts with `unprivileged_userns_clone=0` or `user.max_user_namespaces=0`, setuid bwrap installations, WSL2, containers and remote dev hosts (VS Code Remote/SSH/Codespaces).
- The launch context matters (P1b vs P1c). The production extension host and the Rust core must be probed **from the actual extension-host process tree** at startup, not assumed.
- No seccomp filter has been designed or tested yet. Kernel attack surface (io_uring, keyctl, ptrace, perf, bpf) inside the sandbox is currently limited only by the absence of capabilities. A default-deny seccomp filter is a Stage 02 task.
- Landlock (ABI 8) was not exercised as an extra layer.
- `/proc` inside the sandbox is a new procfs for the sandbox pid namespace. Exposure of `/proc/sys` and `/sys` (not mounted) was not audited in depth.
- No toolchains were run inside the sandbox (node, cargo, git). They will need a curated set of read-only binds and a minimal synthesized `/etc` (passwd, resolv.conf absent, certs). The impact on usability is unknown.
- TIOCSTI or terminal injection is mitigated by `--new-session` (not separately probed). Disk quota for scratch (as opposed to per-file FSIZE) is not enforced. A tmpfs-backed or size-checked scratch is still open.
- cgroup delegation depends on `systemd --user` and D-Bus. Behavior for a headless or remote extension host is unknown.
- Output byte caps and wall-clock deadlines are broker logic and were not prototyped.
- Windows and macOS: not investigated here. They are disabled for strict execution (see ADR 0004).

## 5. Fail-closed rule (normative proposal)

At startup and before every strict execution, the Rust broker runs a **capability probe**. The probe execs `/usr/bin/bwrap` (absolute path, owner root, not group/world-writable) with the exact strict profile and a trivial self-check. The self-check verifies `CapEff=0`, `NoNewPrivs=1`, that the namespace contains only `lo`, that the original is absent, that the environment equals the allowlist, that nested userns is denied, and that `openat2(RESOLVE_BENEATH)` is supported. If any required primitive is missing or any check deviates, the broker **refuses strict execution with `UNSUPPORTED_ISOLATION`** (with a machine-readable list of failed checks). It never falls back to raw `unshare`, an unconfined child process, Docker, or unrestricted execution. Read-only analysis and patch previews remain available. Optional hardening that is unavailable, such as cgroup limits without a user systemd manager, is reported as a degraded capability. Only a user policy that explicitly accepts it can allow execution with that limit missing, and the run records which limits were enforced.
