// BandCore: one corner engine of the live tolerance band (state/band.ts), run by band.worker.ts in its own Web Worker.
// It runs the corner's copy of the circuit (every toleranced part at its low or high end) on the same WASM live engine
// as the nominal view, and repeats exactly what the nominal engine did, at the same simulated instants:
//  - a load / edit / parameter / button / console / timebase command is applied when this engine reaches the engine
//    time the nominal core reported for it (protocol.ts 'at'), never earlier;
//  - otherwise it only advances up to the nominal engine's last published time ('to'), never past it.
// The engine's steps do not depend on how an advance is cut into calls (live.rs Live::advance steps whole steps up to
// the first step end at or after the target), so a corner run here equals an offline run of the same corner circuit
// with the same commands at the same times, bit for bit (ui/tests/tol-band.test.mjs).
import type { BscDoc, Diag, LiveEngine } from '../types';
import { pkey } from '../types';
import type { SamplerSpec } from './protocol';

/** The same timebase rule as core.ts (Live quality Exact): max step = min(circuit dt, timebase / 200). */
const STEPS_PER_TIMEBASE = 200;
/** Longest uninterrupted advance (ms) before the worker reads its messages again. */
const SLICE_MS = 12;
/** Rows are sent at most this often (ms) while catching up. */
const POST_MS = 40;

/** core.ts circuitDt for the WASM engine. */
export function circuitDtWasm(doc: BscDoc): number {
  const timeStep = doc.sim?.dt, speed = doc.sim?.speed;
  if (timeStep && timeStep > 0) return timeStep;
  return speed && speed > 0 ? Math.min(1e-2, Math.max(1e-12, speed / 600)) : 1e-5;
}

/** A nominal command, as the band repeats it in a corner engine. */
export type BandEv =
  | { k: 'edit'; doc: BscDoc; sampler: SamplerSpec }
  | { k: 'params'; ops: { id: string; key: string; value: unknown }[]; ramp?: [number, number] }
  | { k: 'press'; part: string; key: string; value: unknown }
  | { k: 'text'; part: string; text: string }
  | { k: 'speed'; speed: number };

export type ToBand =
  | { t: 'load'; gen: number; doc: BscDoc; sampler: SamplerSpec; sampleDt: number; speed: number }
  | { t: 'ev'; gen: number; time: number; ev: BandEv }
  | { t: 'to'; gen: number; time: number }
  | { t: 'sampler'; gen: number; sampler: SamplerSpec }
  | { t: 'sampleDt'; dt: number }
  | { t: 'stop' };

export type FromBand =
  | { t: 'ready'; ok: boolean; error?: string }
  | { t: 'loaded'; gen: number; ok: boolean; error: string | null }
  | { t: 'rows'; gen: number; sv: number; stride: number; n: number; rows: Float64Array; time: number; error: string | null };

/** What BandCore needs of the engine (WasmEngine implements it). */
export type BandEngine = LiveEngine & {
  setDt(dt: number): void;
  setSampler(nets: Int32Array, eparts: Uint32Array, bin: number): void;
  setSamplerBin(bin: number): void;
  engineParts(parts: ArrayLike<number>): Uint32Array;
  readoutEntries?(ro: ReadonlyArray<{ part: number; key: string }>): Uint32Array;
  sampledLen(): number;
  takeSamples(out: Float64Array): number;
  sample(nets: Int32Array, eparts: Uint32Array, out: Float64Array, off: number): void;
};

type Item = { t: 'ev'; time: number; ev: BandEv } | { t: 'to'; time: number };

const errText = (diags: Diag[]) => diags.filter(diag => diag.severity === 'error').map(diag => diag.message).join(' ') || null;

export class BandCore {
  private engine: BandEngine | null = null;
  private generation = 0;
  private doc: BscDoc | null = null;
  private speed = 0.01;
  private appliedDt = NaN;
  private sampleDt = 1e-5;
  private samplerSpec: SamplerSpec = { sv: 0, pts: [], parts: [] };
  private sampleNets = new Int32Array(0);
  private engineParts: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
  private stride = 1;
  private rows = new Float64Array(0);
  private rowCount = 0;
  private queue: Item[] = [];
  private error: string | null = null;
  private lastPostTime = 0;
  private busy = false;
  private stopped = false;

