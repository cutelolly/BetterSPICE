// Per-part view settings that stay with the part until it is deleted: the Inspector slider ranges (part.sliders,
// { key: { min, max, log } }). They are the part's own, saved in the .bsc and copied with the part, but they are not
// edits of the circuit: setting one adds no undo step, and Undo / Redo of the circuit edits around it keep the range
// the part has now (state/circuit.ts restore). The engines, the SPICE export and verify never read them.
import type { BscDoc, BscPart } from '../engine/types';
import { replaceAtPath, resolvePath, type SheetRef } from './flatten';

/** The keys of a part that are view settings of this kind (kept through Undo and Redo). */
export const VIEW_KEYS = ['sliders'] as const;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function carryPart(from: BscPart | undefined, to: BscPart): BscPart {
  if (!from) return to;
  let out: BscPart | null = null;
  for (const k of VIEW_KEYS) {
    const a = (from as unknown as Record<string, unknown>)[k], b = (to as unknown as Record<string, unknown>)[k];
    if (same(a, b)) continue;
    out ??= { ...to };
    if (a === undefined) delete (out as unknown as Record<string, unknown>)[k]; else (out as unknown as Record<string, unknown>)[k] = a;
  }
  return out ?? to;
}

/**
 * `to` (a state Undo or Redo goes back to) with the view settings every part has in `from` (the state now), matched by
 * part id, in the circuit and in every sheet held in it. A part only `to` has (one Undo brings back after a delete) keeps
 * its own. Returns `to` itself when nothing differs, so an Undo back to the saved state still reads as saved.
 */
export function carryViewSettings(from: BscDoc, to: BscDoc, analysisKind = true): BscDoc {
  if (from === to) return to;
  // the Simulate analysis kind (doc.sim.analysis) is the same kind of setting: set without a history step, so it holds in
  // every state Undo and Redo go to (BRK-06). `analysisKind` false is the "is it the saved state" test, which ignores it.
  if (analysisKind && from.sim?.analysis !== to.sim?.analysis) {
    const sim = { ...(to.sim ?? {}) } as Record<string, unknown>;
    if (from.sim?.analysis === undefined) delete sim.analysis; else sim.analysis = from.sim.analysis;
    return carryViewSettings(from, { ...to, sim } as BscDoc, false);
  }
  const byId = new Map((from.parts ?? []).map(p => [p.id, p]));
  let changed = false;
  const parts = (to.parts ?? []).map(p => { const q = carryPart(byId.get(p.id), p); if (q !== p) changed = true; return q; });
  let sheets = to.sheets;
  if (to.sheets?.length && from.sheets?.length) {
    const sheetById = new Map(from.sheets.map(sheet => [sheet.id, sheet]));
    const updatedSheets = to.sheets.map(sheet => {
      const sourceSheet = sheetById.get(sheet.id);
      const sourceDocument = sourceSheet?.doc && typeof sourceSheet.doc === 'object' ? (sourceSheet.doc as BscDoc) : null;
      const targetDocument = sheet.doc && typeof sheet.doc === 'object' ? (sheet.doc as BscDoc) : null;
      if (!sourceDocument || !targetDocument) return sheet;
      const carriedDocument = carryViewSettings(sourceDocument, targetDocument);
      return carriedDocument === targetDocument ? sheet : { ...sheet, doc: carriedDocument };
    });
    if (updatedSheets.some((sheet, index) => sheet !== to.sheets![index])) { sheets = updatedSheets; changed = true; }
  }
  return changed ? { ...to, parts, ...(sheets ? { sheets } : {}) } : to;
}

/**
 * `to` (a state in the undo or redo history) with the view settings part `fromId` of the sheet at `path` has in `from` (the
 * state now), given to its part `toId` (the same part under the name it had then, before or after a rename), or null when
 * `to` has no such part (the state before the part was added or after it was deleted). A setting set now holds in every
 * state of the part's life, so Undo past the part's add or its rename and Redo keep it.
 */
export function carryPartsAt(from: BscDoc, to: BscDoc, path: SheetRef[], fromId: string, toId = fromId): BscDoc | null {
  const fd = resolvePath(from, path), td = resolvePath(to, path);
  if (!fd || !td) return null;
  const k = td.parts.findIndex(p => p.id === toId);
  if (k < 0) return null;
  const src = fd.parts.find(p => p.id === fromId);
  const q = carryPart(src, td.parts[k]);
  if (q === td.parts[k]) return to;
  const parts = td.parts.slice();
  parts[k] = q;
  return replaceAtPath(to, path, { ...td, parts });
}
