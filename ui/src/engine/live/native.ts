// The native live engine of the desktop app (0.5.0 item 4), page side. A stand-in for the WASM package's `Engine`
// class with the same methods, so the live worker's WasmEngine (engine/wasm.ts) and LiveCore drive it exactly as they
// drive WASM: the same timebase, pause, edits, scope rows, probes, MCU, MCU debugger, Logic and quality code. Each
// call goes synchronously (the live worker only) over the `bslive` URI scheme to a bs_live::Session on its own thread
// in the app (src-tauri/src/live_native.rs, crates/bs-live). The math is the same correctly rounded library in both
// engines, so the frames and rows are the same bits as WASM's.
//
// Wire format (crates/bs-live/src/lib.rs): body = document JSON for `new` / `edit`, else a JSON array of arguments with
// every float as the hex string of its bits; reply = u32 LE header length | header JSON | padding to 8 | f64 LE:
// scope rows (smp), logic edges (lg), digital edges (dg triples), the call's own numbers (n). Every reply drains what
// the engine collected, kept here so sampledLen / takeSamples / takeLogic / takeDigital / takeLogs cost no call.
//
// Round trips: a call to the app costs about 5 ms in the real exe however little it carries (measured with
// tools/qa/live-native-exe.mjs), so while the live view runs, the step loop runs in the app (`go`, bs_live
// Session::tick, paced by the timebase from the app's own clock) and the page fetches what built up once per screen
// frame with `pullAsync`, without waiting: the round trip overlaps the stepping. frame() answers from the last reply.
// Calls with the run stopped (paused Step, edits, the MCU debugger) stay synchronous, one per engine call.

const floatView = new DataView(new ArrayBuffer(8));
/** A float as the hex string of its bits: exact through serde_json, whose float parser can be one unit off. */
export function f64hex(value: number): string {
  floatView.setFloat64(0, value, true);
  return 'x' + floatView.getBigUint64(0, true).toString(16);
}
const encodeNumber = (value: number) => (Number.isInteger(value) && Math.abs(value) < 2 ** 53 && !Object.is(value, -0) ? value : f64hex(value));

export interface Decoded { head: any; smp: Float64Array; lg: Float64Array; dg: Float64Array; nums: Float64Array }

/** Split a reply buffer (see the format above). */
export function decodeReply(buf: ArrayBuffer): Decoded {
  const view = new DataView(buf);
  const headerLength = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, headerLength)));
  const dataStart = 4 + headerLength + ((8 - ((4 + headerLength) % 8)) % 8);
  const numbers = new Float64Array(buf.slice(dataStart));
  const sampleCount = header.smp | 0, logicCount = header.lg | 0, digitalCount = 3 * (header.dg | 0);
  return { head: header, smp: numbers.subarray(0, sampleCount), lg: numbers.subarray(sampleCount, sampleCount + logicCount), dg: numbers.subarray(sampleCount + logicCount, sampleCount + logicCount + digitalCount), nums: numbers.subarray(sampleCount + logicCount + digitalCount) };
}

/** A failed call, shaped like the WASM build's EngineError (message + diags) so wasm.ts toDiags reads it the same. */
function engineError(header: any): Error {
  const error = new Error(String(header?.msg ?? 'The native live engine failed.'));
  error.name = 'EngineError';
  (error as any).diags = Array.isArray(header?.diags) ? header.diags : [];
  return error;
}

/** The transport failed (no app, scheme blocked, engine thread gone): LiveCore goes back to WASM. */
export class NativeIoError extends Error {
  constructor(msg: string) { super(msg); this.name = 'NativeIoError'; }
}

/** Synchronous transport: (op, body, session) -> reply buffer and the session id the app answered with. */
export type Transport = (op: string, body: string, sid: number) => { buf: ArrayBuffer; sid: number };
/** The same, without waiting (the run's `pull`); rejects with a NativeIoError. */
export type AsyncTransport = (op: string, body: string, sid: number) => Promise<{ buf: ArrayBuffer; sid: number }>;

/** The bslive base URL for this platform: `http://bslive.localhost/` on Windows (`https:` when the page itself is
 *  https), `bslive://localhost/` on macOS and Linux (Tauri's custom scheme convention). */
export function nativeBase(ua: string, protocol: string): string {
  return /Windows/i.test(ua) ? `${protocol === 'https:' ? 'https' : 'http'}://bslive.localhost/` : 'bslive://localhost/';
}

