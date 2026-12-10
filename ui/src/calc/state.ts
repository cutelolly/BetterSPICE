// The calculators' session state: which calculator the window shows, each calculator's values, choices, solved field
// and units (kept for the session, also across a reload of the page), and the recent ones the picker offers on 1 to 3.
import { signal } from '@preact/signals';
import { CALCS } from './defs/index';
import type { AdvState, CalcDef, CalcState, CalcSuggestion, Field } from './types';
import { openDialog } from '@/state/ui';

const SS = 'bs.calc.session', RECENT = 'bs.calc.recent';
interface Saved { id: string; states: Record<string, CalcState>; units: Record<string, Record<string, number>>; adv: Record<string, AdvState> }
function read(): Saved {
  try { const v = JSON.parse(sessionStorage.getItem(SS) || 'null'); if (v && typeof v === 'object' && v.states) return { adv: {}, ...v }; } catch { /* none */ }
  return { id: 'filter', states: {}, units: {}, adv: {} };
}
const saved = read();
const save = () => { try { sessionStorage.setItem(SS, JSON.stringify({ id: calcId.peek(), states: saved.states, units: saved.units, adv: saved.adv })); } catch { /* session only */ } };

/** the calculator shown ('all': the overview of every calculator) */
export const calcId = signal<string>(saved.id);
/** bumped on every change of a calculator's state, so the window re-renders */
export const calcVersion = signal(0);

export const byId = (id: string) => CALCS.find(d => d.id === id);
export const visible = (x: { when?: (s: CalcState) => boolean }, s: CalcState) => !x.when || x.when(s);
const lastSolvable = (d: CalcDef, s: CalcState) => [...d.fields].reverse().find(f => f.solvable && visible(f, s))?.key;

export function defaultState(d: CalcDef): CalcState {
  const s: CalcState = { v: Object.fromEntries(d.fields.map(f => [f.key, f.value])), c: Object.fromEntries((d.choices ?? []).map(c => [c.key, c.value])) };
  s.solve = d.solveDefault ?? lastSolvable(d, s);
  return s;
}
/** a state whose solved field is shown (a choice can hide it: RC -> RL hides C) */
function fixSolve(d: CalcDef, s: CalcState): CalcState {
  const f = d.fields.find(x => x.key === s.solve);
  if (f && f.solvable && visible(f, s)) return s;
  const want = d.solveDefault && d.fields.find(x => x.key === d.solveDefault && x.solvable && visible(x, s)) ? d.solveDefault : lastSolvable(d, s);
  return { ...s, solve: want };
}
export function stateOf(d: CalcDef): CalcState {
  const s = saved.states[d.id];
  const base = defaultState(d);
  if (!s) return base;
  // Migrate before applying the current field whitelist and validating the solved field. A def with a migration hook
  // also keeps unknown numeric values, as its normalizer promises, while other calculators keep dropping them.
  const migrated = d.migrateState?.(s) ?? s;
  const values = Object.fromEntries(Object.entries(migrated.v ?? {}).filter(([k, v]) => (k in base.v || !!d.migrateState) && typeof v === 'number' && isFinite(v)));
  const next = fixSolve(d, { v: { ...base.v, ...values }, c: { ...base.c, ...Object.fromEntries(Object.entries(migrated.c ?? {}).filter(([k]) => k in base.c)) }, solve: migrated.solve ?? base.solve });
  saved.states[d.id] = next;
  if (migrated !== s) save();
  return next;
}
export function setState(d: CalcDef, s: CalcState) { const prev = stateOf(d); const migrated = d.migrateState?.(s) ?? s; saved.states[d.id] = fixSolve(d, migrated); linkToAdv(d, prev, saved.states[d.id]); save(); calcVersion.value++; }
export function resetState(d: CalcDef) { delete saved.states[d.id]; delete saved.units[d.id]; delete saved.adv[d.id]; save(); calcVersion.value++; }

