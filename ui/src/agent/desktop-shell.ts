// Desktop-only shell glue (src-tauri/src/desktop.rs): recent files in the File menu, files opened from Explorer /
// the command line (file associations, single instance), the unsaved-changes prompt on close, About versions.
// In the browser only `appInfo` is filled (engine names); everything else is a no-op.
import { effect, signal } from '@preact/signals';
import * as C from '../state/circuit';
import * as D from './desktop';
import { controlApiWarning } from './controlStatus';
import { tr, trf } from '@/i18n/tr';
import { locale } from '@/i18n/core';

export interface RecentFile { path: string; name: string; time: number }
/** PSpice for Cadence-encrypted vendor models (desktop app_info): found or not, its path, Wine on Linux, how to enable it. */
export interface PspiceInfo { found: boolean; path?: string | null; wine?: string | null; via?: 'native' | 'wine'; steps?: string }
export interface AppInfo { app: string; version: string; engine: string; ngspice: string; webview?: string; tauri?: string; os?: string; configDir?: string; mode: 'desktop' | 'browser'; pspice?: PspiceInfo }

/** PSpice on this computer: true / false in the desktop app once app_info answered, null in the browser or before. */
export function pspiceAvailable(): boolean | null {
  const p = appInfo.value.pspice;
  return appInfo.value.mode === 'desktop' && p ? !!p.found : null;
}
/** How to make PSpice available here (the backend's text for this OS), for tooltips. */
export function pspiceSteps(): string {
  return appInfo.value.pspice?.steps ?? 'Install PSpice for TI (Windows), or Wine + PSpice for TI (Linux). It is not available on macOS or in the browser.';
}

/** Most recently opened / saved circuits (desktop), newest first. */
export const recentFiles = signal<RecentFile[]>([]);
/** Versions for the About dialog. The browser build has no app_info command: the hosted web app's build is told its
 *  version (VITE_BS_VERSION, set by scripts/web/deploy-app.sh), any other build knows the package.json version it was
 *  built from (__BS_VERSION__, vite.config.ts); the desktop app replaces this from app_info at start. A fixed "0.2.1"
 *  stood here, so a build without either said 0.2.1 in About and Report a problem. */
export const builtVersion = (): string => String(import.meta.env?.VITE_BS_VERSION || (typeof __BS_VERSION__ === 'string' ? __BS_VERSION__ : '') || 'unknown');
export const appInfo = signal<AppInfo>({ app: 'BetterSPICE', version: builtVersion(), engine: 'bs-engine (WebAssembly)', ngspice: 'not available in the browser (desktop app only)', mode: 'browser' });

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}
async function toast(msg: string) { try { (await import('../state/ui')).showToast(msg); } catch { console.info(msg); } }
function fileDiag(message: string, fix: string) {
  C.docDiags.value = [...C.docDiags.peek().filter(d => d.message !== message), { severity: 'error', code: 'E_FILE', message, fix, parts: [], at: [], time: null, source: 'editor' }];
}

/** Open a file by path: .bsc in a new tab (or the empty start tab), .bspart / .bssym into the user parts library. */
export async function openPath(path: string): Promise<boolean> {
  let text: string;
  try { text = await D.readText(path); } catch (e) { fileDiag(`Cannot open ${path}: ${e}`, /only reads its own files/.test(String(e)) ? 'File > Open still opens it when you type its name in the dialog. To reach it from here, rename it to .bsc.' : 'Check that the file still exists. It is removed from the recent list.'); return false; }
  if (/\.(bspart|bssym)$/i.test(path)) {
    try {
      const L = await import('../editor/userlib');
      const j = JSON.parse(text);
      const it = /\.bssym$/i.test(path) ? await L.saveUserSymbol(j) : await L.saveUserPart(j);
      await toast(trf('Added {name} to My parts', { name: it.name }));
      return true;
    } catch (e) { fileDiag(`${path} cannot be added to the parts library: ${e instanceof Error ? e.message : e}`, 'Open it in the Part Wizard / Symbol editor and fix the reported field.'); return false; }
  }
  const already = C.docs.peek().find(t => t.path && t.path.toLowerCase() === path.toLowerCase());
  if (already) { C.switchTab(already.id); return true; }
  const fresh = C.isFreshStart();
  const open = () => (fresh ? C.openDoc(text, path) : C.openTab(text, path) !== null);
  // a file of many megabytes (tens of thousands of parts) takes seconds: say so with a spinner (HX4-16)
  const ok = text.length >= 1_500_000 ? await (await import('../state/ui')).whileBusy(trf('Opening {name} ({mb} MB)…', { name: path.split(/[\\/]/).pop(), mb: (text.length / 1e6).toFixed(1) }), open) : open();
  if (ok) invoke('add_recent', { path }).catch(e => toast(trf('{path} opened, but the recent files list could not be updated: {error}', { path, error: String(e) })));
  return ok;
}

