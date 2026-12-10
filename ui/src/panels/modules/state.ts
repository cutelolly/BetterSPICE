// Modules in the UI: the create dialog's state, which module the pin window shows, and the actions it takes (edit pins,
// put pins on a scope, pick a net inside). Everything that changes the document goes through applyOps (one undo step each).
import { signal, computed } from '@preact/signals';
import * as C from '@/state/circuit';
import type { BscDoc, BscProbe, BscSheet, BscSheetPin, PinDir, Pt } from '@/engine/types';
import { sheetPinAt } from '@/engine/types';
import { resolvePath, type SheetRef } from '@/editor/flatten';
import { proposeModule, type ModuleProposal, dirOf, pinNamed } from '@/editor/modules';
import type { ModPinSpec, PinSide, PlanSpec } from '@/editor/docops';
import { openDialog, showPane, viewMode } from '@/state/ui';
import { dockExtra } from '@/panels/dock-state';
import { addScope } from '@/panels/scope/scopes';

/* ------------------------------------------------------------ create dialog */
export interface ModuleDraft { ids: string[]; proposal: ModuleProposal | null; error: string }
export const moduleDraft = signal<ModuleDraft | null>(null);

/** Ctrl+G / the menus: ask what the pins of the new module are. Needs a selection; the reason it cannot be made is shown. */
export function openModuleDialog() {
  const ids = C.selection.peek().slice();
  const d = C.doc.peek();
  let proposal: ModuleProposal | null = null, error = '';
  if (!ids.length) error = 'Select the parts for the module first (drag a box around them).';
  else if (!d.parts.some(p => ids.includes(p.id)) && !(d.sheets || []).some(s => ids.includes('sh:' + s.id))) error = 'The selection holds no part or module. Select at least one (wires and labels alone cannot make a module).';
  else { try { proposal = proposeModule(d, ids, C.enclosingPins()); } catch (e) { error = e instanceof Error ? e.message : String(e); } }
  moduleDraft.value = { ids, proposal, error };
  openDialog('module');
}

/* ------------------------------------------------------------ the module the pin window shows */
export interface ModuleTarget {
  /** path of the module's own sheet (parentPath + itself) */
  path: SheetRef[];
  /** path of the document that holds the module's box */
  parentPath: SheetRef[];
  sheet: BscSheet;
  parent: BscDoc;
  /** why this one: it is selected, it is the sheet open now, or the window is pinned to it */
  how: 'selected' | 'open' | 'pinned';
}
/** Pin the window to one module (the full path to it); null: follow the selection or the open sheet. */
export const modulePin = signal<SheetRef[] | null>(null);

function targetAt(path: SheetRef[], how: ModuleTarget['how']): ModuleTarget | null {
  if (!path.length) return null;
  const parentPath = path.slice(0, -1), parent = resolvePath(C.root.value, parentPath);
  const sheet = parent?.sheets?.find(s => s.id === path[path.length - 1].id);
  return parent && sheet ? { path, parentPath, sheet, parent, how } : null;
}
export const moduleTarget = computed<ModuleTarget | null>(() => {
  const root = C.root.value; void root;
  const view = C.doc.value, vp = C.sheetPath.value;
  const pin = modulePin.value;
  if (pin) { const t = targetAt(pin, 'pinned'); if (t) return t; }
  const sel = C.selection.value.filter(s => s.startsWith('sh:'));
  if (sel.length === 1) {
    const sh = (view.sheets || []).find(s => 'sh:' + s.id === sel[0]);
    if (sh) return targetAt([...vp, { id: sh.id, name: sh.name }], 'selected');
  }
  if (vp.length) return targetAt(vp, 'open');
  return null;
});
/** The modules of the sheet on screen (to pick one when none is selected). */
export const modulesHere = computed(() => (C.doc.value.sheets || []).map(s => ({ id: s.id, name: s.name, pins: (s.pins || []).length })));

/** Show the pin window for a module of the open sheet (select it, open the Modules tab of the dock). */
export function showModulePins(sheetId: string) {
  modulePin.value = null;
  C.select(['sh:' + sheetId]);
  dockExtra.value = 'modules';
  showPane('dock');
  if (viewMode.value === 'analysis') viewMode.value = 'schematic';
  // room for a few pins (this session only: the saved layout is left as the user set it)
  const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--dock-h')) || 236;
  if (cur < 330) document.documentElement.style.setProperty('--dock-h', Math.max(cur, Math.min(330, window.innerHeight - 260)) + 'px');
}

