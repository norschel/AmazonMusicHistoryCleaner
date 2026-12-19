#!/usr/bin/env node
// Clears "Recently Played" (stations, albums, playlists, ...) and "Song History" in the
// Amazon Music desktop app on macOS and Windows. The app uses Chromium Embedded Framework and is
// driven via the Chrome DevTools Protocol: real right-click on the entry -> "Remove from history"
// -> optional confirmation. No Accessibility permission or extra packages needed.

import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const USAGE = `Usage: node clean-history.mjs [options]

  --restart          Relaunch Amazon Music with debugging (macOS or Microsoft Store app)
  --target <name>    What to clear: recents | songs | all (default: all)
                       recents = "Recently Played" (Library > Recents, top row)
                       songs   = "Song History"
  --dry-run          Only list the currently loaded entries, remove nothing
  --max <n>          Stop after n removed entries per target (default: 0 = all)
  --delay <ms>       Pause between two removals (default: 400)
  --port <port>      Remote debugging port (default: 9222)
  --menu-label <re>  Regex for the context menu entry
                     (default: "remove from history|aus (dem )?verlauf entfernen")
  -h, --help         Show this help`;

const JS_SOURCE_ESCAPE_MAP = {
  '<': '\\u003C',
  '>': '\\u003E',
  '/': '\\u002F',
  '\\': '\\\\',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\0': '\\0',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029'
};

function escapeUnsafeForJsSource(str) {
  return str.replace(/[<>\/\\\b\f\n\r\t\0\u2028\u2029]/g, (ch) => JS_SOURCE_ESCAPE_MAP[ch]);
}

