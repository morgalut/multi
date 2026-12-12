# Supported environments

The development candidate packages **Linux x64 only** (`linux-x64` VSIX; `x86_64-unknown-linux-gnu` native manifest). A successful package check is not acceptance of the security or production release gates. Consult [STATUS.md](STATUS.md) for the accepted revision and evidence.

| Environment | Current scope |
| --- | --- |
| Local Linux x64, trusted single-folder Git workspace | Development and recorded product verification target. Strict commands require the successful native containment probe. |
| Linux x64 GitHub Ubuntu 24.04 runner | Proposed source/unit/package workflow; its first hosted execution is still required. It does not certify the host's sandbox or desktop product workflow. |
| Linux ARM64, Windows, macOS | No compatible packaged native adapter; strict execution unavailable. No release claim. |
| Remote SSH, WSL, dev containers, Codespaces | Unverified; no release support claim. A Linux guest or matching architecture alone does not establish isolation support. |
| Virtual workspace | Unsupported by the extension manifest. |
| Restricted Mode / untrusted workspace | Runtime process does not start; chat and mode controls remain disabled until trust is granted. |
| Multi-root / dirty original workspace | Outside the supported original-source mutation workflow. Runtime policy checks remain authoritative. |

Recorded toolchains are Node 22.22.1 (minimum 22.13), pnpm 12.26.0, Rust 1.100.1, and VS Code 1.147.0 with Electron Node 24.22.1. The extension manifest's VS Code range is `^1.146.0`; that range does not constitute testing of every host version. The bundled worker requires the host's `node:sqlite` implementation. Pinned versions and lockfiles, rather than an unbounded latest toolchain, define a reproducibility attempt.

Strict command support depends on verified root-protected Bubblewrap and BusyBox, the static native shim, the seccomp probe, and host filesystem/resource capabilities. Unsupported isolation disables execution. Aggregate systemd/cgroup limits are separately probed and disclosed under [ADR 0010](adr/0010-scoped-execution-runtime.md); do not infer an aggregate memory ceiling from a per-process limit.

The Linux CI workflow runs without provider credentials and does not run live provider comparisons, desktop install/activation tests, or ignored host-dependent isolation tests. Those gates require separate recorded evidence on the supported host. No Windows/macOS/Remote/WSL matrix entries are marked passing by omission.

The local CI runner rejects non-Linux and non-x64 hosts before launching a command. Regression fixtures exercise those refusal branches; they are not tests executed on Windows, macOS or ARM64. Its separate desktop phase also requires an existing display and supported local VS Code/native prerequisites. `node scripts/ci.mjs --plan` remains a read-only command inventory and does not establish host compatibility.

The experimental native harness profile and private inference relay are implemented for this Linux x64 candidate. Production provider registration remains disabled pending full runtime/stock-reference evidence and human review. Its explicitly bound 1GiB virtual-address option requires verified 256MiB physical cgroup enforcement, zero swap and a 32-task limit; otherwise that option fails closed. Virtual address space is not physical RAM. This experimental profile does not extend Windows/macOS/Remote/WSL support or establish whole-system memory stability.
