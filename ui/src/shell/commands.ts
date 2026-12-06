// Command registry: one source for menus, toolbar, palette and global hotkeys.
// The editor (AG4) registers its own commands here via `register`.
import { signal, effect } from '@preact/signals';
import { latinKey, PUNCT, fieldOwnsKey } from '@/editor/keymap';
import { showToast, rememberPref } from '@/state/ui';
import { tr } from '@/i18n/tr';

export interface Command {
  id: string;
  label: string;
  /** Display form, e.g. "Ctrl+S", "F5", "Shift+E", "Space". Also used for matching. The key in force: the user's own
   *  binding (Keyboard shortcuts) when there is one, else `defaultHotkey`. */
  hotkey?: string;
  /** the key the command ships with (set by register / registerAll) */
  defaultHotkey?: string;
  run: () => void;
  /** e.g. "File/Save". The last segment is ignored; the first is the top menu. */
  menuPath?: string;
  /** Menu group number; separators are drawn between groups. */
  group?: number;
  /** in its menu, right after this command (same group): a command registered from another module (File > Import
   *  report… loads before the core commands, so registry order put it above Import) */
  after?: string;
  enabled?: () => boolean;
  /** said (toast) when the command runs while disabled, e.g. its hotkey with nothing selected */
  disabledHint?: string;
  checked?: () => boolean;
  /** who handles the key: 'shell' (default), 'editor' (the canvas handles it first; the entry adds menu and palette rows), 'dialog' (only while an overlay is open) */
  scope?: 'shell' | 'editor' | 'dialog';
  /** handled before the editor's own key handling (capture phase) */
  priority?: boolean | (() => boolean);
  /** run from a text field without taking focus out of it (the field's text is neither committed nor lost) */
  keepFocus?: boolean;
}

const registry = new Map<string, Command>();
/** Bumped on every change so menus and the palette re-render. */
export const commandsVersion = signal(0);

export function register(id: string, label: string, hotkey: string | undefined, run: () => void, menuPath?: string, extra: Partial<Command> = {}): Command {
  const c: Command = { id, label, hotkey, run, menuPath, ...extra };
  registry.set(id, c);
  applyBinding(c);
  commandsVersion.value++;
  return c;
}

export function registerAll(cmds: Command[]) {
  for (const c of cmds) { registry.set(c.id, c); applyBinding(c); }
  commandsVersion.value++;
}

// ---------- the user's own keys (Help > Keyboard shortcuts) ----------

/** Only what differs from the defaults: command id -> its key ('' = no key). A later change of a default still reaches
 *  everyone who did not change that key. Remembered per viewer with the other preferences. */
export const keyOverrides = signal<Record<string, string>>({});
const okOverrides = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v as object).every(x => typeof x === 'string');

function applyBinding(c: Command) {
  if (c.defaultHotkey === undefined) c.defaultHotkey = c.hotkey ?? '';
  const o = keyOverrides.peek()[c.id];
  c.hotkey = (o === undefined ? c.defaultHotkey : o) || undefined;
}
function applyAll() { for (const c of registry.values()) applyBinding(c); commandsVersion.value = commandsVersion.peek() + 1; }
rememberPref('keys', keyOverrides, okOverrides);
effect(() => { keyOverrides.value; applyAll(); });

/** the keys of a binding as a list ("Ctrl+Y / Ctrl+Shift+Z" has two) */
export const keysOf = (h: string | undefined): string[] => (h ?? '').split(' / ').map(s => s.trim()).filter(Boolean);

/** The key a command answers to now, for hints and tooltips ("Ctrl+R"); '' when it has none. Reads the command
 *  version, so a component or computed that calls it redraws when the user rebinds a key. */
export function hotkeyOf(id: string): string {
  commandsVersion.value;
  return keysOf(registry.get(id)?.hotkey)[0] ?? '';
}
/** a hint fragment: "Space" -> " (Space)" for a tooltip, '' with no key */
export const hotkeyParen = (id: string) => { const k = hotkeyOf(id); return k ? ` (${k})` : ''; };

/** Keys the app keeps for itself: they cannot be given to another command. */
export function reservedReason(key: string): string | null {
  const n = normalise(key);
  if (n === 'Esc') return 'Esc always cancels and closes';
  if (n === 'F1') return 'F1 opens the user guide at the thing under the mouse';
  if (n === 'Ctrl+Shift+R') return 'Ctrl+Shift+R reloads the page, which would throw the circuit away';
  return null;
}

/** other commands that already answer to this key (a dialog-only command never clashes with a canvas one) */
export function conflictsFor(id: string, key: string): Command[] {
  const n = normalise(key), me = registry.get(id);
  return [...registry.values()].filter(c => c.id !== id && c.hotkey && keysOf(c.hotkey).some(a => normalise(a) === n) && (c.scope === 'dialog') === (me?.scope === 'dialog'));
}