const { values: opts } = parseArgs({
  options: {
    restart: { type: 'boolean', default: false },
    target: { type: 'string', default: 'all' },
    'dry-run': { type: 'boolean', default: false },
    max: { type: 'string', default: '0' },
    delay: { type: 'string', default: '400' },
    port: { type: 'string', default: '9222' },
    'menu-label': { type: 'string', default: 'remove from history|aus (dem )?verlauf entfernen' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}

const PORT = Number(opts.port);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error('--port must be an integer between 1 and 65535.');
  process.exit(1);
}
const IS_WINDOWS = process.platform === 'win32';
const MAX = Number(opts.max);
const DELAY = Number(opts.delay);
const MENU_LABEL = opts['menu-label'];
const CONFIRM_LABEL = '^(remove|delete|confirm|ok|yes|entfernen|löschen|bestätigen|ja)$';
const MAC_APP_BINARY = '/Applications/Amazon Music.app/Contents/MacOS/Amazon Music';

// "Recently Played" is cleared in the carousel on Library > Recents: removing tiles from its
// "See All" grid throws inside the app ("Cannot read property 'key' of undefined") and leaves
// the UI unable to navigate until it is restarted.
const TARGETS = {
  recents: { name: 'Recently Played', hash: '#/library/recents' },
  songs: {
    name: 'Song History',
    hash:
      '#/listing/recents?nativeCommand=Recents.getRecentlyPlayed&primaryHeaderText=Song%20History' +
      '&options=%7B%22type%22%3A%22SONG_HISTORY%22%7D&contentName=cloudSearchResults-recentlyPlayedSongs',
  },
};
const TARGET_KEYS = opts.target === 'all' ? ['recents', 'songs'] : [opts.target];
if (!TARGET_KEYS.every((t) => t in TARGETS)) {
  console.error(`Unknown --target "${opts.target}". Use recents, songs or all.`);
  process.exit(1);
}

if (typeof WebSocket === 'undefined') {
  console.error('Node.js >= 22 is required (global WebSocket).');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// App / CDP connection
// ---------------------------------------------------------------------------

async function findPageTarget() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const targets = await res.json();
    const app = targets.find((t) => t.type === 'page' && t.url.includes('/morpho/webapp/'));
    if (app || IS_WINDOWS) return app;
    return targets.find((t) => t.type === 'page') ?? null;
  } catch {
    return null;
  }
}

function restartWindowsApp() {
  console.log(`Restarting Amazon Music with --remote-debugging-port=${PORT} ...`);
  // The Store package path changes on updates. CEF children use the same exe as the main process.
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $package = Get-AppxPackage -Name AmazonMobileLLC.AmazonMusic
    if (!$package) { throw 'Amazon Music is not installed from the Microsoft Store for this user.' }
    $exe = Join-Path $package.InstallLocation 'amazon music.exe'
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Amazon Music executable not found.' }

    $session = (Get-Process -Id $PID).SessionId
    $main = @(Get-CimInstance Win32_Process -Filter "Name='Amazon Music.exe' AND SessionId=$session" |
      Where-Object { $_.ExecutablePath -eq $exe -and $_.CommandLine -and $_.CommandLine -notmatch '(^|\s)--type(=|\s)' })
    if ($main.Count -gt 1) { throw 'Multiple Amazon Music instances found. Quit the app manually first.' }
    $busy = Get-NetTCPConnection -State Listen |
      Where-Object { $_.LocalPort -eq ${PORT} -and $_.OwningProcess -notin $main.ProcessId }
    if ($busy) { throw 'Port ${PORT} is in use by another process. Choose a different --port.' }

    if ($main.Count -eq 1) {
      $app = Get-Process -Id $main[0].ProcessId
      if ($app.Path -ne $exe) { throw 'Amazon Music process changed. Retry the restart.' }
      if ($app.CloseMainWindow()) { $null = $app.WaitForExit(5000) }
      if (!$app.HasExited) {
        Stop-Process -Id $app.Id
        if (!$app.WaitForExit(5000)) { throw 'Amazon Music did not exit.' }
      }
      Start-Sleep -Milliseconds 1500
    }
    Start-Process -FilePath $exe -ArgumentList '--remote-debugging-port=${PORT}'
  `;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`Could not restart Amazon Music: ${r.stderr.trim()}`);
}

function macAppPids() {
  // Match only the main binary, not "Amazon Music Helper" (killing the helper breaks the app start).
  const r = spawnSync('pgrep', ['-f', `^${MAC_APP_BINARY}( --|$)`], { encoding: 'utf8' });
  if (r.error) throw r.error;
  return r.stdout.split('\n').filter(Boolean).map(Number);
}

async function restartMacApp() {
  const pids = macAppPids();
  if (pids.length) {
    console.log('Quitting Amazon Music ...');
    for (const pid of pids) process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 40 && macAppPids().length; i++) await sleep(250);
    await sleep(1500);
  }
  console.log(`Starting Amazon Music with --remote-debugging-port=${PORT} ...`);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const r = spawnSync('open', ['-a', 'Amazon Music', '--args', `--remote-debugging-port=${PORT}`], {
      encoding: 'utf8',
    });
    if (r.error) throw r.error;
    if (r.status === 0) break;
    if (attempt === 5) throw new Error(`Could not start Amazon Music: ${r.stderr.trim()}`);
    await sleep(2000);
  }
}

async function restartApp(startupGraceMs) {
  if (IS_WINDOWS) restartWindowsApp();
  else if (process.platform === 'darwin') await restartMacApp();
  else throw new Error('--restart requires macOS or Windows.');

  // Touching the DevTools port while the app boots makes it reject its native bindings
  // ("blockedUnTrustedContextCreation" in the app log) and hang on the splash screen.
  await sleep(startupGraceMs);
  for (let i = 0; i < 60; i++) {
    if (await findPageTarget()) return;
    await sleep(500);
  }
  throw new Error('Amazon Music started, but the debug port did not become reachable.');
}

async function connectToApp() {
  const attempts = opts.restart ? 3 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (opts.restart) await restartApp(attempt * 10000);

    const target = await findPageTarget();
    if (!target) {
      const hint = IS_WINDOWS
        ? 'Run again with --restart to launch the Microsoft Store app with debugging enabled.'
        : 'Run again with --restart, or quit the app and start it manually with:\n' +
          `  open -a "Amazon Music" --args --remote-debugging-port=${PORT}`;
      throw new Error(`Amazon Music is not reachable on port ${PORT}.\n${hint}`);
    }

    const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    if (IS_WINDOWS) console.log('Waiting for Amazon Music to finish loading (up to 3 minutes) ...');
    if (await waitFor(() => cdp.run(pageAppReady), IS_WINDOWS ? 180000 : 30000, 500)) return cdp;
    cdp.close();
    console.warn('Amazon Music is stuck on its splash screen.');
  }
  throw new Error('Amazon Music did not finish loading. Run again with --restart.');
}

class Cdp {
  #ws;
  #nextId = 0;
  #pending = new Map();

  static async connect(wsUrl) {
    const cdp = new Cdp();
    cdp.#ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      cdp.#ws.addEventListener('open', resolve, { once: true });
      cdp.#ws.addEventListener('error', () => reject(new Error(`Cannot connect to ${wsUrl}`)), { once: true });
    });
    cdp.#ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      const handler = cdp.#pending.get(msg.id);
      if (!handler) return;
      cdp.#pending.delete(msg.id);
      if (msg.error) handler.reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else handler.resolve(msg.result);
    });
    cdp.#ws.addEventListener('close', () => {
      for (const { reject } of cdp.#pending.values()) reject(new Error('DevTools connection closed'));
      cdp.#pending.clear();
    });
    return cdp;
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.#nextId;
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  // fn runs inside the app's Chromium 79: keep it free of ?. and ?? syntax.
  // The PAGE_LIB helpers are available to it as local functions.
  async run(fn, ...args) {
    const serializedArgs = escapeUnsafeForJsSource(JSON.stringify(args));
    const expression = `(function () { ${PAGE_LIB}\nreturn (${fn})(...${serializedArgs}); })()`;
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(`In-page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    }
    return r.result.value;
  }

  async click(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  }

  async pressEscape() {
    const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }

  close() {
    this.#ws.close();
  }
}

