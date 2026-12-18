# Repository instructions

## Project

This repository contains a single-purpose Node.js script for clearing Amazon Music's
**Recently Played** and **Song History** lists on macOS and Windows (experimental Microsoft
Store support). Amazon Music Desktop 9.5.2 uses Qt and Chromium Embedded Framework (CEF)
with Chromium 79. On Windows, restart, dry-run and the song menu were tested with 9.5.2.2478;
removal and a populated carousel still need verification.

The script uses Node's built-in `fetch` and global `WebSocket` to connect to the app's local
Chrome DevTools Protocol (CDP) endpoint. It has no npm dependencies or package manifest.
Node.js 22 or later is required for the global WebSocket API.

## Targets and app-specific behavior

- `recents` is **Library → Recents → Recently Played**, the horizontal carousel at the top of
  `#/library/recents`. Its Vue component is `m-visual-shoveler`; data is in the component's
  `items`, and rendered entries are `div.verticalTile` elements. Each entry has a `recentId`.
- `songs` is **Song History**, reached through the `#/listing/recents` route with
  `options.type === "SONG_HISTORY"`. Rendered entries are `tr.item.tableRow`; their Vue parent
  `m-recents-listing` exposes paged `listData`. Each entry has a `recentId`.
- The default target is `all`, which clears `recents` and then `songs`. `--max N` applies
  independently to each target.
- The `See All` grid for Recently Played is unsafe to automate. In testing, removing a tile there
  caused an app JavaScript error (`Cannot read property 'key' of undefined`) and left the UI unable
  to navigate until restart. Use the carousel on Library → Recents instead.
- Avoid full-page reloads while CDP is attached. `location.reload()` can disrupt the app's native
  bindings. To refresh a list, navigate to `#/` and then back to the target route.
- On startup, do not connect to CDP immediately. Early CDP access can cause
  `blockedUnTrustedContextCreation` and leave the app on its splash screen. The script waits before
  connecting and retries when `--restart` is used.
- When restarting, terminate only the main Amazon Music process. Do not terminate
  `Amazon Music Helper`. On Windows, resolve `AmazonMobileLLC.AmazonMusic` for the current
  user and match the executable path and session. CEF children run the same executable with
  `--type=...`; never stop processes by name.
- On Windows the splash screen can display text for more than two minutes. Wait until it is
  hidden. A list timeout alone is not evidence of an empty history. With songs but no tiles,
  the `m-visual-shoveler` has a Vue title and empty `items` but no rendered header.

## Safe automation requirements

- Treat removal as destructive. Do not run a full cleanup unless the user explicitly asks for it.
  Use `--dry-run` first when inspecting the current contents.
- Use CDP mouse events for right-clicking entries and selecting **Remove from history**. Do not
  call app internals to delete entries or dispatch a synthetic context menu.
- For carousel tiles, click the upper artwork area, away from play/overflow buttons. Check
  `elementFromPoint` before clicking and reject points over buttons.
- Before clicking the menu option, verify the `Remove from history` menu item is visible and is
  actually under the click point. This prevents clicks from falling through to a play control.
- Verify each deletion against both the app's list data and rendered entries using `recentId`.
  The carousel DOM can lag behind its Vue `items` data after removal.
- If an entry does not disappear, retry only within the script's bounded retry behavior; do not
  silently report success.

## Commands

```bash
node --check clean-history.mjs
node clean-history.mjs --help
node clean-history.mjs --restart --dry-run
node clean-history.mjs --target recents --dry-run
node clean-history.mjs --target songs --dry-run
```

`--restart --dry-run` restarts the running app. Mention this side effect before running it if the
user is in the middle of playback or another app workflow. Never use a real removal command as a
test without explicit user authorization.

## Code map

- `clean-history.mjs`: CLI options, app lifecycle, CDP client, in-page selectors, right-click/menu
  workflow, deletion verification, and per-target loops.
- `README.md`: user-facing setup and usage.
- `AGENTS.md`: repository-specific guidance for future coding and automation tasks.

When changing target selectors or UI behavior, inspect the installed app's DOM and Vue data first;
these are app-version-specific details. Keep code evaluated in the app compatible with Chromium 79
(avoid optional chaining and nullish coalescing in serialized in-page functions).