/* ------------------------------------------------------------ File menu: recent files */
let registered: string[] = [];
async function syncRecentMenu(list: RecentFile[]) {
  const cmds = await import('../shell/commands');
  for (const id of registered) cmds.unregister(id);
  registered = [];
  list.slice(0, 8).forEach((r, i) => {
    const id = `file.recent.${i}`;
    cmds.register(id, `Recent: ${r.name}`, undefined, () => { openPath(r.path); }, `File/Recent ${i + 1}`, { group: 8 });
    registered.push(id);
  });
  if (list.length) {
    cmds.register('file.recent.clear', 'Clear recent files', undefined, () => {
      // no confirmation: Undo puts the list back (oldest first, so the newest ends on top)
      const before = recentFiles.peek();
      invoke('clear_recent').then(async () => (await import('../state/ui')).showToast(tr('Cleared the recent files'), 6000, {
        // one after the other: add_recent reads, edits and writes the list, so calls in parallel kept only some entries
        action: { label: tr('Undo'), run: () => { void [...before].reverse().reduce<Promise<unknown>>((p, r) => p.then(() => invoke('add_recent', { path: r.path }).catch(() => { /* file gone */ })), Promise.resolve()); } },
      })).catch(e => toast(trf('Cannot clear the recent list: {error}', { error: String(e) })));
    }, 'File/Clear recent', { group: 8 });
    registered.push('file.recent.clear');
  }
}

/* ------------------------------------------------------------ close with unsaved changes */
function dirtyTitles(): string[] {
  const tabs = C.docs.value.filter(t => t.dirty).map(t => t.title);
  return tabs;
}

async function saveAllAndClose() {
  const FILE = await import('../editor/file');
  const start = C.activeDoc.peek();
  for (const t of C.docs.peek().filter(x => x.dirty)) {
    C.switchTab(t.id);
    const p = await FILE.saveFile();
    if (!p) { await toast(trf('Close cancelled: {name} was not saved.', { name: t.title })); return; } // user cancelled Save As
  }
  if (C.docs.peek().some(t => t.id === start)) C.switchTab(start);
  // the stored tabs and unsaved copies must show what was just saved (their timers may not have run yet)
  try { (await import('../state/autosave')).autosaveNow(); } catch { /* storage unavailable */ }
  await invoke('close_now');
}

/* ------------------------------------------------------------ start */
let started = false;
export async function startDesktopShell() {
  if (started || typeof window === 'undefined') return;
  started = true;
  if (!D.isDesktop()) return;
  const { listen } = await import('@tauri-apps/api/event');
  // 语言变化只影响原生对话框；旧后端没有此命令时保持英文，不重复打扰用户。
  effect(() => { invoke('set_ui_language', { language: locale.value }).catch(() => { /* 旧版桌面后端 */ }); });
  try {
    const info = await invoke<any>('app_info');
    appInfo.value = { ...info, mode: 'desktop' };
    // the release app has no console: a control API that could not start (port taken) must be said here
    const api = info?.controlApi;
    if (controlApiWarning(api)) await toast(trf('AI agents cannot connect: the control API is off ({error}). Details: {log}', { error: api.error ?? tr('not started'), log: info.logFile ?? 'betterspice.log' }));
  } catch (e) { console.warn('app_info failed', e); appInfo.value = { ...appInfo.peek(), mode: 'desktop', engine: `unknown (app_info failed: ${e})` }; }

  // recent files
  await listen<RecentFile[]>('app://recent', ev => { recentFiles.value = ev.payload; });
  effect(() => { syncRecentMenu(recentFiles.value).catch(e => console.warn('recent menu', e)); });
  invoke<RecentFile[]>('recent_files').then(l => { recentFiles.value = l; }).catch(e => toast(trf('The recent files list could not be loaded: {error}', { error: String(e) })));

  // files from Explorer / the command line
  await listen<{ paths: string[] }>('app://open-files', async ev => { for (const p of ev.payload.paths) await openPath(p); });
  // a file double-clicked in Explorer must never vanish silently: say so when the hand-over fails
  const requested = await invoke<string[]>('take_open_requests').catch(e => { toast(trf('Files passed to BetterSPICE could not be collected: {error}. Open them with File > Open.', { error: String(e) })); return [] as string[]; });
  for (const p of requested) await openPath(p);

  // unsaved changes: the Rust close handler asks, then tells us to save
  // if the close guard cannot be armed, closing the window would discard unsaved work without asking: warn once
  let dirtyWarned = false;
  effect(() => {
    const t = dirtyTitles();
    invoke('set_dirty', { dirty: t.length > 0, titles: t }).catch(e => {
      if (dirtyWarned) return;
      dirtyWarned = true;
      toast(trf('Unsaved-changes protection is off ({error}): save before closing the window.', { error: String(e) }));
    });
  });
  await listen('app://save-and-close', () => { saveAllAndClose().catch(e => toast(trf('Saving before close failed: {error}', { error: String(e) }))); });
  (await import('../shell/Updates')).startUpdates().catch(e => console.warn('updates', e));
}

startDesktopShell().catch(e => console.error('desktop shell glue failed to start', e));
