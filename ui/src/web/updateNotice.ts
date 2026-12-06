// Web app only (IS_WEB_APP): tells an open tab when a newer build is published, and keeps a tab whose build files were
// replaced by a deploy from breaking. The desktop app and the plain browser build never import this (main.tsx guards it).
//   - /version.json is read at the start, every 30 minutes and when the tab comes back into view.
//   - A different build than this page's own shows one toast with a Reload button and a What's new link.
//   - A lazy chunk that no longer exists (vite:preloadError, after a deploy) shows the same toast instead of an error.
// Reloading loses nothing: autosaveNow() writes every unsaved circuit to browser storage first and the start-up recovery
// (state/autosave.ts, state/session.ts) reopens them.
import { showToast } from '@/state/ui';
import { autosaveNow } from '@/state/autosave';
import { parseVersionInfo, isOutdated, type VersionInfo } from './versionCheck';
import { tr, trf } from '@/i18n/tr';

const OWN: { version: string; commit: string } | null = import.meta.env?.VITE_BS_VERSION
  ? { version: String(import.meta.env.VITE_BS_VERSION), commit: String(import.meta.env.VITE_BS_COMMIT ?? '') } : null;
const EVERY_MS = 30 * 60 * 1000;
const FOCUS_GAP_MS = 60 * 1000; // coming back to the tab does not ask the server more than once a minute

let own = OWN;
let shown = ''; // the build the notice was last shown for: dismissing it keeps it away until there is a newer build
let lastCheck = 0;

export function reloadNow() {
  try { autosaveNow(); } catch { /* the page's own beforeunload handler saves again */ }
  location.reload();
}

function notice(text: string, info?: VersionInfo) {
  showToast(text, 600000, {
    kind: 'info',
    action: { label: tr('Reload'), run: reloadNow },
    ...(info?.notes ? { link: { label: tr("What's new"), href: info.notes } } : {}),
  });
}

async function check() {
  lastCheck = Date.now();
  let info: VersionInfo | null = null;
  try {
    const r = await fetch('/version.json', { cache: 'no-store' });
    if (r.ok) info = parseVersionInfo(await r.text());
  } catch { /* offline: try again at the next check */ }
  if (!info) return;
  if (!own) { own = { version: info.version, commit: info.commit }; return; } // a build without its own version: this is it
  if (!isOutdated(own, info)) return;
  const id = info.version + '/' + info.commit;
  if (shown === id) return;
  shown = id;
  notice(trf('BetterSPICE {version} is available.', { version: info.version }), info);
}

export function startUpdateWatch() {
  void check();
  setInterval(() => void check(), EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > FOCUS_GAP_MS) void check();
  });
  // a deploy replaced the files this tab still points at: say so instead of failing
  window.addEventListener('vite:preloadError', e => {
    e.preventDefault();
    if (shown !== 'preload') { shown = 'preload'; notice(tr('A part of BetterSPICE could not be loaded: a new version may have been published. Reload to continue.')); }
  });
}
