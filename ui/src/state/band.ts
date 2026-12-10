// Live tolerance band: the band each scope trace can take when the parts vary within their tolerance, from corner
// engines that run beside the nominal live engine, each in its own Web Worker (engine/live/band.worker.ts).
//
// Off by default (Scope menu > Tolerance band, View > Tolerance band). The nominal live engine is untouched: the band
// only watches the commands sim.ts sends and the messages the core answers with (setBandTap); the core reports the
// engine time each command took effect at ('at'), and every corner engine applies the same command at that time. The
// corners follow the nominal engine's published time and never run ahead of it.
//
// Corners as `bspice app tolerance --mode worst` and bs_engine::tolerance pick them: every toleranced part (p.tol, or the
// default 1 % for resistors, 10 % for capacitors, 20 % for inductors; tol_parts in the engine) at its low end
// nominal * (1 - tol) or its high end nominal * (1 + tol). Corner k has part i high when bit i of k is set
// (plan_corners). Every corner runs when there are engines for all 2^n of them (up to 8, or every free engine with
// "every corner"), else the 2 extremes (k = 0: every part low, k = 2^n - 1: every part high), and the label says so.
import { signal } from '@preact/signals';
import type { BscDoc } from '@/engine/types';
import { TAPPED, type FromCore, type LiveQuality, type SamplerSpec, type ToCore } from '@/engine/live/protocol';
import type { BandEv, FromBand, ToBand } from '@/engine/live/bandCore';
import { setBandTap, bandLayout, liveQuality, speed, holdNativeForBand } from './sim';
import { bandCorners, cornerDoc, cornerEv, type TolPart } from './bandPlan';
export type { TolPart } from './bandPlan';


/** Most corner engines at once (memory: each holds a whole engine). */
export const BAND_MAX = 16;
/** Commands kept since the last load, to start the band in the middle of a run. */
const HISTORY_MAX = 20000;
/** Points kept per corner and probe. */
const KEEP = 1 << 17;

export type BandState = 'off' | 'starting' | 'on' | 'waiting' | 'unavailable';
export interface BandStatus {
  state: BandState;
  /** what the band shows or why it does not, in plain words */
  text: string;
  /** corners running, of `total` (2^parts) */
  corners: number;
  total: number;
  parts: string[];
  /** the corner engines are behind the nominal engine (simulated seconds) */
  behind: number;
}

const OFF: BandStatus = { state: 'off', text: 'Tolerance band off', corners: 0, total: 0, parts: [], behind: 0 };
export const bandOn = signal(false);
/** every free engine may run a corner (else at most BAND_DEFAULT) */
export const bandEvery = signal(false);
export const bandStatus = signal<BandStatus>(OFF);
/** bumped when new band data arrived (the scope redraws while paused) */
export const bandTick = signal(0);

const tolKeyOf = (parts: TolPart[]) => parts.map(p => `${p.id}|${p.key}`).join(',');

/* ------------------------------------------------------------ what the nominal engine did since its last load */
interface Hist { time: number; ev: BandEv }
interface Epoch { doc: BscDoc; sampler: SamplerSpec; speed: number; ok: boolean; why: string; hist: Hist[] }
let epoch: Epoch | null = null;
/** tapped commands sent and not yet reported by the core (FIFO, the core runs them in order) */
const sentQ: ToCore[] = [];
let speedNow = speed.peek();
let qualityNow: LiveQuality = liveQuality.peek();
let sampleDtNow = 1e-5;
let lastAt: { kind: string; msg: ToCore } | null = null;
let nominalT = 0;
let engineOk = true;
let engineWhy = '';

function spoil(why: string) { if (epoch && epoch.ok) { epoch.ok = false; epoch.why = why; } if (run) stopRun(); refresh(); }

function addHist(time: number, ev: BandEv) {
  if (!epoch || !epoch.ok) return;
  if (epoch.hist.length >= HISTORY_MAX) { spoil('Too many changes since the run started to repeat them.'); return; }
  epoch.hist.push({ time, ev });
  run?.forward(time, ev);
}

