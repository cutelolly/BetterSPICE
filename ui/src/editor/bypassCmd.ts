// Bypass commands (Inspector toggle, part menu, palette and hotkey): one op for the whole selection, one undo step.
// The rules live in editor/bypass.ts and in docops.ts (op 'bypass').
import * as C from '../state/circuit';
import { showToast } from '../state/ui';
import { tr, trf } from '@/i18n/tr';
import type { BscPart } from '../engine/types';
import { bypassOf, canBypass, canShort, type BypassMode } from './bypass';

/** The parts of the selection (or of `ids`) that can be bypassed (every part but a ground symbol). */
export function bypassTargets(ids: readonly string[] = C.selection.peek()): BscPart[] {
  const d = C.doc.peek();
  return ids.map(i => d.parts.find(p => p.id === i)).filter((p): p is BscPart => !!p && canBypass(p));
}

/** Leave `ids` out of the simulation as open or short, or put them back (null). A short is refused, with the reason,
 *  when a part in the list has other than two pins. Returns false when nothing could be done. */
export function setBypass(ids: readonly string[], mode: BypassMode | null): boolean {
  const parts = bypassTargets(ids);
  if (!parts.length) { showToast(tr('Select a part to bypass first (a ground symbol cannot be bypassed).')); return false; }
  if (mode === 'short') {
    const bad = parts.filter(p => !canShort(p));
    if (bad.length === 1) { showToast(trf('Only a two-pin part can be bypassed as a short: {ids} has more pins. Bypass it as open.', { ids: bad.map(p => p.id).join(', ') }), 6000); return false; }
    if (bad.length) { showToast(trf('Only a two-pin part can be bypassed as a short: {ids} have more pins. Bypass them as open.', { ids: bad.map(p => p.id).join(', ') }), 6000); return false; }
  }
  const ids2 = parts.filter(p => bypassOf(p) !== mode).map(p => p.id);
  if (!ids2.length) return true;
  return C.applyOps({ op: 'bypass', ids: ids2, mode }) !== null;
}

/** The hotkey: every selected part already bypassed -> back in the circuit; else bypass them all as open. */
export function toggleBypass(): boolean {
  const parts = bypassTargets();
  if (!parts.length) { showToast(tr('Select a part to bypass first (a ground symbol cannot be bypassed).')); return false; }
  return setBypass(parts.map(p => p.id), parts.every(p => bypassOf(p)) ? null : 'open');
}