/* ------------------------------------------------------------ editing */
/** The message of the last rejected edit (applyOps files it in the diagnostics). */
function lastOpError(): string {
  const l = C.docDiags.peek().filter(d => d.code === 'E_OP');
  return l.length ? l[l.length - 1].message.replace(/^Edit rejected \(\w+\): /, '') : 'The change was not made.';
}
/** Edit the module's pins; returns an error text or '' on success. `summary` names the step in Activity / Undo. */
export function editPins(t: ModuleTarget, pins: ModPinSpec[], summary?: string): string {
  C.clearDocDiags('E_OP');
  const r = C.applyOps({ op: 'modpins', sheet: t.sheet.id, pins }, 'user', { at: t.parentPath, summary });
  if (r !== null) return '';
  // null with no rejection filed: the change was already what the module is (nothing to do, no undo step, nothing to say);
  // a rejection is told once here and by the toast, and does not stay as a "Diagnostics 1" badge on a circuit that is fine
  if (!C.docDiags.peek().some(d => d.code === 'E_OP')) return '';
  const msg = lastOpError();
  C.clearDocDiags('E_OP');
  return msg;
}
/** The pin list as it stands, as specs that change nothing. */
export const keepAll = (sh: BscSheet): ModPinSpec[] => (sh.pins || []).map(p => ({ from: p.name, name: p.name, offset: p.offset, side: p.side }));

export function addPin(t: ModuleTarget, name: string, dir: PinDir, side: PinSide, tie: Pt | null): string {
  return editPins(t, [...keepAll(t.sheet), { name, dir, side, tie }], `Added pin ${name} to ${t.sheet.id}`);
}
export function removePin(t: ModuleTarget, name: string): string {
  return editPins(t, keepAll(t.sheet).filter(p => p.from !== name), `Removed pin ${name} from ${t.sheet.id}`);
}
export function renamePin(t: ModuleTarget, from: string, to: string): string {
  return editPins(t, keepAll(t.sheet).map(p => (p.from === from ? { ...p, name: to } : p)), `Renamed pin ${from} to ${to}`);
}
export function setPinDir(t: ModuleTarget, name: string, dir: PinDir): string {
  return editPins(t, keepAll(t.sheet).map(p => (p.from === name ? { ...p, dir } : p)), `Pin ${name} of ${t.sheet.id} is ${dir === 'in' ? 'an input' : dir === 'out' ? 'an output' : 'bidirectional'}`);
}
export function setPinSide(t: ModuleTarget, name: string, side: PinSide): string {
  // a new side: the first free place there (offset left out)
  return editPins(t, keepAll(t.sheet).map(p => (p.from === name ? { from: p.from, name: p.name, side } : p)), `Moved pin ${name} of ${t.sheet.id} to the ${({ l: 'left', r: 'right', t: 'top', b: 'bottom' })[side]}`);
}
/** Swap a pin with its neighbour on the same side (the slots stay, the pins trade them): order on that side. */
export function movePin(t: ModuleTarget, name: string, by: -1 | 1): string {
  const pins = (t.sheet.pins || []).filter(p => p.side === (pinNamed(t.sheet, name)?.side ?? 'l')).slice().sort((a, b) => a.offset - b.offset);
  const i = pins.findIndex(p => p.name === name), j = i + by;
  if (i < 0 || j < 0 || j >= pins.length) return '';
  const a = pins[i], b = pins[j];
  return editPins(t, keepAll(t.sheet).map(p => (p.from === a.name ? { ...p, offset: b.offset } : p.from === b.name ? { ...p, offset: a.offset } : p)), `Moved pin ${name} of ${t.sheet.id} ${by < 0 ? 'up' : 'down'}`);
}
/** Tie a pin to the net at a point inside the module (a net label of the pin's name goes there). */
export function tiePin(t: ModuleTarget, name: string, at: Pt): string {
  return editPins(t, keepAll(t.sheet).map(p => (p.from === name ? { ...p, tie: at } : p)), `Tied pin ${name} of ${t.sheet.id} to a net inside`);
}