function newEpoch(doc: BscDoc, sampler: SamplerSpec) {
  epoch = { doc, sampler, speed: speedNow, ok: qualityNow === 'exact', why: qualityNow === 'exact' ? '' : 'The band needs Live quality Exact.', hist: [] };
  if (hasBreakpoints(doc)) { epoch.ok = false; epoch.why = 'The band does not run with MCU breakpoints set.'; }
  if (run) stopRun();
  clearData();
  if (bandOn.peek()) void startRun();
  else refresh();
}

const hasBreakpoints = (d: BscDoc) => d.parts.some(p => p.type === 'mcu' && Array.isArray((p as { breakpoints?: unknown[] }).breakpoints) && (p as { breakpoints?: unknown[] }).breakpoints!.length > 0);

function onSent(m: ToCore) {
  if (TAPPED.has(m.t)) sentQ.push(m);
  if (m.t === 'sampleDt') { sampleDtNow = m.dt > 0 ? m.dt : 1e-5; run?.all({ t: 'sampleDt', dt: sampleDtNow }); }
  if (m.t === 'sampler') { if (epoch) epoch.sampler = m.sampler; run?.sampler(m.sampler); }
}

function onCore(m: FromCore) {
  if (m.t === 'frame') { nominalT = m.time; run?.to(m.time); return; }
  if (m.t === 'at') {
    const s = sentQ.shift();
    if (!s || s.t !== m.kind) { sentQ.length = 0; spoil('The band lost track of the live engine.'); return; }
    lastAt = { kind: s.t, msg: s };
    switch (s.t) {
      case 'load': newEpoch(s.doc, s.sampler); return;
      case 'edit': if (epoch) epoch.sampler = s.sampler; addHist(m.time, { k: 'edit', doc: s.doc, sampler: s.sampler }); return;
      case 'params': addHist(m.time, { k: 'params', ops: s.ops, ...(s.ramp ? { ramp: s.ramp } : {}) }); return;
      case 'press': addHist(m.time, { k: 'press', part: s.part, key: s.key, value: s.value }); return;
      case 'text': addHist(m.time, { k: 'text', part: s.part, text: s.text }); return;
      case 'speed':
        speedNow = s.speed;
        if (s.quality) qualityNow = s.quality;
        if (qualityNow !== 'exact') spoil('The band needs Live quality Exact.');
        else addHist(m.time, { k: 'speed', speed: s.speed });
        return;
      case 'resume': spoil('Another tab was shown. The band starts again at the next reset.'); return;
      case 'debug': spoil('The MCU debugger changed the run. The band starts again at the next reset.'); return;
    }
    return;
  }
  if (m.t === 'loaded' || m.t === 'edited') {
    const wasOk = engineOk;
    engineOk = m.info.engine === 'wasm' && !m.info.native;
    engineWhy = m.info.engine !== 'wasm' ? 'The band runs only on the WASM live engine (this circuit runs on the JS engine).' : m.info.native ? 'The band runs only on the WASM live engine, not the native one.' : '';
    if (!engineOk) spoil(engineWhy);
    // an edit the WASM engine could not take as an edit, or a tab whose engine was no longer kept: a fresh start
    else if (m.t === 'loaded' && lastAt && (lastAt.kind === 'edit' || (lastAt.kind === 'resume' && !m.resumed))) {
      const s = lastAt.msg as Extract<ToCore, { t: 'edit' | 'resume' }>;
      newEpoch(s.doc, s.sampler);
    }
    lastAt = null;
    // the band was switched on while the board ran natively: its reload on WASM is what makes the band possible, and its
    // load was told to the band (newEpoch) before this message said the engine is WASM now
    if (engineOk && !wasOk && bandOn.peek() && epoch && !run) void startRun();
    refresh();
  }
}

setBandTap({ sent: onSent, core: onCore });

