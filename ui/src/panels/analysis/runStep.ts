// Every Simulate run as numbered steps (the Analysis view's progress line and empty plot).
import { barFrac } from './timeLeft';
import { tr, trf } from '@/i18n/tr';
/** Every Simulate run as numbered steps, each with its own progress, so no stage is an unexplained spinner. ngspice:
 *  reading the circuit, finding the vendor models (a count), loading the netlist, the operating point, simulating (%),
 *  wrapping up (packing, receiving MB of total, reading, drawing). PSpice and the built-in engine have 4 steps. */
const STEPS_NG = ['Reading the circuit', 'Finding the vendor models', 'Loading the netlist into ngspice', 'Finding the operating point', 'Simulating', 'Wrapping up'];
const STEPS_PS = ['Finding the vendor models', 'Starting PSpice', 'Simulating', 'Wrapping up'];
const STEPS_BE = ['Preparing the circuit', 'Finding the operating point', 'Simulating', 'Wrapping up'];
export interface RunStep { step: number; steps: number; label: string; detail?: string; frac: number | null; simulating: boolean }
type RunState = { status?: string; ngspice?: boolean; pspice?: boolean; prep?: { step: number; label: string; done: number; total: number } | null; wrap?: string | null; engineDone?: boolean; poolDone?: boolean; reached?: number; noCount?: string };
type Phase = { label: string; done?: number; total?: number } | null;
/** `s.reached`: the furthest step this run has shown (reachedStep, kept by the window's poll). A preparation step before
 *  it is not shown again: an accurate-mode run loads the netlist into ngspice again when the vendor text and then the
 *  converted text find no operating point (the third time from 0 V), and ngspice's "--ready--" at the end of the
 *  transient has no percentage, so the replies alone would step back to loading the netlist. */
export function runStep(s: RunState | null | undefined, pct: number | null, phase: Phase): RunStep {
  const st = stepOf(s, pct, phase);
  const names = s?.pspice ? STEPS_PS : s?.ngspice ? STEPS_NG : STEPS_BE;
  const sim = names.indexOf('Simulating') + 1;
  const r = s?.reached ?? 0;
  if (st.step >= r || st.step >= sim) return st;
  const k = Math.min(r, sim);
  return { step: k, steps: names.length, label: tr(names[k - 1]), frac: k === sim && pct != null && pct > 0 ? barFrac(pct / 100) : null, simulating: k === sim };
}
/** The furthest step shown so far, with this reply (the window's poll keeps it in RunStatus.reached). */
export function reachedStep(s: RunState | null | undefined, pct: number | null, phase: Phase): number {
  return Math.max(s?.reached ?? 0, runStep(s, pct, phase).step);
}
function stepOf(s: RunState | null | undefined, pct: number | null, phase: Phase): RunStep {
  const names = s?.pspice ? STEPS_PS : s?.ngspice ? STEPS_NG : STEPS_BE;
  const n = names.length;
  const at = (k: number, frac: number | null, detail?: string): RunStep => ({ step: k, steps: n, label: tr(names[k - 1]), detail, frac: frac == null ? null : barFrac(frac), simulating: names[k - 1] === 'Simulating' });
  if (phase) return at(n, phase.total ? Math.min(1, (phase.done ?? 0) / phase.total) : null,
    phase.total
      ? trf('{label}, {done} of {total} MB', { label: tr(phase.label), done: Math.round((phase.done ?? 0) / 1e6).toLocaleString('en-US'), total: Math.round(phase.total / 1e6).toLocaleString('en-US') })
      : tr(phase.label));
  if (s?.wrap) return at(n, null, tr(s.wrap));
  if (s?.engineDone || s?.poolDone || (pct != null && pct >= 99.95)) return at(n, null, tr('reading the results'));
  if (s?.ngspice && !s.pspice) {
    if (s.prep && s.prep.step >= 1 && s.prep.step <= 4) return at(s.prep.step, s.prep.total ? s.prep.done / s.prep.total : null, s.prep.total ? trf('{done} of {total}', { done: s.prep.done, total: s.prep.total }) : undefined);
    if (pct != null && pct > 0) return at(5, pct / 100);
    if ((s.status ?? '').trim().toLowerCase().startsWith('op')) return at(4, null);
    return at(pct != null ? 4 : 1, null);
  }
  if (s?.pspice) return pct != null && pct > 0 ? at(3, pct / 100) : at(2, null);
  if (pct != null && pct > 0) return at(3, pct / 100);
  // an analysis the built-in engine runs without a count (AC sweep, noise, ...): one step, named, with a busy bar (it
  // said "Preparing the circuit · loading the engine and building the circuit" while the sweep ran, HX2-3)
  if (s?.noCount && pct == null) return { step: 1, steps: 1, label: tr(s.noCount), frac: null, simulating: false };
  // the built-in engine and the browser: loading the engine and building the circuit before the first step is made
  return pct === 0 ? at(2, null) : at(1, null, tr('loading the engine and building the circuit'));
}

/** A simulate_progress reply into the run's state (the window's poll, state.ts). `eng`: the reply's engine ("ngspice",
 *  "pspice" or "bs-engine"). Busy: the engine's own step, percentage and status. Not busy while the run has not come back:
 *  the window is wrapping up (receiving, reading, drawing). Only a reply that is not busy marks the engine done: in
 *  0.8.0 beta F19 that branch was chained to the ngspice size branch, so every busy reply without a size (the first
 *  seconds of an ngspice transient, every built-in run) marked it done, and the line said "Step 6 of 6: Wrapping up ·
 *  reading the results" while the flyback example was at 18 %. */
export function applyProgress<S extends RunState & { percent: number | null; status: string }>(s: S, p: { busy: boolean; percent: number | null; status: string; prep?: RunState['prep'] | null; wrap?: string | null }, eng?: string): S {
  if (p.busy) return { ...s, ngspice: p.wrap ? s.ngspice : eng !== 'bs-engine', pspice: p.wrap ? s.pspice : eng === 'pspice', percent: p.percent, status: p.status, prep: p.prep ?? null, wrap: p.wrap ?? null, engineDone: s.engineDone || !!p.wrap };
  if (s.percent != null || s.prep || s.wrap) return { ...s, prep: null, wrap: null, percent: 100, engineDone: true };
  return s;
}