// ---------------------------------------------------------------------------
// In-page helpers (serialized and executed inside the app)
// ---------------------------------------------------------------------------

function pageAppReady() {
  const splash = document.querySelector('.splashScreen');
  return !!document.body && document.body.innerText.trim().length > 0 && !(splash && splash.offsetWidth);
}

// Returns the DOM elements of the target list plus the app's own data for it. The data is the
// source of truth: the app's grid rendering can lag behind (stale tiles) after removals.
function pageLocate(kind) {
  const slice = (list) => Array.prototype.slice.call(list);
  if (kind === 'recents') {
    const section = slice(document.querySelectorAll('section.container')).find((s) => {
      const h = s.querySelector('header h4');
      // With songs but no tiles, the carousel keeps its Vue title but renders no header.
      const vm = s.__vue__;
      const title = h ? h.textContent : vm && vm.$options.name === 'm-visual-shoveler' && vm.title;
      return !!title && /^(recently played|zuletzt gespielt)$/i.test(title.trim());
    });
    if (!section || !section.__vue__) return { elements: [], data: null };
    return { elements: slice(section.querySelectorAll('div.verticalTile')), data: section.__vue__.items || null };
  }

  const rows = slice(document.querySelectorAll('tr.item.tableRow'));
  let data = null;
  for (let c = rows.length ? rows[0].__vue__ : null; c; c = c.$parent) {
    if (c.$options.name === 'm-recents-listing') {
      const type = c.$props.options && c.$props.options.type;
      if (type !== 'SONG_HISTORY') return { elements: [], data: null };
      break;
    }
    if (c.listData && data === null) {
      data = [];
      Object.keys(c.listData)
        .filter((k) => /^page\d+$/.test(k))
        .forEach((k) => {
          data = data.concat(c.listData[k].list || []);
        });
    }
  }
  return { elements: rows, data };
}

function pageDescribe(el) {
  const item = (el.__vue__ && el.__vue__.item) || {};
  return {
    id: item.recentId || null,
    title: item.title || el.innerText.replace(/\s+/g, ' ').trim(),
    subtitle: (item.artist && item.artist.name) || item.label || '',
    playedAt: item.timestamp || '',
  };
}

function pageIsOnHash(hash) {
  return location.hash === hash;
}

// A timeout alone does not mean that the Windows app has loaded an empty history.
function pageShowsNoEntries(kind, hash) {
  if (location.hash !== hash) return false;
  if (kind === 'recents') {
    const empty = document.querySelector('.recentsContainer .emptyViewport');
    if (empty && empty.offsetWidth > 0) return true;
    const carousel = pageLocate(kind);
    return Array.isArray(carousel.data) && carousel.data.length === 0 && carousel.elements.length === 0;
  }

  const el = document.querySelector('.listingContainer');
  const listing = el && el.__vue__;
  if (!listing || !el.offsetWidth || listing.$options.name !== 'm-recents-listing') return false;
  if (el.querySelector('tr.item.tableRow')) return false;
  const options = listing.$props && listing.$props.options;
  if (!options || options.type !== 'SONG_HISTORY') return false;
  const list = listing.$children.find((child) => child.$options.name === 'm-virtualizedList');
  if (!list || !list.listData) return false;
  const pages = Object.keys(list.listData).filter((k) => /^page\d+$/.test(k));
  return pages.length > 0 && pages.every((k) => {
    const page = list.listData[k];
    return page && Array.isArray(page.list) && page.list.length === 0;
  });
}

