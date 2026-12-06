// Keys another program on this PC holds as a global hotkey (desktop app on Windows, src-tauri hotkeys.rs): Windows hands
// such a key to that program and the app never sees it. A graphics driver's recording keys (AMD Radeon Software:
// Ctrl+Shift+C, S, G, M) took Calculators, Save as, Generate report and Quick model, and the keys just did nothing.
// Shortly after start-up the app asks which of its keys in force (the user's own included) are held: Keyboard shortcuts
// marks them, one notice per start lists the commands that cannot get their key (Don't show again remembers that set),
// and a key the user picks in Keyboard shortcuts is checked at once.
import { signal } from '@preact/signals';
import { allCommands, keysOf, normalise, type Command } from './commands';
import { rememberPref } from '@/state/ui';
import { isDesktop, tauriInvoke } from '@/agent/desktop';
import { tr, trf } from '@/i18n/tr';
import { commandLabel } from '@/i18n/commands';

/** the held keys, normalised ("Ctrl+Shift+C") */
export const heldKeys = signal<string[]>([]);
/** the key sets whose notice the user turned off (Don't show again), each a signature (heldSig) */
export const heldDismissed = signal<string[]>([]);
rememberPref('heldKeysDismissed', heldDismissed, v => Array.isArray(v) && v.every(x => typeof x === 'string'));

export interface HeldUse { id: string; label: string; key: string }
/** the notice on screen (null: none) */
export const heldNotice = signal<HeldUse[] | null>(null);

export const HELD_TEXT = "Taken by another program on this PC (for example a graphics driver's recording keys). Pick another key or free it in that program.";

/** is this key held by another program */
export const isHeld = (key: string, held: string[] = heldKeys.value) => !!key && held.includes(normalise(key));

/** commands whose key in force is a held one, one row per command and key */
export function heldInUse(cmds: Command[], held: string[]): HeldUse[] {
  if (!held.length) return [];
  const out: HeldUse[] = [];
  for (const c of cmds) {
    if (c.scope === 'dialog') continue;
    for (const k of keysOf(c.hotkey)) if (isHeld(k, held)) out.push({ id: c.id, label: c.label, key: k });
  }
  return out;
}

/** the exact set of keys a notice is about: Don't show again turns off that set only (a new held key shows again) */
export const heldSig = (uses: HeldUse[]) => [...new Set(uses.map(u => normalise(u.key)))].sort().join(' ');

/** the notice's text */
export const heldNoticeText = (uses: HeldUse[]) =>
  trf('Another program on this PC takes {keys} before BetterSPICE sees {them}: {commands}. Pick {other} in Keyboard shortcuts, or free {it} in that program (for example a graphics driver\'s recording keys).', {
    keys: uses.length === 1 ? tr('this key') : tr('these keys'),
    them: uses.length === 1 ? tr('it') : tr('them'),
    commands: uses.map(u => `${commandLabel(u).replace(/…$/, '')} (${u.key})`).join(', '),
    other: uses.length === 1 ? tr('another key') : tr('other keys'),
    it: uses.length === 1 ? tr('it') : tr('them'),
  });

/** which of `keys` are held: the desktop app asks Windows, elsewhere none are */
export async function probeHeld(keys: string[]): Promise<string[]> {
  if (!keys.length || !isDesktop()) return [];
  try { return (await tauriInvoke<string[]>('held_hotkeys', { keys })).map(normalise); } catch { return []; }
}

/** every key in force, each once */
export const keysInForce = (cmds: Command[] = allCommands()) => [...new Set(cmds.filter(c => c.scope !== 'dialog').flatMap(c => keysOf(c.hotkey)).map(normalise))];

let checkedAtStart = false;
/** After start-up: probe the keys in force, keep the held set, and show the notice once when a held key is in use and
 *  that set was not turned off. */
export async function checkHeldAtStart(probe: (keys: string[]) => Promise<string[]> = probeHeld): Promise<HeldUse[]> {
  if (checkedAtStart) return [];
  checkedAtStart = true;
  const held = await probe(keysInForce());
  heldKeys.value = held;
  const uses = heldInUse(allCommands(), held);
  if (uses.length && !heldDismissed.peek().includes(heldSig(uses))) heldNotice.value = uses;
  return uses;
}

/** A key the user just picked: probe it now, keep the held set right, and say whether it is held. */
export async function checkKey(key: string, probe: (keys: string[]) => Promise<string[]> = probeHeld): Promise<boolean> {
  if (!key) return false;
  const n = normalise(key);
  const held = (await probe([n])).includes(n);
  const rest = heldKeys.peek().filter(k => k !== n);
  heldKeys.value = held ? [...rest, n] : rest;
  return held;
}

/** Don't show again: this set of keys is not announced again (the marks in Keyboard shortcuts stay) */
export function dismissHeldNotice(forever: boolean) {
  const uses = heldNotice.peek();
  if (forever && uses) { const s = heldSig(uses); if (!heldDismissed.peek().includes(s)) heldDismissed.value = [...heldDismissed.peek(), s]; }
  heldNotice.value = null;
}

/** tests: start over */
export function resetHeldForTests() { checkedAtStart = false; heldKeys.value = []; heldNotice.value = null; heldDismissed.value = []; }