function setOverride(id: string, key: string | undefined) {
  const c = registry.get(id);
  const next = { ...keyOverrides.peek() };
  const def = c?.defaultHotkey ?? '';
  if (key === undefined || key === def) delete next[id]; else next[id] = key;
  keyOverrides.value = next;
}
/** Give a command a key ('' clears it). With `replace`, another command holding the key loses it (just that key). */
export function setBinding(id: string, key: string, replace = false): { ok: boolean; why?: string; conflicts?: Command[] } {
  const why = key ? reservedReason(key) : null;
  if (why) return { ok: false, why };
  if (!registry.has(id)) return { ok: false, why: 'No such command' };
  const clash = key ? conflictsFor(id, key) : [];
  if (clash.length && !replace) return { ok: false, conflicts: clash };
  const next = { ...keyOverrides.peek() };
  const put = (cid: string, k: string) => { const d = registry.get(cid)?.defaultHotkey ?? ''; if (k === d) delete next[cid]; else next[cid] = k; };
  for (const o of clash) put(o.id, keysOf(o.hotkey).filter(a => normalise(a) !== normalise(key)).join(' / '));
  put(id, key ? normalise(key) : '');
  keyOverrides.value = next;
  return { ok: true };
}
export const resetBinding = (id: string) => setOverride(id, undefined);
export const resetAllBindings = () => { keyOverrides.value = {}; };
export const bindingChanged = (id: string) => { keyOverrides.value; return id in keyOverrides.peek(); };

/** While set, the next key press goes to this function instead of running a command (the Edit button of Keyboard shortcuts). */
let keyCapture: ((e: KeyboardEvent) => void) | null = null;
export const captureNextKey = (f: ((e: KeyboardEvent) => void) | null) => { keyCapture = f; };

export function unregister(id: string) {
  registry.delete(id);
  commandsVersion.value++;
}

export function getCommand(id: string) { return registry.get(id); }
export function allCommands(): Command[] { return [...registry.values()]; }

export function runCommand(id: string): boolean {
  const c = registry.get(id);
  if (!c) return false;
  if (c.enabled && !c.enabled()) { if (c.disabledHint) showToast(tr(c.disabledHint), 3500); return false; }
  c.run();
  return true;
}

export function menuCommands(menu: string): Command[] {
  const list = allCommands()
    .filter(c => c.menuPath && c.menuPath.split('/')[0] === menu)
    .sort((a, b) => (a.group ?? 0) - (b.group ?? 0));
  // commands that follow another one move right behind it (when it is in this menu and group)
  for (const c of list.filter(c => c.after)) {
    const at = list.findIndex(x => x.id === c.after);
    if (at < 0 || (list[at].group ?? 0) !== (c.group ?? 0)) continue;
    list.splice(list.indexOf(c), 1);
    list.splice(list.findIndex(x => x.id === c.after) + 1, 0, c);
  }
  return list;
}

// ---------- hotkeys ----------

/** Normalise a KeyboardEvent to the hotkey display form ("Ctrl+Shift+S", "F5", "Space", "E"). */
export function eventToHotkey(e: KeyboardEvent): string {
  const parts: string[] = [];
  // AltGr reports Ctrl+Alt on Windows; it types a character (German [ ] are AltGr+8 / 9), it is no shortcut modifier
  const altGr = !!e.getModifierState?.('AltGraph');
  if ((e.ctrlKey || e.metaKey) && !altGr) parts.push('Ctrl');
  if (e.altKey && !altGr) parts.push('Alt');
  let k = latinKey(e);
  if (k === ' ') k = 'Space';
  else if (k === 'Escape') k = 'Esc';
  else if (k === 'Delete') k = 'Del';
  else if (k.length === 1) k = k.toUpperCase();
  // Shift is significant for letters/named keys, but not for symbols that need it to type ("+", "?").
  if (e.shiftKey && (k.length > 1 || /[A-Z0-9]/.test(k))) parts.push('Shift');
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return '';
  parts.push(k);
  return parts.join('+');
}

/** unshifted punctuation -> its shifted glyph: "Shift+]" in the registry is the "}" a keyboard reports */
const SHIFTED = new Map(Object.values(PUNCT));

export function normalise(h: string): string {
  const p = h.split('+').map(s => s.trim());
  let key = p.pop()!;
  let mods = ['Ctrl', 'Alt', 'Shift'].filter(m => p.includes(m));
  if (mods.includes('Shift') && SHIFTED.has(key)) { key = SHIFTED.get(key)!; mods = mods.filter(m => m !== 'Shift'); }
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join('+');
}

const isTyping = (e: KeyboardEvent) => fieldOwnsKey(e.target, e.key);

/** Editor-scope hotkeys that still work while a text field has focus (file operations). */
const TYPING_OK = new Set(['Ctrl+S', 'Ctrl+Shift+S', 'Ctrl+O']);
/** Browser reload keys: the WebView would reload the whole page when nothing prevents them. */
const RELOAD = new Set(['F5', 'Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+F5']);