  /** `make`: a fresh engine (WasmEngine on the module the nominal view uses); `yieldNow`: lets the worker read its
   *  messages (setTimeout 0 in the worker; tests pass one that never yields to run offline). */
  constructor(private post: (message: FromBand, transfer: Transferable[]) => void, private make: () => BandEngine,
    private yieldNow: (() => Promise<void>) | null = () => new Promise(resolve => setTimeout(resolve, 0))) {}

  /** Engine time of this corner (NaN before a load). */
  time(): number { const engine = this.engine as any; return engine ? (typeof engine.tNow === 'number' ? engine.tNow : engine.frame().t) : NaN; }

  handle(message: ToBand) {
    switch (message.t) {
      case 'stop': this.stopped = true; this.queue = []; this.engine?.dispose?.(); this.engine = null; return;
      case 'load': this.load(message); return;
      case 'sampleDt': this.sampleDt = message.dt > 0 ? message.dt : 1e-5; this.engine?.setSamplerBin(2 * this.sampleDt); return;
      case 'sampler': if (message.gen === this.generation) { this.flushRows(); this.setSampler(message.sampler); } return;
      case 'ev': case 'to':
        if (message.gen !== this.generation) return;
        // consecutive targets: only the newest matters
        if (message.t === 'to' && this.queue.length && this.queue[this.queue.length - 1].t === 'to') this.queue[this.queue.length - 1] = { t: 'to', time: message.time };
        else this.queue.push(message.t === 'to' ? { t: 'to', time: message.time } : { t: 'ev', time: message.time, ev: message.ev });
        void this.pump();
        return;
    }
  }

  private load(message: Extract<ToBand, { t: 'load' }>) {
    this.generation = message.gen; this.queue = []; this.error = null; this.stopped = false;
    this.engine?.dispose?.();
    const engine = this.make();
    this.engine = engine;
    this.doc = message.doc; this.speed = message.speed; this.sampleDt = message.sampleDt > 0 ? message.sampleDt : 1e-5;
    const diags = engine.load(message.doc);
    this.error = errText(diags) ?? (engine.runnable() ? null : 'The corner circuit does not run.');
    this.setSampler(message.sampler);
    this.applyDt(true);
    this.rowCount = 0;
    if (!this.error) this.record();
    this.post({ t: 'loaded', gen: message.gen, ok: !this.error, error: this.error }, []);
    this.flushRows();
  }

  /** core.ts applyDt (Live quality Exact): the same calls, so the same steps. */
  private applyDt(reset: boolean) {
    const engine = this.engine;
    if (!engine || !this.doc) return;
    const baseTimeStep = circuitDtWasm(this.doc);
    if (reset) this.appliedDt = baseTimeStep;
    const wantedTimeStep = Math.min(baseTimeStep, this.speed / STEPS_PER_TIMEBASE);
    if (wantedTimeStep > 0 && wantedTimeStep !== this.appliedDt) { engine.setDt(wantedTimeStep); this.appliedDt = wantedTimeStep; }
  }

  private setSampler(sampler: SamplerSpec) {
    const engine = this.engine;
    this.samplerSpec = sampler;
    if (!engine) return;
    const netOfPoint = engine.frame().netOfPoint, netCount = sampler.pts.length >> 1;
    this.sampleNets = new Int32Array(netCount);
    for (let pointIndex = 0; pointIndex < netCount; pointIndex++) { const net = netOfPoint.get(pkey(sampler.pts[2 * pointIndex], sampler.pts[2 * pointIndex + 1])); this.sampleNets[pointIndex] = net === undefined ? -1 : net; }
    const sampledEngineParts = engine.engineParts(Uint32Array.from(sampler.parts)), readoutEntries = typeof engine.readoutEntries === 'function' ? engine.readoutEntries(sampler.ro ?? []) : new Uint32Array((sampler.ro ?? []).length).fill(0xFFFFFFFF);
    this.engineParts = new Uint32Array(sampledEngineParts.length + readoutEntries.length); this.engineParts.set(sampledEngineParts); this.engineParts.set(readoutEntries, sampledEngineParts.length);
    this.stride = 1 + netCount + sampler.parts.length + readoutEntries.length;
    this.rowCount = 0;
    engine.setSampler(this.sampleNets, this.engineParts, 2 * this.sampleDt);
  }

