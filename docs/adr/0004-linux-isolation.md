# ADR 0004: Linux strict-execution isolation adapter

- Status: **accepted** by the user (project owner) on 2026-12-08 as part of Stage 00 acceptance.
- Date: 2026-12-08
- Scope: DESIGN.md §2.1 (Rust broker owns privileged ops), §4.1 (argv-only, fail closed), §4.2 (OS isolation), §4.3 (scratch workspace)
- Evidence: [`docs/feasibility/isolation.md`](../feasibility/isolation.md), `prototypes/isolation/run-probes.sh`, `prototypes/isolation/evidence/run-probes-2026-12-08.txt`

## Context

Strict modes (CODE/ORCHESTRATOR verification, tool runs) must execute untrusted, repository-controlled commands. These must not be able to write the original workspace, read host credentials, reach the network, or outlive cancellation. The design states that a Git worktree, chmod, a denylist or a plain child process is not a sandbox. If effective restrictions cannot be enforced, strict execution must be unavailable.

On the reference host (Ubuntu, kernel 7.0.0-44, `apparmor_restrict_unprivileged_userns=1`), the probes showed the following:

- `/usr/bin/bwrap` 0.11.1 (not setuid) creates all namespaces unprivileged, because a distro AppArmor profile attaches to that path. This works from both a `vscode`-labelled and an unconfined parent (P1a, P1d). A relocated copy of bwrap fails (P1e).
- Raw `unshare(2)` works only when the parent's AppArmor label permits userns, such as the `vscode` profile. From an unconfined parent it fails with `uid_map: Operation not permitted` (P1b, P1c).
- The strict profile enforces the following (P2–P7): rw scratch only, original absent or read-only and not remountable, HOME/SSH agent/docker socket absent, a clean env, network denied (external, localhost and abstract unix sockets), full tree kill via pid namespace and `--die-with-parent`, rlimits, cgroup v2 via `systemd-run --user`, nested userns denied, CapEff=0 and NoNewPrivs=1.
- Process-group kill alone leaks a `setsid` grandchild (P4c). Host-side `open()` follows scratch symlinks out of the tree. `openat2(RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS)` blocks this (P6c).

## Decision

1. **Adapter.** The Rust native core implements a `LinuxBwrapSandbox` adapter behind the broker's sandbox port. It execs the **system** `/usr/bin/bwrap` by absolute path. Before use it verifies the binary's owner (root) and that it is not group- or world-writable. The extension ships no bwrap binary. Invocation is argv-only (`std::process::Command`, no shell). The executable, args, cwd, env allowlist, network scope and deadline come from a validated, receipt-bound request.
2. **Strict profile (default).** The profile uses these options:
   - Namespaces and session: `--unshare-all --unshare-user --disable-userns --assert-userns-disabled --die-with-parent --new-session`.
   - Read-only system: `--ro-bind /usr /usr` plus merged-usr symlinks and an explicitly curated set of read-only toolchain binds.
   - Virtual filesystems: `--proc /proc --dev /dev --tmpfs /tmp`, and a minimal synthesized `/etc` where tools need one.
   - Scratch: `--bind <scratch> /work` is the only writable host path.
   - Environment: `--clearenv` plus an explicit `--setenv` allowlist.
   - The original workspace is **not mounted**. A read-only bind is allowed only when a request explicitly needs it.
   - The profile never binds `$HOME`, `/run/user/*`, the SSH agent, the Docker socket, Git config or credential stores.
   - Network stays denied (no `--share-net`) in v1.
3. **Limits.** The broker sets RLIMIT_FSIZE, RLIMIT_AS, RLIMIT_CPU, RLIMIT_NOFILE and RLIMIT_CORE=0 in the spawn (pre-exec). RLIMIT_NPROC is applied **inside** the user namespace by a minimal broker-owned exec shim, because applying it to bwrap breaks namespace creation (P5d). Where `systemd-run --user` is available, the broker wraps the run in a transient scope with `MemoryMax`, `MemorySwapMax=0`, `TasksMax` and `CPUQuota`. The broker enforces output byte caps and wall-time deadlines.
4. **Cancellation.** The broker spawns bwrap, holds a pidfd for it, and cancels with `pidfd_send_signal(SIGKILL)`. The pid namespace teardown and `--die-with-parent` guarantee that the whole tree is killed, including after a broker crash. Process groups are not relied upon. External side effects are reported as unknown when cancellation cannot retract them. In v1 the network is off, so this applies only to local writes.
5. **Host-side file access.** All broker reads and writes of scratch and original use dirfd-relative `openat2` with `RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS`, so kernel ≥ 5.6 is required. Diff capture rejects symlinks and special files (§4.3).
6. **Capability probe and fail closed.** At startup and before each strict run, the broker executes a probe with the exact profile and verifies the following:
   - CapEff=0 and NoNewPrivs=1;
   - only `lo` exists in the network namespace;
   - the original is absent;
   - the environment equals the allowlist;
   - nested userns is denied;
   - `openat2` is supported.

   Any failure means strict execution is refused with **`UNSUPPORTED_ISOLATION`** and the list of failed checks. There is no fallback to raw `unshare`, Docker or unrestricted execution. Read-only analysis and patch preview remain available. Missing optional hardening, such as cgroups, is reported as degraded and recorded per run.
