// File > Quit and Help > Open log folder (UX-8). Both are desktop-window things: in a browser tab they are off with a reason.
// Quit does what closing the window does: nothing unsaved closes at once; unsaved tabs ask Save / Don't save / Cancel (the same
// words as the window's own close prompt, src-tauri desktop.rs) before anything closes.
import * as C from '@/state/circuit';
import { showToast } from '@/state/ui';
import { dropAllAutosave } from '@/state/autosave';
import { isDesktop } from '@/agent/desktop';
import { unsavedMessage } from './unsaved';
import { tr, trf } from '@/i18n/tr';

const core = () => import('@tauri-apps/api/core');

export async function quitApp(): Promise<void> {
  if (!isDesktop()) { showToast(tr('This is BetterSPICE in a browser tab: close the tab to leave.')); return; }
  const { invoke } = await core();
  // The backend closes the window the normal way, so unsaved tabs get the window's own (tested) Save / Don't save /
  // Cancel prompt and save path. The prompt below is only for an older backend without quit_app.
  try { await invoke('quit_app'); return; } catch (e) { if (!/quit_app|not found|unknown/i.test(String(e))) { showToast(trf('Quit was not done ({error}).', { error: String(e) }), 8000, { kind: 'error' }); return; } }
  const dirty = C.docs.peek().filter(t => t.dirty);
  if (dirty.length) {
    let r: unknown;
    try {
      r = await invoke('plugin:dialog|message', { title: tr('Unsaved changes'), message: unsavedMessage(dirty.map(t => t.title)), kind: 'warning', buttons: { YesNoCancelCustom: [tr('Save'), tr("Don't save"), tr('Cancel')] } });
    } catch (e) { showToast(trf('Quit was not done ({error}). Save your work and close the window instead.', { error: String(e) }), 8000, { kind: 'error' }); return; }
    const said = typeof r === 'string' ? r : r && typeof r === 'object' ? String(Object.values(r as object)[0]) : '';
    if (said === 'Save' || said === 'Yes' || said === tr('Save')) {
      const FILE = await import('../editor/file');
      const start = C.activeDoc.peek();
      for (const t of C.docs.peek().filter(x => x.dirty)) {
        C.switchTab(t.id);
        if (!(await FILE.saveFile())) { showToast(trf('Quit cancelled: {name} was not saved.', { name: t.title }), 6000); return; }
      }
      if (C.docs.peek().some(t => t.id === start)) C.switchTab(start);
    } else if (said === "Don't save" || said === 'No' || said === tr("Don't save")) {
      // the unsaved copy kept for crash recovery was discarded on purpose
      dropAllAutosave();
    } else return; // Cancel, or the dialog closed
  }
  try { (await import('../state/autosave')).autosaveNow(); } catch { /* storage unavailable */ }
  await invoke('close_now').catch(e => showToast(trf('BetterSPICE could not close itself ({error}). Close the window.', { error: String(e) }), 8000, { kind: 'error' }));
}

/** Where the log is: the desktop app asks its backend to open the folder; without that command (older backend) the path is
 *  copied and shown instead, so it can be pasted into Explorer. */
export async function openLogFolder(): Promise<void> {
  if (!isDesktop()) { showToast(tr('The log is in the desktop app. In a browser tab, errors are in the browser console (F12).')); return; }
  const { invoke } = await core();
  try { await invoke('open_log_folder'); return; } catch { /* no such command here: show the path */ }
  try {
    const info = await invoke<{ logFile?: string }>('app_info');
    const f = info.logFile ?? '';
    if (!f) throw new Error('no path');
    await navigator.clipboard?.writeText(f).catch(() => { /* not allowed: the toast still shows it */ });
    showToast(trf('The log is {path} (the path is copied: paste it into Explorer or the Run box).', { path: f }), 12000);
  } catch (e) { showToast(trf('Could not find the log ({error}).', { error: String(e) }), 6000, { kind: 'error' }); }
}
