# Pi configuration overview

[Open the HTML slideshow](pi-configuration-slides.html). It follows a demo change to a results page: increase the default from 20 to 50 items and update the `page` query parameter. The replays show what happens without running any commands.

Stock Pi provides the coding agent, file and shell tools, and an extension system. These are additions from this checkout:

| Area | What the configuration adds |
|---|---|
| Time limit | Each prompt starts a fresh countdown (five minutes by default). Pi gets a heads-up near the deadline. When an over-budget run settles, choose whether to stop or extend it. `/time-limit` changes the budget. |
| Isolation and approvals | Gondolin runs file and shell tools in a Linux VM. The host handles approved account requests. Commit and shell gates ask before recognized risky actions. |
| Session permissions | `/perms` chooses which approval prompts to skip. Grants can be narrowed to one account and expire at the end of the session. |
| Browser previews | `/web` checks exposed VM apps and gives each a host-local browser URL. Closing access does not stop the server. |
| File explorer | `Ctrl+F` browses project files, previews text, Markdown and images, and inserts a file reference into chat. `z` opens a focused reader. |
| Git changes | `Ctrl+G` previews staged, unstaged and untracked changes. It supports inline and split diffs, staging, and unstaging. `/fork` can offer to restore code when a checkpoint exists. |
| Conversation | `/btw` opens a separate side thread. `/talk` is for discussion. The questionnaire tool presents choices and free-text fields. |
| Answer length | `/sentence` and `/nano` ask for one sentence. `/paragraph` and `/mini` ask for one paragraph (or a short list). `/short` gives at most three paragraphs; `/long` requests detail; `/expand` builds on the current topic. These apply to one reply. |
| Tool history | `/tool-calls` can show a timeline of prompts, model steps and tools. Jump to an error or export a Markdown record. |
| Status footer | Shows project and Git state, context use, a per-prompt cost chart, the active model and thinking level. It also warns when session permissions are active. |
| Context and activity | `/ctx` estimates how the model’s input is divided. `/pulse` shows local activity, active time, commits and estimated model costs. |
| Models and display | `/m` adds a model shortlist and comparison cards. `Ctrl+Plus` opens a shortcut map. `/mood` previews 21 themes. Prose width and the startup panel are also customized. |
| Settings and workflow | `/conf` combines standard and extension settings; `/extensions` and `/tools` manage loading and visibility. The chime signals completion or a decision. `/ship` requests a reviewed commit and push. |
| Parallel | `web_search` returns links and short excerpts; `web_fetch` reads one public page as Markdown. `/web-search setup` saves the key in macOS Keychain. `/web-search status`, `on`, and `off` control host-side use. |
| Local reports | `/report-generate` saves daily summaries locally. |
| Complexity checks | `/audit` uses Lizard to flag long or complex functions without calling a model. `/audit fix` can hand off one selected finding. The implementation still needs host acceptance testing. |

[Stock Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md) · [Extension inventory](../README.md#extensions)
