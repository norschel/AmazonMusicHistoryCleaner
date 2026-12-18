# Clear Amazon Music History (macOS and Windows)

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

- Node.js 22 or later (`node --version`), available on your `PATH`
- Amazon Music Desktop, signed in:
  - **macOS:** installed at `/Applications/Amazon Music.app`
  - **Windows (experimental):** the Microsoft Store app and Windows PowerShell
    (`powershell.exe`). Automatic restart does not support standalone Windows installers.

## Usage

Start with a preview from the repository directory in Terminal or PowerShell:

```sh
node clean-history.mjs --restart --dry-run
```

`--restart` interrupts playback, even in a dry run. `--dry-run` lists the currently loaded
entries without removing anything. **Omitting `--dry-run` deletes history.** Check the preview
against the app before continuing. While the debug port is open, omit `--restart`:

```sh
# Clear both history areas: Recently Played first, then Song History
node clean-history.mjs

# Clear only one area: recents (Recently Played) or songs (Song History)
node clean-history.mjs --target recents

# Remove at most 10 entries from each area
node clean-history.mjs --max 10
```

For other options, run `node clean-history.mjs --help`. Options include `--delay`, `--port`, and
`--menu-label` (for a differently localized app). Press `Ctrl+C` to stop the script.

## Windows status

Tested with the Microsoft Store package **9.5.2.0** (Amazon Music **9.5.2.2478**,
Chromium 79) and Node.js 24 on Windows.

| Check | Result |
| --- | --- |
| Automatic restart and connection to the local debug port | Verified |
| Recently Played | Verified the empty view and the hidden carousel when only songs were present |
| Song History | Verified a loaded song and its `recentId` in both the UI and app data |
| Song context menu | Located **Remove from history**, dismissed it with Escape and verified the list was unchanged |
| Populated Recently Played carousel, actual removal, confirmation and post-removal checks | Not yet tested on Windows |

The app can take more than two minutes to sync. The script waits up to three minutes per
Windows startup attempt for the splash screen to disappear. If it cannot verify the requested
view, it stops with an error. **No entries loaded** describes the app's current view, not
necessarily the entire account history. If entries are missing, check sign-in and sync in
Amazon Music, then repeat `node clean-history.mjs --dry-run`.

## Starting the app manually

Fully quit Amazon Music first. On Windows, closing the window may leave the app running in
the notification area. `--restart` normally handles this for you.

**Windows PowerShell (Microsoft Store):**

```powershell
$package = Get-AppxPackage -Name AmazonMobileLLC.AmazonMusic
Start-Process -FilePath (Join-Path $package.InstallLocation 'amazon music.exe') -ArgumentList '--remote-debugging-port=9222'
```

**macOS:**

```bash
open -a "Amazon Music" --args --remote-debugging-port=9222
```

Wait for the library to load, then run `node clean-history.mjs --dry-run`. If another program
uses port 9222, choose a free port and use the same `--port` value on every cleaner invocation.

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
- The debug port listens on `127.0.0.1` and lets local programs control the app. Fully quit
  Amazon Music and reopen it normally after use to close the port.
