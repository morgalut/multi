# Agent Studio — AI-agent implementation kit

This is a design and prompt kit, not the implemented VS Code extension.

## Start here
1. Extract this package into a new project root (or copy files deliberately into an existing repo without overwriting its instructions).
2. Read DESIGN.md. Review docs/STAGES.md, then use docs/STATUS.md to track accepted stages.
3. Open Claude Code or Codex in the repository root using your own authorized account. Paste the corresponding starter below.
4. Review the stage report and diff, then mark the gate accepted in the ledger only when evidence supports it. Continue by requesting the next stage prompt.

### Claude Code starter
```
Read CLAUDE.md and prompts/claude/START.md. Follow them. Begin with Stage 00 if this is a new repository. Do not skip acceptance gates.
```

### Codex starter
```
Read AGENTS.md and prompts/codex/START.md. Follow them. Begin with Stage 00 if this is a new repository. Do not skip acceptance gates.
```

### Implement a verified fix
```
Read prompts/<claude-or-codex>/FIX.md and follow it for the selected findings and approved scope. Verify against the real code first.
```

`prompts/claude/` and `prompts/codex/` each include 13 stage prompts (00–12), START, AUDIT, REVIEW and FIX. `docs/CORRECTIONS.md` specifies the four illustrative findings as a test fixture. `DESIGN.md` is the canonical architecture. No production code or measured test results are provided.