/** Synchronous XHR (allowed in workers; the live worker is the only caller). */
export function xhrTransport(base: string): Transport {
  return (op, body, sid) => {
    const request = new XMLHttpRequest();
    request.open('POST', base + op + (sid ? `?s=${sid}` : ''), false);
    request.responseType = 'arraybuffer';
    request.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
    try { request.send(body); } catch (error) { nativeStats.ioErrors++; throw new NativeIoError(`native live engine unreachable: ${error instanceof Error ? error.message : String(error)}`); }
    if (request.status !== 200 || !(request.response instanceof ArrayBuffer)) { nativeStats.ioErrors++; throw new NativeIoError(`native live engine answered ${request.status}`); }
    return { buf: request.response, sid: Number(request.getResponseHeader('x-bslive-session') || sid) };
  };
}

/** Asynchronous XHR on the same scheme (the same requests as xhrTransport, so the same headers and CORS answers). */
export function xhrAsyncTransport(base: string): AsyncTransport {
  return (op, body, sid) => new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', base + op + (sid ? `?s=${sid}` : ''), true);
    request.responseType = 'arraybuffer';
    request.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
    const rejectIo = (reason: string) => { nativeStats.ioErrors++; reject(new NativeIoError(reason)); };
    request.onload = () => {
      if (request.status !== 200 || !(request.response instanceof ArrayBuffer)) rejectIo(`native live engine answered ${request.status}`);
      else resolve({ buf: request.response, sid: Number(request.getResponseHeader('x-bslive-session') || sid) });
    };
    request.onerror = () => rejectIo('native live engine unreachable');
    request.onabort = () => rejectIo('native live engine call aborted');
    try { request.send(body); } catch (error) { rejectIo(`native live engine unreachable: ${error instanceof Error ? error.message : String(error)}`); }
  });
}

/** What the run in the app did since the last pull (bs_live `pull`). */
export interface PullReply {
  steps: number; t: number; sim: number; wallMs: number; lag: boolean; stopped: boolean; on: boolean; diags: unknown[];
  snapSim: number; snaps: { n: number; nv: number; np: number; data: Float64Array; offs: Float64Array }; trows: Float64Array;
}

/** Time spent in calls: wall ms in the transport (round trips) and in the engine's own advance (from its reports);
 *  per operation: calls, wall ms, ms inside the engine (the reply's `us`), kB answered. The QA tools read it from the
 *  live worker (self.__bsNativeStats). */
export const nativeStats = { calls: 0, rttMs: 0, advMs: 0, advRttMs: 0, steps: 0, ioErrors: 0, ops: {} as Record<string, { n: number; ms: number; engMs: number; kb: number }> };
try { (globalThis as any).__bsNativeStats = nativeStats; } catch { /* no global */ }

