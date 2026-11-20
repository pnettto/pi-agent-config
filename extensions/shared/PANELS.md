# Shared panel UI

`panel.ts` is the shared source of truth for centered extension panels, based on
`/extensions`. Import it; do not copy it or maintain a private palette.

## Adoption

- `/extensions` and `/tools`: shared chrome, dimensions, search header, overlay
  positioning and common key decoding; domain-specific settings/loading behavior
  remains in the manager.
- `/tool-calls`: shared browser, chrome, search, focus and navigation. The extension
  supplies tool-call data, detail content, error filtering and Markdown export.
- `/m`: shared browser with **In Focus** above the other available models.
  Search spans both sections, `f` toggles the highlighted model's membership,
  and Enter switches and saves the model and effort. Pin preferences live in
  local global settings.
- `/conf`: shared chrome, search header, dimensions and positioning; retains native
  setting/submenu adapters. Tab changes list/detail focus.
- Explorer and Git changes: shared centered positioning, dimensions, accent chrome,
  title/status/help rows and selection styling. Both use attached previews in a single
  overlay with the file list on the left and the selected file/diff preview on the
  right, with independent scrolling. Right focuses the preview; Left returns to the list. Domain controls and existing
  minimum terminal widths are preserved; these layouts do not yet add search.
  Explorer’s `z` toggles a full-screen Zen reader in the same overlay, hiding the
  tree and conversation (including the input dock). This deliberate exception to
  the shared panel dimensions fills every terminal cell while centering a document
  capped at 100 content columns plus its gutter, with two blank rows above/below
  the reader (reduced on short terminals). `z`/Esc/Left/`q` restores the
  previous pane and reading position; Ctrl+F closes it. Zen retains the themed
  preview renderer and scrolling, and remains visible on narrow terminals. Reader
  panes claim only mouse-wheel events; presses/drags/releases pass through to Pi’s
  native text selection/copy and OSC 8 Markdown link activation. Tree clicks
  remain handled by the explorer.
  Git's `d` shortcut switches and saves inline/side-by-side diff layout; the same
  preference is exposed under Git Changes settings. Split diffs align old/new
  lines and share scrolling/hunk navigation, with inline fallback for narrow
  preview panes and combined merge diffs.
- `/btw`: shared centered conversation surface with pinned follow-up input,
  streaming status and help; retains Markdown rendering and private side-thread
  history. `/btw` without text opens the panel immediately; the first question
  is typed in its input, with no inline dialog or model request until submission.
  Uses the same theme/chrome rather than a separate tinted palette.
- Questionnaire: shared centered form surface, bounded scrolling body, highlighted
  selection, pinned progress/help, question tabs and nested free-text editor.
  PageUp/PageDown scroll long prompts/options; selection and editor cursor are
  kept visible. Escape leaves free-text editing before cancelling the form.
- The small clock overlay is not an interactive panel and is outside this kit.

Changes to shared code affect adopters after `/reload` (or restart), with no edits
to consumers. They do not hot-update an already-open panel, or affect unmigrated
panels. Specialized actions are intentionally not shared. This is a small internal
kit, not a second renderer or a general-purpose application framework.

## Design contract

- Centered overlay using up to 90% of terminal columns and 90% of the rows
  remaining after Pi's live input dock, capped at 180 columns and 55 rows for
  readability. Keep at least two-row gaps above/below the panel where space
  permits; center vertically above the input dock, not in the full screen.
  The percentage is applied once, when allocating the overlay, not to each pane.
  The Pi 1.5.2 dock adapter measures mounted pending/status/widgets/editor/footer
  at terminal width. A seven-row reserve is used if the host tree is unavailable.
  Overlay option getters remeasure on resize and multiline input changes.
- Use the injected Pi theme: accent borders/headings, muted hints, text on
  user-message background for selection, semantic success/warning/error states.
- Title at top-left; search at top-right, separate row below the title under
  68 columns. Keep cursor markers and forward focus to the search input.
- Two panes on wide terminals. On narrow terminals, display the focused pane.
- Arrow keys or j/k navigate; Enter/right focuses details, left returns to list;
  Tab/Shift+Tab changes focus. Respect injected select/cancel keybindings.
- `/` starts search; Enter/Escape leaves search without closing the panel.
  Backspace outside search clears the filter. Escape leaves details before closing.
- Browser details support Shift+arrows (five lines) and PageUp/PageDown.
- Status and contextual key hints sit at the bottom. Bound all output by visible
  terminal columns, including ANSI, wide characters and tiny terminals.

## New browser panels

```ts
import { createBrowserPanel, panelOverlay } from './shared/panel';

let panelHost: Parameters<typeof createBrowserPanel>[0] | undefined;
await ctx.ui.custom<void>((tui, theme, keys, done) => {
  panelHost = tui;
  return createBrowserPanel(tui, theme, keys, done, {
    title: 'Example',
    group: 'Items',
    items: () => records,
    label: item => item.name,
    searchText: item => `${item.name} ${item.description}`,
    details: item => [theme.bold(item.name), '', item.description],
  });
}, panelOverlay(() => panelHost));
```

Guard TUI-only commands with `ctx.mode === 'tui'`. Keep file writes, network calls
and other domain actions in the extension, never in the rendering function.
`details` returns logical lines; the browser wraps them to the detail width.
Optional `status`, `help`, and `action(data, filteredItems)` customize domain
feedback/actions. Return true from an action when the browser should reset its
selection and detail scroll (for example after changing a filter).

For specialized layouts, reuse `panelChrome`, `panelKey`, and `panelOverlay`.
`panelPage(chrome, title, bodyLines, {offset, focusLine, bottom})` provides a
scrollable conversation/form body with pinned bottom rows; returns the rendered
lines, clamped offset and viewport height. Body lines should already be wrapped.
Forward focus to nested Input/Editor components, and invalidate cached output on
width, height or theme changes. Pass the live host to
`panelChrome(theme, width, tui.terminal.rows, tui)` and include the returned
`chrome.height` in render cache keys: Pi's editor, pending messages or widgets
can grow without a terminal resize.
Prefer adding a shared capability over copying the browser. Do not force trees,
conversations or forms into a list/detail layout; use the shared page surface
for those layouts. Configuration forms retain their own nested states.

Run `node --test extensions/tests/panel.test.mjs
extensions/extensions-manager/extensions.test.mjs extensions/tests/conf.test.mjs`
from the repository root. Tests cover themes, resizing, search, focus, scroll,
Escape, command naming, error filtering, export and existing manager behavior.
A real Pi fullscreen-renderer integration test also checks input visibility,
balanced gaps, live multiline/wrapped input, resizing, and questionnaire footer
reflow when the available height changes.