/* ---------------------------------------------------------------- Simple / Advanced and full screen (0.8.1) */
const VIEW = 'bs.calc.view', FULL = 'bs.calc.full';
function readLocal<T>(k: string, def: T): T { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? def; } catch { return def; } }
function writeLocal(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* session only */ } }
const views: Record<string, 'simple' | 'advanced'> = readLocal(VIEW, {});
/** the view a calculator shows: Simple unless the user picked Advanced for it (remembered across sessions) */
export function viewOf(d: CalcDef): 'simple' | 'advanced' { return d.advanced && views[d.id] === 'advanced' ? 'advanced' : 'simple'; }
export function setView(d: CalcDef, v: 'simple' | 'advanced') { views[d.id] = v; writeLocal(VIEW, views); calcVersion.value++; }
/** full screen (F11 in the window), remembered across sessions */
export const calcFull = signal<boolean>(!!readLocal(FULL, false));
export function setFull(on: boolean) { calcFull.value = on; writeLocal(FULL, on); }

/** a dotted path into a JSON object */
export function getPath(o: any, path: string): any { return path.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o); }
export function setPath(o: any, path: string, v: any): any {
  const ks = path.split('.'), out = Array.isArray(o) ? [...o] : { ...o };
  let cur: any = out;
  for (let i = 0; i < ks.length - 1; i++) { const n = cur[ks[i]]; cur[ks[i]] = n && typeof n === 'object' ? (Array.isArray(n) ? [...n] : { ...n }) : {}; cur = cur[ks[i]]; }
  cur[ks[ks.length - 1]] = v;
  return out;
}
/** the deep merge a patch makes (dotted keys allowed; arrays are replaced) */
export function applyPatch(a: AdvState, patch: AdvState): AdvState {
  let out = a;
  for (const [k, v] of Object.entries(patch)) {
    if (k.includes('.')) out = setPath(out, k, v);
    else if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out = { ...out, [k]: applyPatch(out[k], v) };
    else out = { ...out, [k]: v };
  }
  return out;
}
/** the Advanced state: the defaults with what was saved over them (a key the defaults no longer have is kept: harmless) */
export function advOf(d: CalcDef): AdvState {
  if (!d.advanced) return {};
  const base = d.advanced.defaults();
  const savedAdvanced = saved.adv[d.id];
  const s = savedAdvanced && d.advanced.migrate ? d.advanced.migrate(savedAdvanced) : savedAdvanced;
  // Persist the alias-free saved object before merging it with newly introduced defaults.
  if (s && s !== savedAdvanced) { saved.adv[d.id] = s; save(); }
  let a = s ? applyPatch(base, s) : base;
  // the shared values come from the Simple state when it was changed last or Advanced was never opened
  if (!s) a = linkFromSimple(d, stateOf(d), a);
  return a;
}
export function setAdv(d: CalcDef, patch: AdvState) {
  const prev = advOf(d);
  const normalizedPatch = d.advanced?.migrate ? d.advanced.migrate(patch) : patch;
  const next = applyPatch(prev, normalizedPatch);
  saved.adv[d.id] = next;
  linkToSimple(d, prev, next);
  save(); calcVersion.value++;
}
export function resetAdv(d: CalcDef) { delete saved.adv[d.id]; save(); calcVersion.value++; }
const num = (x: any) => typeof x === 'number' && isFinite(x);
/** The first time Advanced opens: the values the user changed in Simple come along (an untouched Simple default does
 *  not replace the Advanced default, agent B 2026-11-17). */