function pageListItems(kind) {
  const found = pageLocate(kind);
  const items = found.elements.map(pageDescribe);
  if (!found.data) return items;
  return found.data.map((d) => ({
    id: d.recentId,
    title: d.title,
    subtitle: (d.artist && d.artist.name) || d.label || '',
    playedAt: d.timestamp || '',
  }));
}

function pagePrepareFirstItem(kind) {
  let found = pageLocate(kind);
  if (!found.elements.length) return null;
  window.scrollTo(0, 0);
  for (let el = found.elements[0].parentElement; el; el = el.parentElement) {
    if (el.scrollTop > 0) el.scrollTop = 0;
  }
  found = pageLocate(kind);
  const dataIds = found.data ? found.data.map((d) => d.recentId) : null;
  const el = found.elements.find((e) => {
    const id = pageDescribe(e).id;
    return !dataIds || dataIds.indexOf(id) !== -1;
  });
  if (!el) return { stale: true };
  el.scrollIntoView({ block: 'center' });

  const b = el.getBoundingClientRect();
  // Tiles: upper part of the artwork, away from the play/overflow buttons in its middle.
  const x = b.left + b.width / 2;
  const y = kind === 'recents' ? b.top + b.width * 0.2 : b.top + b.height / 2;
  const hit = document.elementFromPoint(x, y);
  const desc = pageDescribe(el);
  desc.text = el.innerText.replace(/\s+/g, ' ').trim();
  desc.x = x;
  desc.y = y;
  desc.clickable = !!hit && el.contains(hit) && !hit.closest('button');
  return desc;
}

function pageFindMenuItem(pattern) {
  const re = new RegExp(pattern, 'i');
  const items = Array.prototype.slice.call(document.querySelectorAll('#contextMenu li'));
  const visible = items.filter((li) => {
    const b = li.getBoundingClientRect();
    return b.width > 0 && b.height > 0;
  });
  const match = visible.find((li) => re.test(li.textContent.trim()));
  if (!match) return { found: false, labels: visible.map((li) => li.textContent.trim()) };
  const b = match.getBoundingClientRect();
  const x = b.left + b.width / 2;
  const y = b.top + b.height / 2;
  // Never click "through" to whatever is below the menu (e.g. a play button).
  if (!match.contains(document.elementFromPoint(x, y))) {
    return { found: false, labels: visible.map((li) => li.textContent.trim()) };
  }
  return { found: true, label: match.textContent.trim(), x, y };
}

function pageFindConfirmButton(pattern) {
  const re = new RegExp(pattern, 'i');
  const dialogs = document.querySelectorAll(
    '[role=dialog], [role=alertdialog], [class*=dialog i], [class*=modal i], [class*=confirm i]',
  );
  for (const dialog of Array.prototype.slice.call(dialogs)) {
    const buttons = dialog.querySelectorAll('button, [role=button], music-button');
    for (const btn of Array.prototype.slice.call(buttons)) {
      const b = btn.getBoundingClientRect();
      const text = (btn.innerText || btn.textContent || '').trim();
      if (b.width > 0 && b.height > 0 && re.test(text)) {
        return { label: text, x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
    }
  }
  return null;
}

function pageItemStillThere(kind, id, text) {
  const found = pageLocate(kind);
  if (!id) return !!found.elements[0] && found.elements[0].innerText.replace(/\s+/g, ' ').trim() === text;
  const inDom = found.elements.some((e) => pageDescribe(e).id === id);
  const inData = !!found.data && found.data.some((d) => d.recentId === id);
  return inDom || inData;
}

const PAGE_LIB = [pageLocate, pageDescribe].map(String).join('\n');

// ---------------------------------------------------------------------------
// Workflow
// ---------------------------------------------------------------------------

async function waitFor(fn, timeoutMs, intervalMs = 150) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    let value = null;
    try {
      value = await fn();
    } catch {
      // Execution context may be gone briefly while the page reloads.
    }
    if (value) return value;
    if (Date.now() > end) return null;
    await sleep(intervalMs);
  }
}