export function findCommand(n: string): Command | undefined {
  n = normalise(n);
  for (const c of registry.values()) {
    if (!c.hotkey) continue;
    for (const alt of c.hotkey.split(' / ')) if (normalise(alt) === n) return c;
  }
  return undefined;
}

/**
 * Install the global hotkey handler. Two phases: priority commands (and everything while a dialog / menu is open)
 * run in the capture phase before the editor; the rest run after it and skip keys the editor already handled.
 */
export function installHotkeys(isBlocked: () => boolean, isSuspended: () => boolean = () => false): () => void {
  const handle = (e: KeyboardEvent, capture: boolean) => {
    const hk = eventToHotkey(e);
    if (!hk) return;
    if (keyCapture) { e.preventDefault(); e.stopPropagation(); if (capture && !e.repeat) keyCapture(e); return; }
    // a modal editor outside the shell (the symbol editor) owns the keyboard; only Esc still reaches it
    // (F1 still opens the guide there: the symbol editor has its own section)
    if (hk !== 'Esc' && hk !== 'F1' && isSuspended()) return;
    // Esc in a value drop-down (PresetMenu) closes only that menu, which takes the key itself; the capture phase here
    // closed the dialog behind it first
    if (hk === 'Esc' && e.target instanceof Element && e.target.closest('.pi-menu')) return;
    // the user guide panel reads its own keys (Space and the letters scroll and search there); only F1 is global
    if (hk !== 'F1' && e.target instanceof Element && e.target.closest('.guide-root')) return;
    const typing = isTyping(e);
    if (typing && !hk.startsWith('Ctrl') && !/^F\d+$/.test(hk) && hk !== 'Esc') return;
    const blocked = isBlocked();
    // a key no command takes must not reload the page from a text field or behind a dialog either
    const noReload = () => { if (capture && RELOAD.has(hk)) e.preventDefault(); };
    const c = findCommand(hk);
    if (!c) { noReload(); return; }
    // Canvas-level commands (undo, select all, copy / cut / paste, duplicate, rotate, ...) never run from a text field:
    // the field owns those keys (native select-all, copy, undo). Only the file keys keep working while typing.
    if (typing && c.scope === 'editor' && !TYPING_OK.has(normalise(hk))) { noReload(); return; }
    // a text field has focus, so the editor ignores the key: the shell runs it in the capture phase, after the field
    // commits its text (blur), because number fields stop propagation and the bubble phase never saw F5 or Ctrl+S
    const fromField = typing && hk !== 'Esc' && !blocked;
    const prio = fromField || (typeof c.priority === 'function' ? c.priority() : !!c.priority);
    // Esc from a text field reaches the field first (it cancels the edit there and stops the key); the dialog closes or
    // the AI is taken over only when the field lets the key through. Closing the dialog in the capture phase unmounted
    // the field mid-edit, and its unmount commit applied the text Esc was meant to throw away.
    const fieldEsc = typing && hk === 'Esc';
    if (capture) {
      if (fieldEsc) return;
      if (!prio && !blocked) return;
      if (blocked && !prio && hk !== 'Ctrl+K') { noReload(); return; } // dialog open: swallow nothing else
    } else {
      if (fieldEsc ? e.defaultPrevented : prio || blocked || e.defaultPrevented) return;
    }
    if (c.enabled && !c.enabled()) { if (c.disabledHint) { e.preventDefault(); showToast(tr(c.disabledHint), 3500); } return; }
    e.preventDefault();
    if (fromField && !c.keepFocus) (e.target as HTMLElement).blur();
    c.run();
  };
  const onCap = (e: KeyboardEvent) => handle(e, true);
  const onBub = (e: KeyboardEvent) => handle(e, false);
  window.addEventListener('keydown', onCap, true);
  window.addEventListener('keydown', onBub);
  return () => { window.removeEventListener('keydown', onCap, true); window.removeEventListener('keydown', onBub); };
}

// ---------- fuzzy search ----------

/** Subsequence fuzzy match. Returns a score (higher is better) or -1 when no match. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const t = text.toLowerCase();
  if (!q) return 0;
  const direct = t.indexOf(query.toLowerCase().trim());
  if (direct >= 0) return 1000 - direct * 2 - t.length * 0.1;
  let score = 0, ti = 0, prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    while (ti < t.length) {
      if (t[ti] === ch) { found = ti; break; }
      ti++;
    }
    if (found < 0) return -1;
    const startOfWord = found === 0 || /[\s/._-]/.test(t[found - 1]);
    score += 10 + (found === prev + 1 ? 15 : 0) + (startOfWord ? 20 : 0);
    prev = found;
    ti++;
  }
  return score - t.length * 0.1;
}
