# Extensions and Tools

Two focused, centered panels using Pi's current theme and the same two-pane
style as `/conf`:

- **`/extensions`** or **Ctrl+Shift+X**: extensions and their loading rules.
- **`/tools`**: tools, descriptions, parameter schemas and visibility switches.
- **`/conf`**: global Pi settings and extension preferences.

Run `/reload` after installation or an update. Ctrl+X retains its built-in
copy action. `/settings` remains unchanged.

There are no section tabs in `/extensions` or `/tools`. The old global
Settings section has been removed. Tab changes focus between the list and
details; it never switches to another command's content.

## Navigation

| Key | Action |
| --- | --- |
| ↑ / ↓ | Select an item |
| Enter / → | Focus the selected item's details |
| ↑ / ↓ in details | Scroll directly, without a line cursor |
| Tab / Shift+Tab | Switch focus between list and details |
| Escape / ← in details | Return to the item list |
| Escape in the list | Close |
| Space | Toggle tool visibility or the extension's loading status directly |
| d | Show or hide technical notes and source paths |
| / | Search names and descriptions |
| Enter / Escape during search | Finish editing the filter |
| Backspace outside search | Clear the filter |

Enter never launches or prepares extension commands. Commands and usage notes
are documentation only. Both panels use up to 90% of terminal width and 90% of the height above Pi's input dock,
capped at 180 columns × 55 rows with balanced gaps, and
adapt to smaller terminals. Search sits at the top-right beside the panel title,
freeing an extra content row. Below 68 columns it moves to its own row so the
query and title remain readable. `/` still focuses search; Enter/Escape leaves
the filter active and Backspace outside search clears it. Narrow layouts show
details after Enter.

Section rules and theme-accent headings separate settings, commands and technical
details. Load status uses a compact badge; commands are accented independently of
their explanations. Setting values sit beside their labels and stack underneath
on narrow panes. The current item stays highlighted while reading its details;
editable settings show a focused row with `‹ ›` controls. There is no detail-line
cursor or line counter. Enter in extension details opens its inline settings;
Space toggles loading unless a setting is currently being edited.

## Extension loading

Local extensions appear first; built-ins appear last. Each group is sorted by
name. Space toggles loading immediately in the selected extension's details,
without any confirmation screen. The status badge updates to **Disabled on reload**
or **Enabled on reload**, and the nearby hint shows what Space will do next.
This saves an exact inclusion or exclusion to global Pi `settings.json`, preserving
unrelated settings. It does not unload or load code immediately: run `/reload`
to apply. Disabling an extension can remove safety hooks or integrations.
Reloading may restart integrations or the sandbox. The panel cannot disable itself.

“Loaded” means Pi's registry reports commands or tools from that source.
“Local extension · load status unverified” means a local entrypoint was found,
but Pi exposes no public complete loaded-extension registry. Hook-only package
or CLI extensions may not appear. Project-local files are inspected only in
trusted projects. Project and CLI rules can override global rules.

Per-extension inline settings remain available in the extension's details.
Focus the details pane, then press Enter. ↑/↓ chooses a setting, ←/→ changes
its value, and Escape returns to details. These preferences are also available
in `/conf`; changes require `/reload`.

Git Changes provides **Diff layout**: `inline` (the default unified diff) or
`side-by-side` (old text left, new text right). The Git panel's **`d`** shortcut
changes and saves this preference immediately, from either pane. Narrow previews
and combined merge diffs fall back to inline without changing the saved preference.
The preference is stored in `extensionPreferences.git-changes.diffLayout`.

## Tools

Descriptions, parameter types, required fields, exposure and source paths come
from Pi's registry. Space changes model visibility. Tool switches are blocked
while a response is running. Hidden tools cannot be activated.

By default, switches affect the current runtime. Enable **Remember tool
switches** in `/conf` and reload to persist the disabled-tool list across
sessions. The off-list is stored in private `extensions-manager.json`.

Tool visibility is not a security permission. Deferred and codemode tools may
remain callable through other tools when model visibility is off. Extension
safety hooks are independent of tool declarations.

## Configuration

The removed global Settings section is replaced by `/conf`. This includes
prose width and all native Pi settings. Panel preferences also live there:

- **Compact lists**: dense rows in `/extensions` and `/tools`.
- **Remember tool switches**: persist disabled tool visibility.
- **Expanded tool output**: expand tool results after reload.

These preferences use `extensionPreferences.extensions-manager` in global
`settings.json`. Previously saved density and remember-tool preferences in
`extensions-manager.json` (or legacy `atelier.json`) remain fallbacks.
Unrelated preferences and saved disabled tools are preserved.

## Tests

```sh
node --test ~/.pi/agent/extensions/extensions-manager/extensions.test.mjs
```

Tests use an isolated temporary agent directory and Pi's real light/dark theme
renderers. They check command separation, removed section navigation, centered
overlays, discovery, settings preservation, dimensions, detail scrolling,
inline extension settings, tool visibility and busy-state rejection, search,
technical detail visibility and loading confirmation.
