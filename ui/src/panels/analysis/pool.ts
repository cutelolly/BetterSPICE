// Worker pool for offline analyses: a parameter step runs its transients side by side, one per core (the live
// engine worker and the UI thread keep theirs). Single transients / FFT runs, AC / DC sweeps and the operating point
// also leave the UI thread. Falls back to
// running on the UI thread (yielding every 30 ms) when workers are unavailable or fail to start.
import { runTran, TranError, type TranJob, type TranOut } from './tranCore';
import { needWasm } from '@/engine/wasm';
import type { CallJob } from './analysis.worker';
import { poolThreads } from '@/state/threads';
import { tr, trf } from '@/i18n/tr';

const IDLE_MS = 30_000;
let workers: Worker[] = [];
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let broken = typeof Worker === 'undefined';
let seq = 0;
/** Calls in flight per worker, and how many workers concurrent `runCall`s may use (a tolerance analysis sets it). */
const load = new WeakMap<Worker, number>();
let callLanes = 1;
export function setCallLanes(n: number) { callLanes = Math.max(1, Math.min(6, Math.floor(n))); }

/** Workers the pool may use: the Threads setting (Simulate > Threads); Auto = all cores but two (UI thread + live
 *  engine), at least one, at most 16. */
export function poolSize(): number {
  return poolThreads();
}

function spawn(): Worker | null {
  try { return new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: 'betterspice-analysis' }); }
  catch (e) { console.error('analysis worker could not start. Running analyses on the UI thread:', e); broken = true; return null; }
}

/** Rejecters of the jobs in flight (cancelPool rejects them). */
const active = new Set<(e: Error) => void>();
/** Set by cancelPool while UI-thread fallback runs are going: their next progress tick throws. */
let cancelInline = false;

/** Stop every analysis in flight: workers are terminated (a WASM transient cannot be interrupted any other way) and
 *  their runs reject with "Simulation cancelled.". False when nothing was running. */
export function cancelPool(): boolean {
  if (!active.size && !inlineRuns) return false;
  const err = new TranError('Simulation cancelled.');
  for (const rej of [...active]) rej(err);
  active.clear();
  workers.forEach(w => w.terminate()); workers = [];
  if (inlineRuns) cancelInline = true;
  return true;
}
let inlineRuns = 0;

function runOn<T = TranOut>(w: Worker, job: TranJob | CallJob, progress: (p: number) => void): Promise<T> {
  const id = ++seq;
  return new Promise((res, rej0) => {
    const rej = (e: unknown) => { active.delete(rej); rej0(e); };
    active.add(rej);
    const onMsg = (e: MessageEvent<any>) => {
      const m = e.data;
      if (m.id !== id) return;
      if (typeof m.progress === 'number') { progress(m.progress); return; }
      w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr);
      active.delete(rej);
      // the engine's Diag list travels with the error (toDiags reads `diags`)
      if (m.error !== undefined) rej0(Object.assign(new TranError(m.error), m.diags ? { diags: m.diags } : {})); else res(m.result);
    };
    const onErr = (e: ErrorEvent) => { w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); rej(Object.assign(new Error(e.message || 'analysis worker failed'), { workerFailed: true })); };
    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
    w.postMessage({ id, job });
  });
}

/** Calls and transient batches in flight: the idle timer never terminates a worker while one of them still runs
 *  (an operating point started with its net map would otherwise be killed 30 s after the net map returned). */
let inflight = 0;
function idleLater() {
  if (idleTimer) clearTimeout(idleTimer);
  if (inflight > 0) { idleTimer = null; return; }
  idleTimer = setTimeout(() => { workers.forEach(w => w.terminate()); workers = []; idleTimer = null; }, IDLE_MS);
}

/** One WASM engine analysis call (`ac`, `dcSweep`, `op`, `netMap` with their arguments) in a pool worker: a sweep
 *  that takes minutes (an engine converging slowly at every point) leaves the UI responsive and Cancel stops it.
 *  Runs on the UI thread when workers are unavailable. Rejects with the engine's error (its `diags` attached). */
const CALL_LABELS: Record<string, string> = { ac: 'The AC analysis', dcSweep: 'The DC sweep', noise: 'The noise analysis', pz: 'The pole-zero analysis', loopgain: 'The loop-gain analysis' };
/**
 * 返回引擎调用在错误和加载提示中的本地化名称。
 *
 * @param call 引擎任务标识，如 ac、dcSweep、noise；未知标识保留原文以便诊断。
 * @returns 已知分析的当前语言名称；未知任务返回“The <call> call”的本地化模板。
 * @example
 * callLabel('ac'); // 中文界面“交流分析”
 */
const callLabel = (call: string) => (CALL_LABELS[call] ? tr(CALL_LABELS[call]) : trf('The {call} call', { call }));