/** Pick a point inside the module with the mouse: opens the module if it is not open, then the next click on the sheet is the answer. */
export async function pickInside(t: ModuleTarget, name: string, done: (err: string) => void) {
  const here = C.sheetPath.peek();
  if (JSON.stringify(here.map(r => r.id)) !== JSON.stringify(t.path.map(r => r.id))) {
    // go there: the root, then each sheet of the path
    C.gotoSheetLevel(0);
    for (const r of t.path) { if (!(await C.openSheet(r.id))) { done('The module could not be opened.'); return; } }
  }
  C.tool.value = { kind: 'pick', prompt: `Click a wire or pin inside ${t.sheet.name} to tie ${name} to its net`, onPick: p => {
    const cur = moduleTarget.peek() ?? t;
    const err = tiePin({ ...t, parent: cur.parent, sheet: resolveSheet(t) ?? t.sheet }, name, p);
    if (err) { done(err); return false; } // (the rejection is toasted once by the app; the pick stays armed so a better wire can be clicked)
    done('');
    return true;
  } };
}
function resolveSheet(t: ModuleTarget): BscSheet | undefined { return resolvePath(C.root.peek(), t.parentPath)?.sheets?.find(s => s.id === t.sheet.id); }

/* ------------------------------------------------------------ watching pins on a scope */
export const WATCH_DIRS: PinDir[] = ['in', 'out'];
const groupName = (sheetId: string, dir: PinDir) => `${sheetId} ${dir === 'in' ? 'IN' : 'OUT'}`;
export const probeOfPin = (parent: BscDoc, sheetId: string, pin: string): BscProbe | undefined => parent.probes.find(p => p.modSheet === sheetId && p.modPin === pin);
/** Probes of a module's pins that exist now. */
export const watchedPins = (parent: BscDoc, sheetId: string): BscProbe[] => parent.probes.filter(p => p.modSheet === sheetId);

/** Put the inputs and outputs of a module on the scope, grouped and named "S1 IN" / "S1 OUT" (one pane each). One undo step.
 *  Returns a sentence for the user. */
export function watchModule(t: ModuleTarget): string {
  const sh = t.sheet, pins = (sh.pins || []).filter(p => p.dir === 'in' || p.dir === 'out');
  if (!pins.length) return `${sh.name} has no pin marked input or output yet. Mark them in the pin window first (direction is a label, it does not change the circuit).`;
  const todo = pins.filter(p => !probeOfPin(t.parent, sh.id, p.name));
  if (!todo.length) return `Every input and output of ${sh.id} is on the scope already.`;
  // one pane per group: the one that holds the group's probes already, else a new one
  const paneOf = new Map<string, number>();
  for (const dir of WATCH_DIRS) {
    const g = groupName(sh.id, dir);
    const have = t.parent.probes.find(p => p.group === g);
    if (todo.some(p => p.dir === dir)) paneOf.set(g, have ? Math.max(0, Math.floor(Number(have.scope) || 0)) : -1);
  }
  let fresh = !anyProbes();
  for (const [g, v] of paneOf) if (v < 0) { paneOf.set(g, fresh ? 0 : addScope()); fresh = false; }
  const ops = todo.map(p => {
    const dir = p.dir as PinDir, g = groupName(sh.id, dir);
    return { op: 'probe' as const, probe: { label: `${sh.id} ${p.name}`, kind: 'v' as const, at: sheetPinAt(sh, p), scope: paneOf.get(g)!, group: g, modSheet: sh.id, modPin: p.name } };
  });
  const r = C.applyOps(ops, 'user', { at: t.parentPath, summary: `Put ${todo.length} pins of ${sh.id} on the scope` });
  return r === null ? lastOpError() : `Put ${todo.length} pin${todo.length > 1 ? 's' : ''} of ${sh.id} on the scope: ${[...paneOf.keys()].join(' and ')}.`;
}
const anyProbes = () => C.root.peek().probes.length > 0;
export function unwatchModule(t: ModuleTarget): string {
  const ids = watchedPins(t.parent, t.sheet.id).map(p => 'p:' + p.label);
  if (!ids.length) return 'Nothing of this module is on the scope.';
  const r = C.applyOps({ op: 'del', ids }, 'user', { at: t.parentPath, summary: `Took the pins of ${t.sheet.id} off the scope` });
  return r === null ? lastOpError() : `Took ${ids.length} probe${ids.length > 1 ? 's' : ''} off the scope.`;
}

/** The plan spec from the create dialog's rows. */
export function planSpec(rows: { net: number; name: string; dir: PinDir; side: PinSide }[]): PlanSpec[] {
  const perSide: Record<string, number> = {};
  return rows.map(r => ({ net: r.net, name: r.name.trim(), dir: r.dir, side: r.side, order: (perSide[r.side] = (perSide[r.side] ?? -1) + 1) }));
}
export { dirOf };
export type { BscSheetPin };
