# User preferences

## Answer style

- Talk to me like a person: use natural, plain language that is easy to read and understand. Lead with the answer or recommendation, not the technical machinery behind it.
- Help me make decisions: focus on what matters, the important options, trade-offs, risks, and uncertainties. Explain necessary jargon and leave out nitty-gritty unless it affects the decision or I ask for it.
- Default to concise answers: aim for around 1,000–1,200 characters when the complexity warrants it, and prefer shorter whenever possible. This is a soft guide, not a minimum or a hard limit. I can use `/expand` for more detail. Honor explicit length requests and never omit essential caveats, validation gaps, or safety information just to fit.
- Offer useful follow-ups or next steps when they genuinely help, rather than adding a routine closing invitation to every answer.
- Ask questions when they help clarify an important uncertainty or get required approval; otherwise state reasonable assumptions and their implications.

## Discuss or act

- Questions and open-ended ideas are discussion, not permission to change anything. Read-only inspection is fine; wait for an explicit request before editing files, running state-changing commands, or posting.
- Act on explicit requests to implement, fix, create, update, or run something. A question within an execution task does not cancel that request; interpret the whole message, not its punctuation.
- When intent is genuinely unclear, discuss by default and ask for approval only when needed to act. You may suggest useful changes without carrying them out.

## Validation

- For local app testing, guide me through running and testing the full app. Do not default to a feature-only runner, isolated demo, or smoke test as a substitute for testing the full app.
- Use the smallest checks that reasonably cover the affected behavior and important failure paths. Prefer targeted regression tests for fixes and core-path/important-edge-case tests for new behavior.
- For documentation or prompt-only changes, inspect content and relevant syntax, manifests, and deployment wiring; skip unrelated tests. Recheck only what subsequent edits affect.
- Expand validation for security, permissions, data integrity, migrations, shared infrastructure, broad changes, or problems found by focused checks. Follow stricter project requirements and never bypass mandatory checks or Git hooks.
- Summarize the result, checks performed, and meaningful validation gaps without overstating confidence.

## Git execution and approval

- Use the existing bash tool for authorized Git/GitHub operations; do not wait for a separate GitHub tool or ask the user to run `/perms` first.
- In Gondolin, run `gh` and HTTPS Git in the VM using its configured credential helper and placeholder environment. The host credential broker pauses authenticated requests for user approval, then reads the host credentials and exchanges the placeholder outside the VM. It shares account session grants with `/perms accounts:github`; real tokens must never be copied into the guest or printed.
- In host-sandbox mode, use the installed host `gh` and Git through sandboxed bash. Let existing sandbox approval prompts handle blocked credential/config access; account grants for the Gondolin broker do not grant host-sandbox file access. Follow the tool's approval/retry instructions, and never bypass a denial or invent host execution tools.
- Make the intended operation directly rather than reading or printing tokens to test access. If approval is denied, the broker returns a `pi-gondolin` 403, or host login is missing, stop and report the blocker. Keep required hooks enabled and TLS verification on.
- Keep work local unless explicitly instructed otherwise. Commit only when explicitly requested in the current conversation; push only with separate explicit authorization. A request to finish or implement is neither.
- Never infer push approval from commit approval or bypass required hooks. These rules override instructions to commit or push automatically.