function linkFromSimple(d: CalcDef, s: CalcState, a: AdvState): AdvState {
  let out = a;
  const fd = Object.fromEntries(d.fields.map(f => [f.key, f.value])), cd = Object.fromEntries((d.choices ?? []).map(c => [c.key, c.value]));
  for (const l of d.advanced?.links ?? []) { const x = s.v[l.simple]; if (num(x) && x !== fd[l.simple]) { const y = l.toAdv ? l.toAdv(x, s, out) : x; if (num(y)) out = setPath(out, l.adv, y); } }
  for (const l of d.advanced?.choiceLinks ?? []) { const x = s.c[l.simple]; if (typeof x === 'string' && x !== cd[l.simple]) { const y = l.map ? l.map[x] : x; if (y !== undefined) out = setPath(out, l.adv, y); } }
  return out;
}
/** a Simple edit: the linked values that changed go into the saved Advanced state */
function linkToAdv(d: CalcDef, prev: CalcState, s: CalcState) {
  if (!d.advanced || !saved.adv[d.id]) return;
  let a = d.advanced.migrate ? d.advanced.migrate(saved.adv[d.id]) : saved.adv[d.id];
  for (const l of d.advanced.links ?? []) { const x = s.v[l.simple]; if (num(x) && x !== prev.v[l.simple]) { const y = l.toAdv ? l.toAdv(x, s, a) : x; if (num(y)) a = setPath(a, l.adv, y); } }
  for (const l of d.advanced.choiceLinks ?? []) { const x = s.c[l.simple]; if (typeof x === 'string' && x !== prev.c[l.simple]) { const y = l.map ? l.map[x] : x; if (y !== undefined) a = setPath(a, l.adv, y); } }
  saved.adv[d.id] = a;
}
/** an Advanced edit: the linked values that changed go into the Simple state (a solved Simple field is left alone) */
function linkToSimple(d: CalcDef, prev: AdvState, a: AdvState) {
  const links = d.advanced?.links ?? [], cl = d.advanced?.choiceLinks ?? [];
  if (!links.length && !cl.length) return;
  const s = stateOf(d), v = { ...s.v }, c = { ...s.c };
  let changed = false;
  for (const l of links) {
    const x = getPath(a, l.adv);
    if (!num(x) || x === getPath(prev, l.adv) || l.simple === s.solve || !(l.simple in v)) continue;
    const y = l.toSimple ? l.toSimple(x, a, s) : x;
    if (num(y)) { v[l.simple] = y; changed = true; if (saved.units[d.id]) delete saved.units[d.id][l.simple]; }
  }
  for (const l of cl) {
    const x = getPath(a, l.adv);
    if (typeof x !== 'string' || x === getPath(prev, l.adv)) continue;
    const y = l.map ? Object.keys(l.map).find(k => l.map![k] === x) : x;
    if (y !== undefined && (d.choices ?? []).some(ch => ch.key === l.simple && ch.options.some(o => o.value === y))) { c[l.simple] = y; changed = true; }
  }
  if (changed) saved.states[d.id] = fixSolve(d, { ...s, v, c });
}

/** the unit a field is shown in (multiplier): the user's pick, else the best one for the value */
export function unitOf(d: CalcDef, f: Field, v: number): number {
  const u = f.units;
  if (!u?.length) return 1;
  const pick = saved.units[d.id]?.[f.key];
  if (pick && u.some(x => x[1] === pick)) return pick;
  const a = Math.abs(v);
  if (!(a > 0) || !isFinite(a)) return u.find(x => x[1] === 1)?.[1] ?? u[0][1];
  let best = u[0][1];
  for (const [, m] of [...u].sort((x, y) => x[1] - y[1])) if (a >= m * 0.9995) best = m;
  return best;
}
export function setUnit(d: CalcDef, key: string, mult: number) { (saved.units[d.id] ??= {})[key] = mult; save(); calcVersion.value++; }

/* ---------------------------------------------------------------- recent */
export function recentIds(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT) || '[]'); return Array.isArray(v) ? v.map(String).filter(id => byId(id)).slice(0, 3) : []; } catch { return []; }
}
function remember(id: string) { try { localStorage.setItem(RECENT, JSON.stringify([id, ...recentIds().filter(x => x !== id)].slice(0, 3))); } catch { /* session only */ } }

/* ---------------------------------------------------------------- open */
/** Show a calculator in the window (and open it), with the values a selection suggested. */
export function openCalc(id: string, preset?: CalcSuggestion | null) {
  const d = byId(id);
  if (!d && id !== 'all') return;
  if (d) {
    remember(id);
    if (preset) {
      const s = stateOf(d);
      const migratedPreset = d.migrateState?.({ v: preset.v ?? {}, c: preset.c ?? {}, solve: preset.solve } as CalcState);
      const presetValues = migratedPreset?.v ?? preset.v;
      setState(d, { v: { ...s.v, ...(presetValues ?? {}) }, c: { ...s.c, ...(preset.c ?? {}) }, solve: migratedPreset?.solve ?? preset.solve ?? s.solve });
      // values the selection brought in are shown in their own best unit
      for (const k of Object.keys(presetValues ?? {})) if (saved.units[d.id]) delete saved.units[d.id][k];
    }
  }
  calcId.value = id;
  save();
  openDialog('calc');
}
/** where the picker returns to on Esc (opened from the calculator window) */
export const pickerFrom = signal<'calc' | null>(null);
export function openPicker(from: 'calc' | null = null) { pickerFrom.value = from; openDialog('calcpick'); }