  private room(extraRows: number) {
    const requiredLength = (this.rowCount + extraRows) * this.stride;
    if (requiredLength > this.rows.length) { const enlargedRows = new Float64Array(Math.max(requiredLength, this.rows.length * 2, 256)); enlargedRows.set(this.rows.subarray(0, this.rowCount * this.stride)); this.rows = enlargedRows; }
  }
  private record() {
    const engine = this.engine; if (!engine) return;
    this.room(1);
    engine.sample(this.sampleNets, this.engineParts, this.rows, this.rowCount * this.stride);
    this.rowCount++;
  }
  private pull() {
    const engine = this.engine; if (!engine) return;
    const sampleLength = engine.sampledLen(); if (!sampleLength) return;
    const additionalRows = Math.floor(sampleLength / this.stride);
    this.room(additionalRows);
    const taken = engine.takeSamples(this.rows.subarray(this.rowCount * this.stride, (this.rowCount + additionalRows) * this.stride));
    this.rowCount += Math.floor(taken / this.stride);
  }
  private flushRows() {
    this.pull();
    const rows = this.rows.slice(0, this.rowCount * this.stride);
    this.post({ t: 'rows', gen: this.generation, sv: this.samplerSpec.sv, stride: this.stride, n: this.rowCount, rows, time: this.time(), error: this.error }, [rows.buffer]);
    this.rowCount = 0;
    this.lastPostTime = performance.now();
  }

  /** Advance toward `goal` for at most SLICE_MS; true when the engine is there (its time at or past the goal). */
  private advanceTo(goal: number): boolean {
    const engine = this.engine!;
    const startTime = performance.now();
    for (;;) {
      const currentTime = this.time();
      // the engine's own stop rule (live.rs advance): within 1e-15 relative of the target counts as there
      if (!(currentTime < goal - 1e-15 * Math.max(Math.abs(goal), 1e-30))) return true;
      const remainingMs = SLICE_MS - (performance.now() - startTime);
      if (remainingMs <= 0.25 && this.yieldNow) return false;
      const report = engine.advance(goal - currentTime, Math.max(1, remainingMs));
      if (report.halted || report.diags.some(diag => diag.severity === 'error')) { this.error = errText(report.diags) ?? 'The corner engine stopped.'; return true; }
      if (!(report.simTime > 0) && !report.steps) { this.error = 'The corner engine did not advance.'; return true; }
    }
  }

  private apply(event: BandEv) {
    const engine = this.engine!;
    switch (event.k) {
      case 'edit': {
        this.doc = event.doc;
        const diags = engine.edit(event.doc);
        const errorText = errText(diags);
        if (errorText) { this.error = errorText; return; }
        this.flushRows();
        this.setSampler(event.sampler);
        this.applyDt(true);
        return;
      }
      // a dragged slider ramps in the corners as in the nominal engine (the same spans, from the same engine time)
      case 'params': for (const op of event.ops) { if (event.ramp && typeof op.value === 'number' && engine.rampParam) engine.rampParam(op.id, op.key, op.value, event.ramp[0], event.ramp[1]); else engine.setParam(op.id, op.key, op.value); } if (!engine.runnable()) this.error = 'The corner circuit stopped running after a parameter change.'; return;
      case 'press': engine.setParam(event.part, event.key, event.value); return;
      case 'text': engine.sendText?.(event.part, event.text); return;
      case 'speed': this.speed = event.speed; this.applyDt(false); return;
    }
  }

  /** Work through the queue: reach each item's time, apply the command, send the rows. */
  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length && this.engine && !this.error && !this.stopped) {
        const item = this.queue[0];
        const reachedGoal = this.advanceTo(item.time);
        if (this.error) break;
        if (!reachedGoal) {
          if (performance.now() - this.lastPostTime > POST_MS) this.flushRows();
          await this.yieldNow!();
          continue;
        }
        this.queue.shift();
        if (item.t === 'ev') this.apply(item.ev);
        if (!this.queue.length || performance.now() - this.lastPostTime > POST_MS) this.flushRows();
      }
      if (this.error) { this.queue = []; this.flushRows(); }
    } finally { this.busy = false; }
  }

  /** Tests: everything queued has been done. */
  idle() { return !this.busy && !this.queue.length; }
}
