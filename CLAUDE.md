# Claude Code instructions

@AGENTS.md

Use Plan mode for stage discovery and consequential design choices, then implement only the authorized stage in the development workspace. Read `DESIGN.md`, `docs/STAGES.md`, `docs/STATUS.md` and `prompts/claude/<stage>.md`. Use independent read-only subagents only if the current Claude environment supports them and the user authorizes them; otherwise perform the same bounded review sequentially. Do not assume a subagent can enforce sandboxing or approve a patch. Respect the user's permission mode and never switch to bypass permissions. If a tool is unavailable, report the limitation and use an authorized alternative. Return the completion report from AGENTS.md.