7. **Platforms.** Linux x86_64 with system bubblewrap ≥ 0.11 is the only platform considered for strict execution in v1. Supported distributions require their own probe evidence, and only Ubuntu with kernel 7.0 is evidenced so far. Strict execution is **disabled on Windows and macOS**, and on WSL or remote hosts until those are probed, with the result `UNSUPPORTED_ISOLATION`.
8. **Follow-ups (Stage 02, not decided here).** Stage 02 should add:
   - a default-deny seccomp BPF filter passed via `--seccomp FD`, built with libseccomp or a vendored generator, which needs its own dependency review;
   - an optional Landlock layer (ABI 8 present);
   - a scratch size quota;
   - toolchain bind curation;
   - negative escape tests in CI per §4.2.

## Alternatives considered

| Option | Why not (v1) |
|---|---|
| **Raw namespaces from Rust** (`unshare`/`clone3` + own mount setup) | Fails under the Ubuntu AppArmor userns restriction unless the parent label permits userns (P1c). It works from VS Code only by accident of the `vscode` profile. It would also re-implement bwrap's mount, pivot_root and seccomp setup. |
| **Bundled bwrap binary** | Path-attached AppArmor profile does not apply. It fails unprivileged (P1e). It also adds supply-chain surface. |
| **Docker / Podman via socket** | Access to the Docker socket is root-equivalent, and the design forbids exposing it. It requires daemon and group membership, and its availability and behavior vary. Rootless Podman could be a future adapter but was not evaluated. |
| **firejail** | Not installed here. It is setuid-root, which adds attack surface and has a history of CVEs. Not chosen. |
| **Landlock only** | Available (ABI 8). It provides filesystem access control and, from ABI 4, TCP bind/connect restriction. It provides no pid namespace for tree teardown, no environment or mount view isolation, and covers only part of the network surface (UDP and abstract sockets are not covered on older ABIs). Suitable as an **additional** layer inside bwrap, not as a replacement. |
| **seccomp only / ptrace supervision** | Not a filesystem or network boundary by itself. TOCTOU-prone. |
| **Git worktree / chmod / denylist** | Explicitly not a sandbox per DESIGN.md §4.1. |
| **VM (Firecracker, gVisor)** | Strongest, but heavy, often needs KVM or root, and is out of scope for a v1 VS Code extension. It could be a future adapter. |

## Consequences

- Positive: these properties are verified on a real host. Bwrap is unprivileged and maintained by the distro. Cancellation is robust. The design stays argv-only, and Rust owns the whole execution path.
- Negative: there is a dependency on a distro bwrap and its AppArmor profile, so hosts without them get `UNSUPPORTED_ISOLATION`. Toolchains need curated read-only binds and a synthetic `/etc`, so some project commands will not run in strict mode. cgroup limits are best-effort, depending on systemd. The design has no seccomp filter until Stage 02, so kernel attack surface relies on CapEff=0, NoNewPrivs and userns restrictions only.
- Security invariants preserved: there is no silent fallback, unknown capability fails closed, and the sandbox is not a Git worktree. The broker never binds credentials or sockets into the sandbox.
- Rollback: the adapter sits behind the sandbox port. Disabling it disables strict execution only, and analysis and preview are unaffected.

## Acceptance criteria for this ADR

A human must review `docs/feasibility/isolation.md`, rerun `bash prototypes/isolation/run-probes.sh` on the target host(s) to get exit 0 with no FAIL lines, and approve the platform matrix in Decision 7. Until then, strict execution remains disabled.