/* ------------------------------------------------------------ data */
interface CornerData { x: Float64Array; v: Float64Array[]; n: number; t: number; err: string | null }
let data: { probes: unknown; corners: CornerData[] } = { probes: null, corners: [] };
function clearData() { data = { probes: null, corners: [] }; bandTick.value++; }

function ingest(slot: number, m: Extract<FromBand, { t: 'rows' }>) {
  const lay = bandLayout();
  const c = data.corners[slot];
  if (!c) return;
  c.t = m.time; c.err = m.error;
  if (m.sv !== lay.sv || !m.n) return;
  if (data.probes !== lay.probes) {
    // other probes: every corner starts its record again
    data.probes = lay.probes;
    for (const d of data.corners) { d.n = 0; d.v = lay.cols.map(() => new Float64Array(d.x.length)); }
  }
  const nc = lay.cols.length, st = m.stride;
  if (c.v.length !== nc) { c.n = 0; c.v = lay.cols.map(() => new Float64Array(c.x.length)); }
  if (c.n + m.n > c.x.length) {
    const want = Math.min(KEEP, Math.max(1024, 2 * (c.n + m.n)));
    if (c.n + m.n > want) {
      // keep the newest half
      const drop = c.n + m.n - (want >> 1);
      const keep = Math.max(0, c.n - drop);
      c.x.copyWithin(0, c.n - keep, c.n); for (const v of c.v) v.copyWithin(0, c.n - keep, c.n);
      c.n = keep;
    }
    if (c.x.length < want) {
      const x = new Float64Array(want); x.set(c.x.subarray(0, c.n)); c.x = x;
      c.v = c.v.map(v => { const g = new Float64Array(want); g.set(v.subarray(0, c.n)); return g; });
    }
  }
  const start = Math.max(0, m.n - (c.x.length - c.n));
  for (let r = start; r < m.n; r++) {
    const off = r * st, t = m.rows[off];
    // rows come in time order; a repeated time (the row at a reload) replaces nothing
    if (c.n && t < c.x[c.n - 1]) continue;
    c.x[c.n] = t;
    for (let j = 0; j < nc; j++) {
      const col = lay.cols[j];
      c.v[j][c.n] = col.kind === 'v' || col.kind === 'i' || col.kind === 'q' ? (col.a >= 0 ? m.rows[off + col.a] : NaN) : col.kind === 'vd' ? (col.a >= 0 && col.b >= 0 ? m.rows[off + col.a] - m.rows[off + col.b] : NaN) : NaN;
    }
    c.n++;
  }
  scheduleTick();
}
let tickPending = false;
function scheduleTick() {
  if (tickPending) return;
  tickPending = true;
  const f = () => { tickPending = false; bandTick.value++; refresh(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(f); else setTimeout(f, 16);
}

/** The band of one scope trace over [t0, t1] (run time): each corner's points there. Null when there is none. */
export function bandOf(label: string, t0 = -Infinity, t1 = Infinity): { x: Float64Array; v: Float64Array }[] | null {
  const lay = bandLayout();
  if (!bandOn.peek() || data.probes !== lay.probes || !data.corners.length) return null;
  const j = lay.probes.findIndex(p => p.label === label);
  if (j < 0) return null;
  const out: { x: Float64Array; v: Float64Array }[] = [];
  for (const c of data.corners) {
    if (!c.v[j] || c.n < 2) continue;
    let a = 0, b = c.n;
    if (t0 > -Infinity) { let lo = 0, hi = c.n; while (lo < hi) { const md = (lo + hi) >> 1; if (c.x[md] < t0) lo = md + 1; else hi = md; } a = Math.max(0, lo - 1); }
    if (t1 < Infinity) { let lo = a, hi = c.n; while (lo < hi) { const md = (lo + hi) >> 1; if (c.x[md] <= t1) lo = md + 1; else hi = md; } b = Math.min(c.n, lo + 1); }
    if (b - a >= 2) out.push({ x: c.x.subarray(a, b), v: c.v[j].subarray(a, b) });
  }
  return out.length ? out : null;
}

/* ------------------------------------------------------------ the corner engines */
/** Free engines on this computer: the processor threads less the UI and the nominal live engine. */
export function freeEngines(): { n: number; why: string } {
  const nav = typeof navigator !== 'undefined' ? navigator as Navigator & { deviceMemory?: number } : null;
  if (typeof Worker === 'undefined') return { n: 0, why: 'This window cannot start Web Workers, so the band cannot run.' };
  const hc = nav?.hardwareConcurrency || 2;
  const mem = nav?.deviceMemory;
  if (typeof mem === 'number' && mem < 2) return { n: 0, why: `The band needs more memory than the ${mem} GB this computer reports.` };
  const n = Math.min(BAND_MAX, hc - 2);
  if (n < 2) return { n: 0, why: `The band needs 2 processor threads beside the live view. This computer has ${hc}.` };
  return { n, why: '' };
}

class Run {
  workers: Worker[] = [];
  ks: number[] = [];
  parts: TolPart[] = [];
  gen = Math.floor(Math.random() * 1e9);
  live = false;
  dead = false;
  private req = 0;
  constructor(public onRows: (slot: number, m: Extract<FromBand, { t: 'rows' }>) => void) {}

  private spawn(i: number): Promise<Worker> {
    return new Promise((res, rej) => {
      let w: Worker;
      try { w = new Worker(new URL('../engine/live/band.worker.ts', import.meta.url), { type: 'module', name: `betterspice-band-${i + 1}` }); } catch (e) { rej(e); return; }
      const t = setTimeout(() => rej(new Error('a corner engine did not start in 15 s')), 15000);
      w.onmessage = (e: MessageEvent) => {
        if (e.data?.t !== 'ready') return;
        clearTimeout(t);
        if (!e.data.ok) { w.terminate(); rej(new Error(e.data.error || 'the WASM engine did not load')); return; }
        w.onmessage = (ev: MessageEvent<FromBand>) => { if (!this.dead && ev.data.t === 'rows' && ev.data.gen === this.gen) this.onRows(i, ev.data); };
        res(w);
      };
      w.onerror = (e: ErrorEvent) => { clearTimeout(t); rej(new Error(e.message || 'a corner engine failed')); };
      w.postMessage({ t: 'init' });
      this.workers[i] = w;
    });
  }

  plan(doc: BscDoc): Promise<TolPart[]> {
    const w = this.workers[0], req = ++this.req;
    return new Promise((res, rej) => {
      const h = (e: MessageEvent) => {
        if (e.data?.t !== 'plan' || e.data.req !== req) return;
        w.removeEventListener('message', h);
        e.data.parts ? res(e.data.parts as TolPart[]) : rej(new Error(e.data.error || 'no plan'));
      };
      w.addEventListener('message', h);
      w.postMessage({ t: 'plan', req, doc: JSON.stringify(doc) });
    });
  }

  async start(ep: Epoch, engines: number): Promise<string | null> {
    await this.spawn(0);
    if (this.dead) return null;
    this.parts = await this.plan(ep.doc);
    if (this.dead) return null;
    if (!this.parts.length) return 'No part in this circuit has a tolerance (resistors, capacitors and inductors have one by default).';
    this.ks = bandCorners(this.parts.length, bandEvery.peek(), engines);
    if (!this.ks.length) return 'Not enough free engines for the band.';
    for (let i = 1; i < this.ks.length; i++) await this.spawn(i);
    if (this.dead) return null;
    data = { probes: null, corners: this.ks.map(() => ({ x: new Float64Array(1024), v: [], n: 0, t: 0, err: null })) };
    // each corner: the run's first circuit, then every command since, at its time, then up to where the nominal engine is
    const key = tolKeyOf(this.parts);
    this.ks.forEach((k, i) => {
      const w = this.workers[i];
      w.postMessage({ t: 'load', gen: this.gen, doc: cornerDoc(ep.doc, this.parts, k), sampler: ep.sampler, sampleDt: sampleDtNow, speed: ep.speed } satisfies ToBand);
    });
    this.live = true;
    this.key = key;
    for (const h of ep.hist) { this.forward(h.time, h.ev); if (this.dead || !this.live) return null; }
    this.to(nominalT);
    return null;
  }
  key = '';

  /** One nominal command, at its time, to every corner. */
  forward(time: number, ev: BandEv) {
    if (!this.live) return;
    if (ev.k === 'edit') {
      // the same parts with a tolerance (by id and value key) after the edit: the corners keep their ends
      // (another set would need corners that did not run until now)
      const now = editParts(ev.doc, this.parts);
      if (!now) { spoil('The parts with a tolerance changed. Reset the live view to start the band again.'); return; }
      this.parts = now;
    }
    this.ks.forEach((k, i) => {
      if (this.dead) return;
      const e = cornerEv(ev, this.parts, k, d => cornerDoc(d, this.parts, k));
      if (!e) { spoil('A tolerance or a part value given as text changed. Reset the live view to start the band again.'); return; }
      this.workers[i].postMessage({ t: 'ev', gen: this.gen, time, ev: e } satisfies ToBand);
    });
    // a new nominal value of a toleranced part
    if (ev.k === 'params') for (const op of ev.ops) { const p = this.parts.find(q => q.id === op.id && q.key === op.key); if (p && typeof op.value === 'number') p.nominal = op.value; }
  }
  to(time: number) { if (this.live) for (const w of this.workers) w.postMessage({ t: 'to', gen: this.gen, time } satisfies ToBand); }
  sampler(s: SamplerSpec) { if (this.live) for (const w of this.workers) w.postMessage({ t: 'sampler', gen: this.gen, sampler: s } satisfies ToBand); }
  all(m: ToBand) { for (const w of this.workers) w?.postMessage(m); }
  stop() { this.dead = true; this.live = false; for (const w of this.workers) { try { w?.postMessage({ t: 'stop' }); w?.terminate(); } catch { /* gone */ } } this.workers = []; }
}

/** The toleranced parts of an edited document, when they are the same parts and keys as before (new nominal values
 *  from the document, as tol_parts reads them: a plain number; text values are not repeated). */
function editParts(doc: BscDoc, parts: TolPart[]): TolPart[] | null {
  const out: TolPart[] = [];
  for (const p of parts) {
    const q = doc.parts.find(x => x.id === p.id);
    const v = (q?.p as Record<string, unknown> | undefined)?.[p.key];
    if (!q || typeof v !== 'number' || v === 0 || !isFinite(v)) return null;
    const tol = (q.p as Record<string, unknown>).tol;
    // the tolerance itself must not change (a new one is a new plan)
    if (tol !== undefined && !(typeof tol === 'number' && tol / 100 === p.tol)) return null;
    out.push({ ...p, nominal: v });
  }
  // a part that newly has a tolerance
  for (const q of doc.parts) {
    if (parts.some(p => p.id === q.id)) continue;
    const key = q.type === 'res' ? 'r' : q.type === 'cap' ? 'c' : q.type === 'ind' ? 'l' : q.type === 'vdc' || q.type === 'battery' ? 'v' : q.type === 'idc' ? 'i' : null;
    if (!key) continue;
    const pp = (q.p ?? {}) as Record<string, unknown>;
    const v = pp[key];
    const has = v !== undefined && v !== null && !(typeof v === 'string' && !v.trim());
    if (!has) continue;
    const dflt = q.type === 'res' || q.type === 'cap' || q.type === 'ind';
    const tol = pp.tol;
    if ((tol === undefined && dflt) || (typeof tol === 'number' && tol > 0) || typeof tol === 'string') return null;
  }
  return out;
}

let run: Run | null = null;
function stopRun() { run?.stop(); run = null; clearData(); }

async function startRun() {
  const ep = epoch;
  if (!ep || run) return;
  if (!engineOk) { refresh(); return; }
  if (!ep.ok) { refresh(); return; }
  const free = freeEngines();
  if (!free.n) { bandStatus.value = { ...OFF, state: 'unavailable', text: free.why }; return; }
  const r = new Run(ingest);
  run = r;
  bandStatus.value = { ...OFF, state: 'starting', text: 'Tolerance band: starting the corner engines' };
  try {
    const why = await r.start(ep, free.n);
    if (r.dead) return;
    if (why) { stopRun(); bandStatus.value = { ...OFF, state: 'unavailable', text: why }; return; }
  } catch (e) {
    if (r.dead) return;
    stopRun();
    bandStatus.value = { ...OFF, state: 'unavailable', text: `The corner engines could not start: ${e instanceof Error ? e.message : String(e)}` };
    return;
  }
  refresh();
}

/** The label the scope shows (legend and status). */
function refresh() {
  if (!bandOn.peek()) { if (bandStatus.peek().state !== 'off') bandStatus.value = OFF; return; }
  if (!engineOk) { bandStatus.value = { ...OFF, state: 'unavailable', text: engineWhy }; return; }
  if (epoch && !epoch.ok) { bandStatus.value = { ...OFF, state: 'waiting', text: epoch.why }; return; }
  if (!run) { if (bandStatus.peek().state === 'unavailable') return; bandStatus.value = { ...OFF, state: 'waiting', text: 'The band starts with the next run.' }; return; }
  if (!run.live) return;
  const n = run.parts.length, total = 2 ** n;
  const err = data.corners.find(c => c.err)?.err;
  const tMin = data.corners.reduce((a, c) => Math.min(a, c.t), Infinity);
  const behind = isFinite(tMin) ? Math.max(0, nominalT - tMin) : 0;
  const which = run.ks.length === total ? `all ${total} corners` : `2 of ${total} corners (every part low, every part high)`;
  const text = err ? `A corner engine stopped: ${err}` : `Tolerance band: ${which} of ${n} part${n === 1 ? '' : 's'} (${run.parts.map(p => `${p.id} ${+(p.tol * 100).toPrecision(3)} %`).join(', ')})`;
  const next: BandStatus = { state: 'on', text, corners: run.ks.length, total, parts: run.parts.map(p => p.id), behind };
  const cur = bandStatus.peek();
  if (cur.text !== next.text || cur.state !== next.state || Math.abs(cur.behind - next.behind) > 1e-12) bandStatus.value = next;
}

export function setBand(on: boolean) {
  if (bandOn.peek() === on) return;
  bandOn.value = on;
  holdNativeForBand(on);
  if (!on) { stopRun(); bandStatus.value = OFF; return; }
  void startRun();
  refresh();
}
export function toggleBand() { setBand(!bandOn.peek()); }
export function setBandEvery(every: boolean) {
  if (bandEvery.peek() === every) return;
  bandEvery.value = every;
  if (bandOn.peek()) { stopRun(); void startRun(); refresh(); }
}

/** Tests and QA (window.__bsBand): the band's state and its corner data. */
export function bandDebug() {
  return { status: bandStatus.peek(), epochOk: epoch?.ok ?? null, hist: epoch?.hist.length ?? 0, ks: run?.ks ?? [], parts: run?.parts ?? [], nominalT,
    corners: data.corners.map(c => ({ n: c.n, t: c.t, err: c.err, x: Array.from(c.x.subarray(0, c.n)), v: c.v.map(v => Array.from(v.subarray(0, c.n))) })) };
}
if (typeof window !== 'undefined') (window as unknown as { __bsBand?: unknown }).__bsBand = { debug: bandDebug, set: setBand, every: setBandEvery, of: (l: string) => { const c = bandOf(l); return c ? c.map(x => x.x.length) : null; }, layout: () => { const l = bandLayout(); return { sv: l.sv, labels: l.probes.map(p => p.label), same: l.probes === data.probes, n: data.corners.length }; } };
