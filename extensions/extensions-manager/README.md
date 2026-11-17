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
| ↑ / ↓ in details | Move the reading cursor; scroll at the edge |
| Tab / Shift+Tab | Switch focus between list and details |
| Escape / ← in details | Return to the item list |
| Escape in the list | Close |
| Space | Switch tool visibility or request an extension loading change |
| d | Show or hide technical notes and source paths |
| / | Search names and descriptions |
| Enter / Escape during search | Finish editing the filter |
| Backspace outside search | Clear the filter |

Enter never launches or prepares extension commands. Commands and usage notes
are documentation only. Both panels are capped at 104 columns and 45 rows and
adapt to smaller terminals. Narrow layouts show details after Enter.

## Extension loading

Local extensions appear first; built-ins appear last. Each group is sorted by
name. Space requests confirmation, then saves an exact inclusion or exclusion
to global Pi `settings.json`, preserving unrelated settings. Run `/reload` to
apply. Reloading may restart integrations or the sandbox. The panel cannot
disable itself.

“Loaded” means Pi's registry reports commands or tools from that source.
“Local extension · load status unverified” means a local entrypoint was found,
but Pi exposes no public complete loaded-extension registry. Hook-only package
or CLI extensions may not appear. Project-local files are inspected only in
trusted projects. Project and CLI rules can override global rules.

Per-extension inline settings remain available in the extension's details.
Navigate to **Settings →** and press Enter. ↑/↓ chooses a setting, ←/→ changes
its value, and Escape returns to details. These preferences are also available
in `/conf`; changes require `/reload`.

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
