# Clear Amazon Music History (macOS)

This script removes entries from both history areas in the Amazon Music desktop app
(**Library → Recents**):

- **Recently Played** — the carousel at the top (stations, albums, playlists, audiobooks, etc.)
- **Song History** — the song list below it

For each entry, it right-clicks, selects **Remove from history**, confirms if prompted, and
continues to the next entry.

Amazon Music is built on the Chromium Embedded Framework (CEF). The script controls it through
the Chrome DevTools Protocol (CDP), using mouse events and locating the menu item by its text.
It does not require macOS Accessibility permissions, fixed screen coordinates, or npm packages.

## Requirements

- macOS with Amazon Music installed at `/Applications/Amazon Music.app`
- Node.js 22 or later

## Usage

```bash
# Restart the app with the debug port enabled, then clear both history areas
node clean-history.mjs --restart

# List currently loaded entries without removing anything
node clean-history.mjs --restart --dry-run

# Clear only one area: recents (Recently Played) or songs (Song History)
node clean-history.mjs --target recents

# Remove at most the first 10 entries from each area
node clean-history.mjs --max 10
```

If the app is already running with `--remote-debugging-port=9222`, `--restart` is not needed.
To start it manually:

```bash
open -a "Amazon Music" --args --remote-debugging-port=9222
```

For other options, run `node clean-history.mjs --help`. Options include `--delay`, `--port`, and
`--menu-label` (for a differently localized app). Press `Ctrl+C` to stop the script.

## Notes

- Each removal is verified using the entry's unique `recentId`: it must disappear from both the
  app's list data and the rendered list. The script stops after five consecutive failures.
- When a visible list is empty, the script revisits the area to check for older entries loaded by
  the server as items are removed.
- **Recently Played** is cleared from the carousel on Library → Recents, not from its **See All**
  view. In testing, removing an entry from **See All** caused an app JavaScript error and left
  navigation unusable until the app was restarted.
- The script right-clicks an entry and clicks the context-menu item only when that item is actually
  under the click point. It avoids play buttons so cleanup does not start playback or create new
  history entries.
- When restarting the app, the script waits about 10 seconds before connecting to the debug port.
  Connecting too early can leave the app on its splash screen; the script detects this and retries.
- The debug port listens only on `127.0.0.1`. It remains open until the app is restarted normally.