/** The `Engine` class of a WASM-package look-alike over a transport (pass it to `new WasmEngine(mod)`). */
export function nativeModule(transport: Transport, asyncTransport?: AsyncTransport, parallel = false): { Engine: new (json: string) => any; native: true } {
  class Engine {
    private sessionId = 0;
    private sampleBuffers: Float64Array[] = [];
    private samplesLength = 0;
    private logicEdges: number[] = [];
    private digitalEdges: { t: number[]; ch: number[]; value: number[] } = { t: [], ch: [], value: [] };
    private logs: { t: number; part: string; text: string }[] = [];
    private netOfPointCache: any = null;
    /** this.frameState is the engine's current frame (no call since the reply it came from changed the engine) */
    private fresh = false;
    /** the run is on in the app (go .. pull stop): frame() answers with the frame of the last reply, the newest known */
    private running = false;
    private hasFrame = false;
    // the frame object, refilled per call like the WASM one
    private frameState: any = { t: 0, dt: 0, iters: 0, nodeV: new Float64Array(0), pinI: new Float64Array(0), pinIFlat: new Float64Array(0), pinOffsets: new Uint32Array(1), extra: {} };

    constructor(json: string) {
      // `parallel`: the engine may load its devices on several threads (live_native.rs spawn; one thread by default)
      const response = this.call(parallel ? 'new?par=1' : 'new', json);
      // a document the engine refuses: end the session at once (its thread) and throw like WASM
      if (!response.head.ok) { this.free(); throw engineError(response.head); }
    }

    private call(operation: string, requestBody: string): Decoded {
      const startTime = performance.now();
      this.fresh = false;
      const { buf, sid } = transport(operation, requestBody, this.sessionId);
      return this.take(operation, buf, sid, performance.now() - startTime);
    }
    /** A reply: its statistics, and the rows, edges and console lines it drained, kept in arrival order. That is the
     *  engine's order: core.ts never makes a call while a pull is on its way (it waits for it first). */
    private take(operation: string, buf: ArrayBuffer, sid: number, elapsedMs: number): Decoded {
      nativeStats.calls++; nativeStats.rttMs += elapsedMs;
      if (sid) this.sessionId = sid;
      const response = decodeReply(buf);
      const operationStats = nativeStats.ops[operation] ??= { n: 0, ms: 0, engMs: 0, kb: 0 };
      operationStats.n++; operationStats.ms += elapsedMs; operationStats.engMs += (Number(response.head.us) || 0) / 1000; operationStats.kb += buf.byteLength / 1024;
      if (response.smp.length) { this.sampleBuffers.push(response.smp.slice()); this.samplesLength += response.smp.length; }
      for (let edgeIndex = 0; edgeIndex < response.lg.length; edgeIndex++) this.logicEdges.push(response.lg[edgeIndex]);
      for (let edgeIndex = 0; edgeIndex + 2 < response.dg.length; edgeIndex += 3) { this.digitalEdges.t.push(response.dg[edgeIndex]); this.digitalEdges.ch.push(response.dg[edgeIndex + 1]); this.digitalEdges.value.push(response.dg[edgeIndex + 2]); }
      if (Array.isArray(response.head.logs)) for (const log of response.head.logs) this.logs.push({ t: Number(log.t), part: String(log.part ?? ''), text: String(log.text ?? '') });
      return response;
    }
    private args(operation: string, args: unknown[]): Decoded { return this.call(operation, JSON.stringify(args)); }
    private must(operation: string, args: unknown[]): Decoded { const response = this.args(operation, args); if (!response.head.ok) throw engineError(response.head); return response; }

    advance(simSec: number, maxSteps: number) {
      const startTime = performance.now();
      const response = this.args('advance', [f64hex(simSec), encodeNumber(maxSteps)]);
      const header = response.head;
      if (header.ok) { nativeStats.advRttMs += performance.now() - startTime; nativeStats.advMs += Number(header.wall_ms) || 0; nativeStats.steps += Number(header.steps) || 0; }
      if (!header.ok) throw engineError(header);
      return { steps: header.steps, rejected: header.rejected, t: header.t, advanced: header.advanced, budget_hit: header.budget_hit, wall_ms: header.wall_ms, stopped: header.stopped, diags: header.diags ?? [] };
    }
    setDt(dt: number) { this.args('setDt', [f64hex(dt)]); }
    /** The frame numbers of a reply (from `at` in its own numbers) into this.frameState. */
    private keepFrame(response: Decoded, numbersOffset: number) {
      const header = response.head, frame = this.frameState, numbers = response.nums;
      const nodeVoltageCount = header.nv | 0, pinCurrentCount = header.np | 0, partCount = header.nparts | 0;
      if (frame.nodeV.length !== nodeVoltageCount) frame.nodeV = new Float64Array(nodeVoltageCount);
      frame.nodeV.set(numbers.subarray(numbersOffset, numbersOffset + nodeVoltageCount));
      if (frame.pinIFlat.length !== pinCurrentCount) { frame.pinIFlat = new Float64Array(pinCurrentCount); frame.pinI = frame.pinIFlat; }
      frame.pinIFlat.set(numbers.subarray(numbersOffset + nodeVoltageCount, numbersOffset + nodeVoltageCount + pinCurrentCount));
      if (frame.pinOffsets.length !== partCount + 1) frame.pinOffsets = new Uint32Array(partCount + 1);
      for (let partIndex = 0; partIndex <= partCount; partIndex++) frame.pinOffsets[partIndex] = numbers[numbersOffset + nodeVoltageCount + pinCurrentCount + partIndex];
      frame.t = header.t; frame.dt = header.dt; frame.iters = header.iters; frame.extra = header.extra ?? {};
      this.fresh = true; this.hasFrame = true;
    }
    frame() {
      if (this.fresh || (this.running && this.hasFrame)) return this.frameState;
      this.keepFrame(this.must('frame', []), 0);
      return this.frameState;
    }
    /** One slice of the live loop in one call (bs_live `run`): advance in chunks of `chunk` until `acc` is covered or
     *  `maxMs` is used; the rows and edges come with it; `snaps` whole frames (t, nodeV, pins in engine order) for the
     *  playhead, `offs` the engine's pin offsets; with `frame` the frame to show (frame() then costs no call). */
    runSlice(options: { acc: number; chunk: number; maxMs: number; snapSim: number; snapHalf: number; maxSnaps: number; frame: boolean; tRows: boolean }) {
      const startTime = performance.now();
      const response = this.args('run', [f64hex(options.acc), f64hex(options.chunk), f64hex(options.maxMs), f64hex(options.snapSim), f64hex(options.snapHalf), encodeNumber(options.maxSnaps), !!options.frame, !!options.tRows]);
      const header = response.head;
      if (!header.ok) throw engineError(header);
      nativeStats.advRttMs += performance.now() - startTime; nativeStats.steps += Number(header.steps) || 0;
      const nodeVoltageCount = header.nv | 0, pinCurrentCount = header.np | 0, partCount = header.nparts | 0, snapshotCount = header.snaps | 0, snapshotLength = 1 + nodeVoltageCount + pinCurrentCount;
      const snapshotData = response.nums.slice(0, snapshotCount * snapshotLength), frameOffset = snapshotCount * snapshotLength + (header.trows | 0);
      const timeRows = response.nums.slice(snapshotCount * snapshotLength, frameOffset);
      let pinOffsets: Float64Array;
      if (header.frame) { this.keepFrame(response, frameOffset); pinOffsets = response.nums.slice(frameOffset + nodeVoltageCount + pinCurrentCount, frameOffset + nodeVoltageCount + pinCurrentCount + partCount + 1); }
      else pinOffsets = response.nums.slice(frameOffset, frameOffset + partCount + 1);
      return { steps: Number(header.steps) || 0, t: Number(header.tr), busy: !!header.busy, stopped: !!header.stopped, diags: header.diags ?? [], snapSim: Number(header.snap_sim), snaps: { n: snapshotCount, nv: nodeVoltageCount, np: pinCurrentCount, data: snapshotData, offs: pinOffsets }, trows: timeRows };
    }
    /** Run in the app on its own (bs_live `go`): speed (timebase), chunk (sim seconds per advance while a frame copy
     *  or a time-only row is due), snapHalf (run time between copies), maxSnaps (copies per pull), tRows (a time-only
     *  row per chunk: no probes), snapSim (run time since the last copy). Called while running: new settings only. */
    go(options: { speed: number; chunk: number; snapHalf: number; maxSnaps: number; tRows: boolean; snapSim: number }) {
      this.must('go', [f64hex(options.speed), f64hex(options.chunk), f64hex(options.snapHalf), encodeNumber(options.maxSnaps), !!options.tRows, f64hex(options.snapSim)]);
      this.running = true;
    }
    /** What the run did since the last pull, waiting for it; `stop` ends the run. */
    pull(stop: boolean): PullReply {
      const startTime = performance.now();
      const response = this.args('pull', [!!stop, true]);
      if (stop) this.running = false;
      return this.pullReply(response, startTime);
    }
    /** The same without waiting (once per screen frame while running). */
    pullAsync(): Promise<PullReply> {
      if (!asyncTransport) return Promise.reject(new NativeIoError('no asynchronous transport'));
      const startTime = performance.now();
      return asyncTransport('pull', '[false,true]', this.sessionId).then(({ buf, sid }) => this.pullReply(this.take('pull', buf, sid, performance.now() - startTime), startTime));
    }
    private pullReply(response: Decoded, startTime: number): PullReply {
      const header = response.head;
      if (!header.ok) { this.running = false; throw engineError(header); }
      if (!header.on) this.running = false;
      nativeStats.advRttMs += performance.now() - startTime; nativeStats.steps += Number(header.steps) || 0; nativeStats.advMs += Number(header.wall_ms) || 0;
      const nodeVoltageCount = header.nv | 0, pinCurrentCount = header.np | 0, partCount = header.nparts | 0, snapshotCount = header.snaps | 0, snapshotLength = 1 + nodeVoltageCount + pinCurrentCount;
      const snapshotData = response.nums.slice(0, snapshotCount * snapshotLength), frameOffset = snapshotCount * snapshotLength + (header.trows | 0);
      const timeRows = response.nums.slice(snapshotCount * snapshotLength, frameOffset);
      this.keepFrame(response, frameOffset);
      const pinOffsets = response.nums.slice(frameOffset + nodeVoltageCount + pinCurrentCount, frameOffset + nodeVoltageCount + pinCurrentCount + partCount + 1);
      return { steps: Number(header.steps) || 0, t: Number(header.tr), sim: Number(header.sim) || 0, wallMs: Number(header.wall_ms) || 0, lag: !!header.lag, stopped: !!header.stopped, on: !!header.on, diags: header.diags ?? [], snapSim: Number(header.snap_sim), snaps: { n: snapshotCount, nv: nodeVoltageCount, np: pinCurrentCount, data: snapshotData, offs: pinOffsets }, trows: timeRows };
    }
    sample(nets: ArrayLike<number>, parts: ArrayLike<number>, out: Float64Array) {
      const response = this.must('sample', [Array.from(nets), Array.from(parts)]);
      out.set(response.nums.subarray(0, Math.min(out.length, response.nums.length)));
    }
    setSampler(nets: ArrayLike<number>, parts: ArrayLike<number>, bin: number) {
      // a new sampler drops the rows of the old one (Live::set_sampler): so do the ones kept here
      this.sampleBuffers = []; this.samplesLength = 0;
      this.must('setSampler', [Array.from(nets), Array.from(parts), f64hex(bin)]);
    }
    setSamplerBin(bin: number) { this.must('setSamplerBin', [f64hex(bin)]); }
    setLogic(nets: ArrayLike<number>, thresholds: ArrayLike<number>) {
      // a new watch starts a new log (Live::set_logic)
      this.logicEdges = [];
      this.must('setLogic', [Array.from(nets), Array.from(thresholds, threshold => f64hex(threshold))]);
    }
    takeLogic(): Float64Array { const edges = Float64Array.from(this.logicEdges); this.logicEdges = []; return edges; }
    sampledLen(): number { return this.samplesLength; }
    takeSamples(out: Float64Array): number {
      let copiedCount = 0;
      while (this.sampleBuffers.length && copiedCount < out.length) {
        const sampleBuffer = this.sampleBuffers[0], count = Math.min(sampleBuffer.length, out.length - copiedCount);
        out.set(sampleBuffer.subarray(0, count), copiedCount);
        copiedCount += count;
        if (count === sampleBuffer.length) this.sampleBuffers.shift(); else this.sampleBuffers[0] = sampleBuffer.subarray(count);
      }
      this.samplesLength -= copiedCount;
      return copiedCount;
    }
    digitalChannels() { return this.must('digitalChannels', []).head.v ?? []; }
    takeDigital() {
      const edges = this.digitalEdges;
      this.digitalEdges = { t: [], ch: [], value: [] };
      return { t: Float64Array.from(edges.t), ch: Uint32Array.from(edges.ch), value: Float64Array.from(edges.value) };
    }
    takeLogs() { const logs = this.logs; this.logs = []; return logs; }
    netOfPoint() { if (this.netOfPointCache === null) this.netOfPointCache = this.must('netOfPoint', []).head.v ?? {}; return this.netOfPointCache; }
    netNames() { return this.must('netNames', []).head.v ?? []; }
    partIds() { return this.must('partIds', []).head.v ?? []; }
    setParam(id: string, key: string, value: number) { this.must('setParam', [id, key, f64hex(value)]); }
    rampParam(id: string, key: string, value: number, firstSpan: number, maxSpan: number) { this.must('rampParam', [id, key, f64hex(value), f64hex(firstSpan), f64hex(maxSpan)]); }
    sendText(id: string, text: string) { this.must('sendText', [id, text]); }
    debug(id: string, cmdJson: string) { return this.must('debug', [id, cmdJson]).head.v; }
    debugHalted(): string { return String(this.must('debugHalted', []).head.v ?? ''); }
    edit(json: string) {
      this.netOfPointCache = null;
      const response = this.call('edit', json);
      if (!response.head.ok) throw engineError(response.head);
    }
    diags() { return this.must('diags', []).head.v ?? []; }
    free() { if (this.sessionId) { try { this.args('free', []); } catch { /* the app is gone */ } this.sessionId = 0; } }
  }
  return { Engine, native: true };
}
