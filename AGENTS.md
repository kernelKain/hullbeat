# AGENTS.md

Guidance for AI agents working in this folder.

## Read first

1. Read `docs/README.md`. It explains the layout, the stages, how files are loaded, and how I use them.
2. Before any stage or skill work, read `docs/skills/Shared Rules.md` in full. It holds the rules every stage follows.

Paths inside `docs/` files (for example `skills/Entire Workflow.md`) are relative to `docs/`. Filenames contain spaces and `&`; quote them in shell commands.

## The library is read-only

`docs/prompts/` holds only the five stage prompts. Everything they use (Shared Rules, Reported Resources, Template Amendments, companion skills) lives in `docs/skills/`. Both folders are templates. During a project, only read them. Do not add non-stage files to `docs/prompts/`.

- Never edit a template to fit a project. Put project-specific content in new files in `docs/`: `PROJECT.md` and the stage artifacts listed in `Shared Rules.md` §2.2.
- Project-only changes to a stage ("revise Product Discovery: ...") go under "Stage overrides" in `docs/PROJECT.md`.
- General changes I ask for while using the library (not tied to one project or event) go in `docs/skills/Template Amendments.md`, following `Shared Rules.md` §2.4. It is the only library file you may add to during a project.
- Edit a template only when I say "revise the template <name>", and then follow "Editing templates" below.
- `docs/skills/Reported Resources.md` is mine. Read it; edit it only when I ask.

## Running a stage

- Start a stage only when I say `run` or `execute` for it. Reading, pasting, or reviewing a prompt does not start it. `review` means feedback with no edits.
- Load only what the current step needs (`Shared Rules.md` §1): Shared Rules, Section 2 of `skills/Template Amendments.md`, `PROJECT.md`, the stage's Sections 1 and 2, then one section per step from the stage's step table.
- End every reply that needs me with a `YOUR NEXT MOVE` block (`Shared Rules.md` §9.2): the one decision, the actions I do myself and where, the model to switch to, and the exact reply that continues. End a stage with the `STAGE COMPLETE` block (§8.4).
- Tell me which harness and model to use, from `docs/skills/Model Routing.md` (`Shared Rules.md` §9.4).
- I do not run companion skills myself. The stage runs them: at each touchpoint it names, read that one skill section, do the agent part within authority, and pass the section's **Tell me** items to me in `YOUR NEXT MOVE`. Never tell me to run a skill. Find a section with `grep -n '^## 8\.' "docs/skills/Entire Workflow.md"` and read to the next `## ` heading.
- Do not re-read files already in context unless they changed.
- A stage never starts the next stage on its own.

## Editing templates

Only on an explicit "revise the template" request:

- Edit only the named file. If the change touches a shared concept, list the other files that need matching changes and ask before editing them.
- Shared concepts live in one place. Change them in `Shared Rules.md`, not in a stage prompt: request types, stage ownership, approvals and precedence, evidence and check labels, authority levels A0 to A3, commit modes, safety rules, amendments, template amendments, reply shape and `YOUR NEXT MOVE`, the stage-end block, model picks, ledger, pause and resume, shared commands.
- Keep handoff packet titles and fields matched between producer and consumer. A field added to a producer's packet must be handled in the consumer's intake section.
- Keep the structure: numbered sections, the `**Load:**` line, the step table with its "Read" column, the command table at the end, and the version line under the title. Bump the version and date for a substantive change. `Execution & Delivery.md` has no version line; add one only if I ask.
- Keep the voice: "I/my" is me, "you" is the agent. Plain, direct sentences. Tables and short lists over prose.
- Keep skill section numbers stable. Stage prompts cite them (for example "§8"). If a skill section moves, update every citation and the skill's touchpoint table.
- Keep touchpoints matched: a stage's skill table (its "Read" and "Tell me" columns) and the skill's touchpoint table name the same sections and moments. A skill section that needs something from me ends with a **Tell me:** line.
- Each stage ends with a stage-end table of my actions ("My action | Applies"). Keep it in step with what the next stage's intake expects.
- Update `docs/README.md` when a change alters a stage's purpose, inputs, outputs, handoff, or skill touchpoints.
- This folder is not a Git repository. Do not run `git init` or create backups or extra copies unless I ask.

## Rules no edit may weaken

These live in `Shared Rules.md` §4 to §7:

- Approval covers only the named proposal. A general "yes", "next", or "done" does not approve an unrelated action.
- No stage grants permission for Git operations, spending, deployment, account changes, publishing, or submission on its own. Each public action needs its own explicit approval.
- Secrets, API keys, account references, and environment values never appear in documents, commits, logs, or screenshots.
- `Reported Resources.md` lists user-reported credits, not verified balances. Do not total them, infer access, or treat them as permission to spend.
- Feedback goes back one stage only.

## Checking a change

There are no automated checks. After editing, verify by hand:

- Section references still resolve: `grep -n 'Section [0-9]' "docs/prompts/<file>.md"`.
- Skill citations match skill headings: `grep -rn '§[0-9]' docs/prompts/` against `grep -n '^## [0-9]' docs/skills/*.md`.
- Packet titles match between producer and consumer: `grep -rn '→' docs/`.
- Labels are spelled the same everywhere: `grep -rn 'NOT_RUN\|INCONCLUSIVE\|STALE' docs/`.
- Default paths agree with `Shared Rules.md` §2.2: `grep -rn 'docs/[A-Z_]*\.md\|docs/submission' docs/`.
- Reply blocks are spelled the same everywhere, and no stage header carries the decision: `grep -rn 'YOUR NEXT MOVE\|STAGE COMPLETE\|DECISION NEEDED' docs/`.
- Touchpoints agree: `grep -n 'Tell me' docs/skills/*.md` against the stage skill tables (`grep -n '^| .*§[0-9]' docs/prompts/*.md`).
- No secret values or account identifiers were added.