async function openTarget(cdp, key) {
  const target = TARGETS[key];
  const navigate = !(await cdp.run(pageIsOnHash, target.hash));
  if (navigate) {
    console.log(`Navigating to ${target.name} ...`);
    await cdp.run((hash) => {
      location.hash = hash;
    }, target.hash);
  }
  const loaded = await waitFor(async () => (await cdp.run(pageListItems, key)).length > 0, 10000, 300);
  if (!loaded && IS_WINDOWS && !(await cdp.run(pageShowsNoEntries, key, target.hash))) {
    throw new Error(`Could not verify ${target.name}. Check that Amazon Music is signed in and has finished syncing.`);
  }
  if (loaded && navigate) await sleep(1000); // let the page transition finish before clicking
  return loaded;
}

// Leaves and re-enters the page so the app fetches the list again. A full page reload is
// avoided because it can break the app's native bindings while DevTools is attached.
async function reloadTarget(cdp, key) {
  await cdp.run(() => {
    location.hash = '#/';
  });
  await sleep(2000);
  return openTarget(cdp, key);
}

async function removeFirstItem(cdp, key) {
  const item = await cdp.run(pagePrepareFirstItem, key);
  if (!item) return { status: 'empty' };
  if (item.stale) return { status: 'retry', reason: 'list display is out of date' };
  if (!item.clickable) {
    await sleep(500);
    return { status: 'retry', reason: 'first entry is covered by another element' };
  }

  await cdp.click(item.x, item.y, 'right');
  const menu = await waitFor(async () => {
    const m = await cdp.run(pageFindMenuItem, MENU_LABEL);
    return m.found ? m : null;
  }, 3000);
  if (!menu) {
    const { labels } = await cdp.run(pageFindMenuItem, MENU_LABEL);
    await cdp.pressEscape();
    return { status: 'retry', reason: `menu entry not found (menu: ${labels.join(' | ') || 'not open'})` };
  }

  await cdp.click(menu.x, menu.y);

  const confirm = await waitFor(() => cdp.run(pageFindConfirmButton, CONFIRM_LABEL), 700);
  if (confirm) await cdp.click(confirm.x, confirm.y);

  const gone = await waitFor(async () => !(await cdp.run(pageItemStillThere, key, item.id, item.text)), 6000, 200);
  if (!gone) return { status: 'retry', reason: 'entry still listed after removal' };
  return { status: 'removed', item };
}

const describe = ({ title, subtitle }) => (subtitle ? `${title} - ${subtitle}` : title);

async function clearTarget(cdp, key) {
  const { name } = TARGETS[key];
  console.log(`\n== ${name} ==`);

  if (!(await openTarget(cdp, key))) {
    console.log(IS_WINDOWS ? `No entries loaded for ${name}.` : `${name} is empty. Nothing to do.`);
    return 0;
  }

  if (opts['dry-run']) {
    const items = await cdp.run(pageListItems, key);
    console.log(`Currently loaded entries: ${items.length} (the app loads more while removing)`);
    items.forEach((it, i) => console.log(`${String(i + 1).padStart(4)}. ${describe(it)}  [${it.playedAt}]`));
    return 0;
  }

  let removed = 0;
  let failures = 0;
  while (MAX === 0 || removed < MAX) {
    const result = await removeFirstItem(cdp, key);

    if (result.status === 'removed') {
      removed++;
      failures = 0;
      console.log(`${String(removed).padStart(5)}  removed: ${describe(result.item)}`);
      await sleep(DELAY);
      continue;
    }

    if (result.status === 'empty') {
      console.log(`No more entries visible, reloading ${name} to double-check ...`);
      if (await reloadTarget(cdp, key)) continue;
      break;
    }

    failures++;
    console.warn(`  retry ${failures}/5: ${result.reason}`);
    if (failures === 3) await reloadTarget(cdp, key);
    if (failures >= 5) {
      throw new Error(`Giving up on ${name} after 5 consecutive failures. Try again with --restart.`);
    }
  }

  console.log(`Removed ${removed} entr${removed === 1 ? 'y' : 'ies'} from ${name}.`);
  return removed;
}

async function main() {
  const cdp = await connectToApp();
  process.on('SIGINT', () => {
    console.log('\nAborted.');
    cdp.close();
    process.exit(130);
  });

  try {
    let total = 0;
    for (const key of TARGET_KEYS) total += await clearTarget(cdp, key);
    if (!opts['dry-run']) console.log(`\nDone. Removed ${total} entr${total === 1 ? 'y' : 'ies'} in total.`);
  } finally {
    cdp.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