export async function runCall<T = any>(call: CallJob['call'], args: unknown[], progress?: { at: number; fn: (p: number) => void }): Promise<T> {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  // `progress`: the call takes a progress function at argument `at` (the DC sweep): its share done goes to `fn`
  const inline = async () => {
    const m = await needWasm(callLabel(call));
    const a = [...args];
    if (progress) { while (a.length < progress.at) a.push(undefined); a[progress.at] = progress.fn; }
    const r = m[call](...a);
    return (typeof r === 'string' ? JSON.parse(r) : r) as T;
  };
  if (broken) return inline();
  if (!workers.length) { const w = spawn(); if (!w) return inline(); workers.push(w); }
  // calls in flight at the same time (a tolerance analysis of AC sweeps) spread over up to `callLanes` workers, the least loaded first
  let w = workers[0];
  const cap = Math.max(1, Math.min(poolSize(), callLanes));
  for (const x of workers.slice(0, cap)) if ((load.get(x) ?? 0) < (load.get(w) ?? 0)) w = x;
  if ((load.get(w) ?? 0) > 0 && workers.length < cap) { const nw = spawn(); if (nw) { workers.push(nw); w = nw; } }
  inflight++; load.set(w, (load.get(w) ?? 0) + 1);
  try { return await runOn<T>(w, { call, args, ...(progress ? { progressAt: progress.at } : {}) }, progress?.fn ?? (() => {})); }
  catch (e) {
    if ((e as any)?.workerFailed) { broken = true; workers.forEach(x => x.terminate()); workers = []; return inline(); }
    // a worker that could not load the engine answers with the raw load error ("fetch failed"): say what it means
    if (!(e as any)?.diags && !/cancelled/i.test((e as Error)?.message ?? '')) { const bad = await needWasm(callLabel(call)).then(() => null, x => x as Error); if (bad) throw bad; }
    throw e;
  } finally { inflight--; load.set(w, (load.get(w) ?? 1) - 1); idleLater(); }
}

/** Options of `runTrans` for long batches (tolerance analysis): `cap` limits the workers used (memory), `reduce` turns each
 *  finished run into what the caller keeps (the full waveform is then dropped at once, not held for the whole batch) and
 *  `onError` keeps a run that failed in the engine as a result (an error that is not a cancel) instead of ending the batch. */
export interface TransOpts { cap?: number; reduce?: (o: TranOut, k: number) => unknown; onError?: (e: Error, k: number) => unknown }

/** Run transients in parallel; results in job order. progress(0..1) is the mean over all jobs. */
export async function runTrans(jobs: TranJob[], progress: (p: number) => void = () => {}, opts: TransOpts = {}): Promise<TranOut[]> {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  const prog = jobs.map(() => 0);
  // once a job failed the batch has rejected and the caller cleared its progress: the jobs still running in other
  // workers must not report again ("Running · 67 %" beside the error until the next run)
  let failed = false;
  const report = () => { if (!failed) progress(prog.reduce((a, b) => a + b, 0) / Math.max(1, jobs.length)); };
  const inline = async (k: number) => {
    const yieldUi = () => new Promise(r => setTimeout(r, 0));
    inlineRuns++;
    try { return await runTran(jobs[k], p => { if (cancelInline) throw new TranError('Simulation cancelled.'); prog[k] = p; report(); return yieldUi(); }); }
    catch (e) { if (opts.onError && !/cancelled/i.test((e as Error)?.message ?? '')) return opts.onError(e as Error, k) as TranOut; throw e; }
    finally { if (--inlineRuns === 0) cancelInline = false; }
  };
  // (a run `onError` already turned into a result is not reduced again)
  const keep = (o: TranOut, k: number): TranOut => (opts.reduce && !(opts.onError && (o as unknown as { error?: unknown })?.error !== undefined && !(o as TranOut).t) ? opts.reduce(o, k) as TranOut : o);
  if (broken) { const out: TranOut[] = []; for (let k = 0; k < jobs.length; k++) out.push(keep(await inline(k), k)); return out; }
  const n = Math.min(jobs.length, poolSize(), opts.cap ?? Infinity);
  while (workers.length < n) { const w = spawn(); if (!w) break; workers.push(w); }
  if (!workers.length) return runTrans(jobs, progress, opts);
  const out: TranOut[] = new Array(jobs.length);
  let next = 0, stopped = false;
  const lane = async (w: Worker) => {
    while (next < jobs.length && !stopped) {
      const k = next++;
      try { out[k] = keep(await runOn(w, jobs[k], p => { prog[k] = p; report(); }), k); }
      catch (e) {
        if ((e as any)?.workerFailed) { broken = true; out[k] = keep(await inline(k), k); }
        else if (opts.onError && !/cancelled/i.test((e as Error)?.message ?? '')) out[k] = opts.onError(e as Error, k) as TranOut;
        else { stopped = true; failed = true; throw e; }
      }
      prog[k] = 1; report();
    }
  };
  inflight++;
  try { await Promise.all(workers.slice(0, n).map(lane)); }
  finally {
    inflight--;
    if (broken) { workers.forEach(w => w.terminate()); workers = []; }
    idleLater();
  }
  return out;
}
