// LiveCore: owns the live engine (WASM, with the JS engine as per-document fallback) and runs it free of the UI's
// frame loop. In the Web Worker (live.worker.ts) it uses a whole core when the requested speed needs it: each slice
// advances for up to SLICE_MS, samples the scope / logic-analyzer points after every chunk, then yields so commands
// (setParam, edit, press, ...) are handled within a few ms. One frame is posted per UI animation frame (the UI acks
// each one), so the core never floods the UI thread and the frame rate follows the display (60, 120, 144 Hz ...).
import type { BscDoc, Diag, LiveEngine } from '../types';
import { pkey } from '../types';
import { JsEngine } from '../js/JsEngine';
import { WasmEngine, wasmAvailable, loadWasmModule, toDiags } from '../wasm';
import { PARK_MAX, TAPPED, type CoreInfo, type FrameMsg, type FromCore, type LiveQuality, type SamplerSpec, type ToCore } from './protocol';
import { SnapRing } from './snaps';
import { McuDebugCore } from '../mcuDebugCore';
import { nativeModule, xhrTransport, xhrAsyncTransport, nativeStats } from './native';
import type { AutoReport } from '../wasm';

/** Longest uninterrupted advance (ms); commands wait at most this long. */
const SLICE_MS = 8;
/** ms of each second the whole-frame copies for the paused playhead may take: a big circuit gets fewer, never a slower run */
const SNAP_BUDGET_MS = 80;
/** Rows kept between two frames before they are thinned (the UI is not drawing, e.g. hidden). */
const MAX_ROWS = 1 << 15;
/** No ack for this long: the UI is not drawing (hidden window); stop advancing like the old rAF loop did. */
const STALE_MS = 600;
/** Idle poll while keeping up (ms): small enough for smooth sim time, large enough to cost nothing. */
const IDLE_MS = 2;
/** The live max step follows the timebase: at least this many engine steps per simulated second shown in one real
 *  second, so a ns / ps timebase steps in ps / fs instead of overshooting by the circuit's own (µs) dt. */
const STEPS_PER_TIMEBASE = 200;
/** How often the live step is re-tuned to keep the timebase (ms of wall time per measuring window). */
const TUNE_MS = 300;
/** Live quality Fast holds sine sources above FAST_K / timebase at their average: at 1 ms/s those above 1 MHz, at 1 s/s
 *  those above 1 kHz. A sine needs 20 steps a cycle (Wave::max_step), so one that stays costs at most 20 000 steps a
 *  real second. */
const FAST_K = 1000;
/** Native live engine (desktop, 'auto'): circuits with at least this many parts run on it. Below, a step costs a few
 *  us and a call to the app (a synchronous round trip) costs more than the 1.4x it saves; perf-original measured WASM
 *  1.37-1.41x slower per step on 137- and 578-part boards. */
const NATIVE_PARTS = 100;
/** 0.6.0: 'auto' runs circuits of NATIVE_PARTS or more on the native engine. A call to the app costs 2-5 ms in the
 *  real exe (WebView2) however little it carries, so the native session runs the step loop on its own thread and the
 *  page fetches what built up once per screen frame without waiting (go / pull). Measured in the real exe
 *  (tools/qa/live-native-exe.mjs, the same frames bit for bit): a 578-part board covers 1.34-1.36x the simulated time
 *  per second of WASM, a 137-part board keeps its timebase at 37 us/step against 51; small circuits stay on WASM. In
 *  0.5.0 the page called the app per slice and ran 0.37x of WASM. */
const AUTO_NATIVE = true;
/** Native engine: each advance call carries at least this much engine work (ms), so the round trip stays small next
 *  to it. The scope rows are taken by the engine on every step whatever the call size; only the playhead copies come
 *  at that spacing. Never past what the timebase allows (acc). */
const NATIVE_CALL_MS = 2;
/** Native engine, one call per slice (runSlice): at most this many whole-frame copies for the paused playhead come back
 *  with one slice (each is the whole circuit; the page's own SNAP_BUDGET_MS still applies on top). Also per pull of
 *  the native engine's own run. */
const NATIVE_MAX_SNAPS = 4;
/** Paused Step and the refresh after a paused edit: a budget of engine steps per dt asked for (at least STEP_MIN), not
 *  of wall time, so they take the same steps on every engine and machine (a wall budget cut a slow engine short). */
const STEP_SPAN = 20;
const STEP_MIN = 2000;
const stepBudget = (stepCount: number) => Math.max(STEP_MIN, STEP_SPAN * Math.max(1, stepCount));
/** Commands that leave the native engine's own run going (applied between two of its slices, at the engine time it
 *  reached): a numeric parameter, a button, Console text, and the ones that do not touch the engine. Everything else
 *  stops the run first, so it finds the engine where the page knows it. */
const AUTO_KEEP: ReadonlySet<ToCore['t']> = new Set(['press', 'text', 'ack', 'snapAt', 'snapRange', 'energyOn', 'drop']);

/** The circuit's own live max step, as each engine picks it when nothing overrides it (live.rs live_dt, JsEngine). */
function documentMaxDt(document: BscDoc, engineKind: string): number {
  const documentDt = document.sim?.dt, documentSpeed = document.sim?.speed;
  if (documentDt && documentDt > 0) return documentDt;
  if (engineKind === 'js') return 20e-6;
  return documentSpeed && documentSpeed > 0 ? Math.min(1e-2, Math.max(1e-12, documentSpeed / 600)) : 1e-5;
}

type Post = (message: FromCore, transfer: Transferable[]) => void;

export class LiveCore {
  private engine: LiveEngine = new JsEngine();
  private preferredEngine: 'js' | 'wasm' = 'js';
  private wasmModule: any = null;
  private circuitDoc: BscDoc | null = null;
  private version = 0;
  private pinOffsets = new Int32Array(1);
  private running = false;
  private speed = 0.01;
  /** max step last given to the engine (NaN: the circuit's own, after load / edit) */
  private appliedDt = NaN;
  private dtCapped = false;
  /** the circuit's own live max step (documentMaxDt), and the window over which the step is tuned to keep the timebase */
  private baseDt = NaN;
  private quality: LiveQuality = 'exact';
  /** sources held at their average for Fast (ids, real frequency), the key of that set and the frequency limit */
  private heldSources: { id: string; freq: number }[] = [];
  private heldSourcesKey = '';
  private fastFrequencyLimit = 0;
  private tuneWallMs = 0;
  private tuneSimTime = 0;
  private tuneBusyMs = 0;
  private sampleInterval = 1e-5;
  /** Run time between the whole-frame copies of the paused playhead, and between returns from the engine. */
  private snapshotInterval = 1e-5;
  // whole frames for the paused playhead (see snaps.ts); at most SNAP_BUDGET_MS of each second goes to copying them
  private playheadSnaps = new SnapRing();
  // the Energy view's own short memory of frames at the step spacing (no thinning, no time budget: it is opt-in)
  private energyEnabled = false;
  private energySnaps = new SnapRing(true);
  private snapshotSimTime = 0;
  private snapshotCopyMs = 0;
  private snapshotWindowStart = 0;
  private snapshotNodeVoltages = new Float64Array(0);
  private snapshotPinCurrents = new Float64Array(0);
  private pendingSimTime = 0;
  private lastLoopTime = 0;
  private halted = true;
  // sampling
  private samplerSpec: SamplerSpec = { sv: 0, pts: [], parts: [] };
  private netIds = new Int32Array(0);
  /** current probes: doc part index | pin << 24 (SamplerSpec.parts) */
  private partEntries = new Uint32Array(0);
  /** quantity probes: part id and readout key (SamplerSpec.ro), columns after the currents */
  private readouts: { id: string; key: string }[] = [];
  private enginePartEntries: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
  private rowStride = 1;
  private sampleRows = new Float64Array(256);
  private rowCount = 0;
  // peak detect: when a sample interval spans several engine steps, step finely and keep each channel's min and max
  // inside a bin of two intervals, then emit both (in the order they happened) as two rows. A point sample per
  // interval aliases: a 100 kHz switch node sampled every 8 us shows a slow, wrong waveform.
  private peak = { active: false, startTime: 0, intervalCount: 0, values: new Float64Array(1), minimums: new Float64Array(0), maximums: new Float64Array(0), minimumTimes: new Float64Array(0), maximumTimes: new Float64Array(0) };
  // accumulated since the last frame
  private digitalEdges: { t: number[]; ch: number[]; value: number[] } = { t: [], ch: [], value: [] };
  /** the engine thresholds the logic-analyzer nets on every step (SamplerSpec.logic): frames carry their edges */
  private logicEnabled = false;
  private logs: { t: number; part: string; text: string }[] = [];
  private diags: Diag[] = [];
  private stepCount = 0;
  private wallTimeMs = 0;
  private simAdvanced = 0;
  private lagging = false;
  private frameDirty = false;
  // flow control
  private frameAcked = true;
  private lastAckTime = 0;
  private lastPostTime = 0;
  private bufferPool: ArrayBuffer[] = [];
  private scheduleMode: 'none' | 'now' | 'timer' = 'none';
  private scheduleTimer: ReturnType<typeof setTimeout> | null = null;
  // `chan` is also the test cleanup handle (tol-band.test.mjs closes both ports); rename it only with those call sites.
  private chan: MessageChannel | null = null;
  /** Engines of the documents in other tabs, kept where they stopped (at most PARK_MAX, the oldest go first). */
  private parkedEngines = new Map<number, { engine: LiveEngine; at: number; snaps: SnapRing }>();
  /** the MCU debugger: armed MCUs, the one holding the circuit, a Step running to the next statement */
  private mcuDebug = new McuDebugCore();
  /** the native live engine (desktop): the switch, the module, and a failed transport */
  private nativeMode: 'auto' | 'on' | 'off' = 'auto';
  private nativeWasmModule: any = null;
  private nativeBroken = false;
  /** native: a whole slice per call (runSlice); off only to compare with the call-per-step path (bs.liveNativeSlice) */
  private nativeSliceEnabled = true;
  /** native: the engine runs the loop on its own thread (go / pull); off only to compare (bs.liveNativeLoop) */
  private nativeAutoEnabled = true;
  /** the native engine's own run is on, its settings, the pull on its way (commands wait for it) */
  private autoRunning = false;
  private autoConfigKey = '';
  private autoPullPromise: Promise<void> | null = null;
  private autoPullWaiters = 0;
  private autoLastTime = 0;

  constructor(private postToUi: Post) {
    this.lastAckTime = performance.now();
    if (typeof MessageChannel !== 'undefined') {
      this.chan = new MessageChannel();
      this.chan.port1.onmessage = () => { if (this.scheduleMode === 'now') this.loop(); };
    }
  }

  /* ------------------------------------------------------------ commands */
  /** Every command is answered, also one that throws (a WASM trap, a model bug): the UI would otherwise wait for its
   *  reply forever and drop every later frame. The engine then halts with the error as a diagnostic. */
  async handle(message: ToCore) {
    // the engine time this command takes effect at (the tolerance band repeats it there); reads only, changes nothing
    // the native engine's pull on its way comes first: no other call to the app overtakes it (the replies keep the
    // engine's order), and a command that stops the run finds what the run did up to there
    if (this.autoPullPromise && message.t !== 'ack' && message.t !== 'snapAt' && message.t !== 'snapRange') {
      this.autoPullWaiters++;
      try { while (this.autoPullPromise) await this.autoPullPromise; } finally { this.autoPullWaiters--; }
    }
    if (this.autoRunning && !this.autoKeeps(message)) this.autoHalt();
    if (TAPPED.has(message.t)) { const engineWithTime = this.engine as any; this.postToUi({ t: 'at', kind: message.t, time: typeof engineWithTime.tNow === 'number' ? engineWithTime.tNow : engineWithTime.frame().t }, []); }
    try { await this.command(message); } catch (error) { this.failed(message, error); }
  }

  /** A command the native engine's own run carries on through (AUTO_KEEP; numeric parameters in Exact and Balanced). */
  private autoKeeps(message: ToCore): boolean {
    if (message.t === 'press') return typeof message.value === 'number' || typeof message.value === 'boolean';
    if (AUTO_KEEP.has(message.t)) return true;
    // a parameter that is not a number reloads the part (an edit), and Fast may swap the held sources (an edit too)
    return message.t === 'params' && this.quality !== 'fast' && message.ops.every(operation => (typeof operation.value === 'number' || typeof operation.value === 'boolean') && operation.key !== 'variant');
  }

  private failed(message: ToCore, error: unknown) {
    console.error('live engine:', error);
    const diagnostic: Diag = { severity: 'error', code: 'E_ENGINE', message: `The live engine failed: ${error instanceof Error ? error.message : String(error)}`, fix: 'Restart the simulation; report it if it happens again.', parts: [], at: [], time: null, source: 'wasm' };
    this.halted = true;
    if (message.t === 'load' || message.t === 'edit') {
      let info: CoreInfo;
      try { info = this.info(); } catch { info = { v: this.version, engine: this.engine.name as 'js' | 'wasm', runnable: false, dt: 1e-6, pinOff: this.pinOffsets, netOfPoint: [], nNodes: 0, channels: null }; }
      this.postToUi({ t: 'loaded', id: message.id, info: { ...info, runnable: false }, diags: [diagnostic], engineDiags: [], ms: 0 }, []);
    } else if (message.t === 'params') this.postToUi({ t: 'params', id: message.id, bad: diagnostic, runnable: false }, []);
    else if (message.t === 'press' || message.t === 'text') this.postToUi({ t: 'press', id: message.id, diag: diagnostic }, []);
    else if (message.t === 'prefer') this.postToUi({ t: 'prefer', id: message.id, ok: false, error: diagnostic.message }, []);
    else {
      this.diags.push(diagnostic);
      const id = message.t === 'step' ? message.id : undefined;
      // a step waits for its frame; with no frame to build, any reply with its id ends the wait
      try { this.postFrame(true, id); } catch { if (id !== undefined) this.postToUi({ t: 'press', id, diag: diagnostic }, []); }
    }
  }

  private async command(message: ToCore) {
    switch (message.t) {
      case 'prefer': {
        if (message.engine === 'js') { this.preferredEngine = 'js'; this.postToUi({ t: 'prefer', id: message.id, ok: true }, []); return; }
        try {
          if (!wasmAvailable()) throw new Error('WASM package not found in ui/src/engine/wasm/pkg');
          this.wasmModule = await loadWasmModule();
          this.preferredEngine = 'wasm';
          this.postToUi({ t: 'prefer', id: message.id, ok: true }, []);
        } catch (error) {
          this.preferredEngine = 'js';
          this.postToUi({ t: 'prefer', id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) }, []);
        }
        return;
      }
      case 'native': {
        this.nativeMode = message.mode; this.nativeSliceEnabled = message.slice !== false; this.nativeAutoEnabled = message.loop !== false;
        this.nativeWasmModule = message.base && typeof XMLHttpRequest !== 'undefined' ? nativeModule(xhrTransport(message.base), xhrAsyncTransport(message.base), message.par === true) : null;
        return;
      }
      case 'load': {
        const loadStart = performance.now();
        this.version = message.v;
        this.playheadSnaps.reset(); this.energySnaps.reset();
        const { diags, engineDiags } = this.load(message.doc, message.sampler);
        this.postToUi({ t: 'loaded', id: message.id, info: this.info(), diags, engineDiags, ms: performance.now() - loadStart }, []);
        this.record();
        this.postFrame(true, message.id);
        this.kick();
        return;
      }
      case 'edit': {
        const editStart = performance.now();
        this.version = message.v;
        this.playheadSnaps.reset(); this.energySnaps.reset();
        const editResult = this.edit(message.doc, message.sampler);
        if (editResult.reloaded) this.postToUi({ t: 'loaded', id: message.id, info: this.info(), diags: editResult.diags, engineDiags: editResult.engineDiags, ms: performance.now() - editStart }, []);
        else this.postToUi({ t: 'edited', id: message.id, info: this.info(), diags: editResult.diags, stepDiags: editResult.stepDiags, ms: performance.now() - editStart }, []);
        this.record();
        this.postFrame(true, message.id);
        this.kick();
        return;
      }
      case 'params': {
        let bad: Diag | null = null;
        for (const operation of message.ops) {
          this.patchDoc(operation.id, operation.key, operation.value);
          // a source held at its average keeps amplitude 0 in the engine until it is slow enough again (refreshHeldSources)
          if (this.heldSources.some(source => source.id === operation.id) && (operation.key === 'amp' || operation.key === 'phase' || operation.key === 'freq')) continue;
          // a slider dragged while running turns the value like a pot (rampParam); typed values, a paused run and the
          // JS engine set it at once
          const diagnostic = message.ramp && this.running && typeof operation.value === 'number' && this.engine.rampParam
            ? this.engine.rampParam(operation.id, operation.key, operation.value, message.ramp[0], message.ramp[1])
            : this.engine.setParam(operation.id, operation.key, operation.value);
          if (diagnostic) bad = diagnostic;
        }
        this.refreshHeldSources();
        this.halted = !this.engine.runnable();
        this.postToUi({ t: 'params', id: message.id, bad, runnable: this.engine.runnable() }, []);
        if (!this.running) { this.record(); this.postFrame(true, message.id); }
        this.kick();
        return;
      }
      case 'press': {
        const diagnostic = this.engine.setParam(message.part, message.key, message.value);
        this.postToUi({ t: 'press', id: message.id, diag: diagnostic }, []);
        if (!this.running) { this.record(); this.postFrame(true, message.id); }
        return;
      }
      case 'text': {
        const diagnostic = this.engine.sendText ? this.engine.sendText(message.part, message.text) : { severity: 'error' as const, code: 'E_ENGINE', message: `The ${this.engine.name} engine cannot send Console text to ${message.part}.`, fix: 'Use the WASM engine.', parts: [message.part], at: [], time: null, source: this.engine.name };
        this.postToUi({ t: 'press', id: message.id, diag: diagnostic }, []);
        if (!this.running) { this.record(); this.postFrame(true, message.id); }
        this.kick();
        return;
      }
      case 'step': {
        if (this.mcuDebug.halted) this.mcuDebug.resume(this.engine, debugMessage => this.postToUi(debugMessage, []));
        if (this.engine.runnable() && !this.mcuDebug.halted) {
          const engine = this.engine;
          const report = engine instanceof WasmEngine ? engine.advanceSteps(message.n * engine.dt(), stepBudget(message.n)) : engine.advance(message.n * engine.dt(), 200);
          this.stepCount += report.steps; this.wallTimeMs += report.wallMs; this.simAdvanced += report.simTime;
          if (report.diags.length) this.diags.push(...report.diags);
          if (report.halted) this.halted = true;
          // the steps reached a breakpoint: say so (the toolbar step stops there like the live run)
          if (this.mcuDebug.armed.size) { const debugMessage = this.mcuDebug.poll(this.engine); if (debugMessage) this.postToUi(debugMessage, []); }
          this.drain();
          this.record();
          this.storeSnapshot(report.simTime, true);
        }
        this.postFrame(true, message.id);
        return;
      }
      case 'debug': {
        const debugMessages = this.mcuDebug.command(this.engine, message.part, message.cmd, message.id);
        // a program stopped (this MCU, or another one in the same instant): the live view holds there
        if (this.mcuDebug.halted) this.running = false;
        for (const debugMessage of debugMessages) this.postToUi(debugMessage, []);
        if (message.cmd.op !== 'state') { this.drain(); this.record(); this.postFrame(true); this.kick(); }
        return;
      }
      case 'run':
        this.running = message.on;
        this.lastLoopTime = performance.now();
        if (message.on) this.kick();
        // the native engine's run stopped (handle): show where it stopped (no loop comes to post it)
        else if (this.frameDirty && this.frameAcked) this.postFrame(false);
        return;
      case 'speed':
        this.speed = message.speed; this.pendingSimTime = 0;
        if (message.quality) this.quality = message.quality;
        this.applyMaxStep(false);
        this.refreshHeldSources();
        return;
      case 'sampleDt':
        this.sampleInterval = message.dt > 0 ? message.dt : 1e-5;
        this.snapshotInterval = message.snapDt > 0 ? message.snapDt : this.sampleInterval;
        if (this.engine instanceof WasmEngine) this.engine.setSamplerBin(2 * this.sampleInterval);
        return;
      case 'snapAt': {
        const snapshot = this.playheadSnaps.at(message.time);
        this.postToUi({ t: 'snap', v: this.version, req: message.req, time: snapshot ? snapshot.time : message.time, nodeV: snapshot ? snapshot.nodeV : null, pinI: snapshot ? snapshot.pinI : null }, snapshot ? [snapshot.nodeV.buffer, snapshot.pinI.buffer] : []);
        return;
      }
      case 'snapRange': {
        const snapshotRange = (this.energyEnabled ? this.energySnaps.range(message.from, message.max) : null) ?? this.playheadSnaps.range(message.from, message.max);
        this.postToUi({ t: 'snaps', v: this.version, req: message.req, n: snapshotRange ? snapshotRange.n : 0, rec: snapshotRange ? snapshotRange.rec : 0, nv: snapshotRange ? snapshotRange.nv : 0, data: snapshotRange ? snapshotRange.data : null }, snapshotRange ? [snapshotRange.data.buffer] : []);
        return;
      }
      case 'energyOn': this.energyEnabled = message.on; this.energySnaps.reset(); return;
      case 'sampler': this.setSampler(message.sampler); return;
      case 'park': {
        if (!this.circuitDoc) return;
        const previousParked = this.parkedEngines.get(message.key);
        if (previousParked && previousParked.engine !== this.engine) previousParked.engine.dispose?.();
        this.parkedEngines.delete(message.key);
        this.parkedEngines.set(message.key, { engine: this.engine, at: performance.now(), snaps: this.playheadSnaps });
        this.playheadSnaps = new SnapRing();
        for (const [parkKey, parked] of this.parkedEngines) { if (this.parkedEngines.size <= PARK_MAX) break; parked.engine.dispose?.(); this.parkedEngines.delete(parkKey); }
        this.engine = this.preferredEngine === 'wasm' && this.wasmModule ? this.createWasmEngine(false) : new JsEngine();
        this.circuitDoc = null;
        this.mcuDebug.clear();
        return;
      }
      case 'drop': { const parked = this.parkedEngines.get(message.key); if (parked && parked.engine !== this.engine) parked.engine.dispose?.(); this.parkedEngines.delete(message.key); return; }
      case 'resume': {
        const resumeStart = performance.now();
        this.version = message.v;
        const parked = this.parkedEngines.get(message.key);
        this.parkedEngines.delete(message.key);
        let diags: Diag[] = [], engineDiags: Diag[] = [];
        this.playheadSnaps = parked?.snaps ?? new SnapRing();
        if (parked) {
          this.engine.dispose?.();
          this.engine = parked.engine;
          this.circuitDoc = message.doc;
          this.afterTopology(message.doc, message.sampler);
          // the timebase may have changed meanwhile: give the engine its max step again
          this.appliedDt = NaN; this.applyMaxStep(false);
          this.pendingSimTime = 0;
          this.resetFrameAccumulators();
        } else ({ diags, engineDiags } = this.load(message.doc, message.sampler));
        this.postToUi({ t: 'loaded', id: message.id, info: this.info(), diags, engineDiags, ms: performance.now() - resumeStart, resumed: !!parked }, []);
        this.record();
        this.postFrame(true, message.id);
        this.kick();
        return;
      }
      case 'ack':
        this.frameAcked = true;
        this.lastAckTime = performance.now();
        for (const buffer of message.bufs) if (buffer && buffer.byteLength && this.bufferPool.length < 8) this.bufferPool.push(buffer);
        if (this.frameDirty) this.postFrame(false);
        this.kick();
        return;
    }
  }

  /* ------------------------------------------------------------ engine load / edit (fallback rules as before) */
  private load(document: BscDoc, sampler: SamplerSpec): { diags: Diag[]; engineDiags: Diag[] } {
    this.circuitDoc = document;
    const liveDocument = this.liveDoc(document);
    const useNativeEngine = this.shouldUseNative(document);
    if (this.preferredEngine === 'wasm' && this.wasmModule && (this.engine.name !== 'wasm' || this.isNative(this.engine) !== useNativeEngine)) { this.engine.dispose?.(); this.engine = this.createWasmEngine(useNativeEngine); }
    if (this.preferredEngine === 'js' && this.engine.name !== 'js') { this.engine.dispose?.(); this.engine = new JsEngine(); }
    const ioErrorCountBefore = nativeStats.ioErrors;
    let loadDiagnostics = this.engine.load(liveDocument);
    if (this.isNative(this.engine) && nativeStats.ioErrors !== ioErrorCountBefore) {
      // the app did not answer (an older app, the scheme blocked): WASM from now on
      console.error('native live engine unavailable; using the WASM engine:', loadDiagnostics.map(diagnostic => diagnostic.message).join(' '));
      this.nativeBroken = true;
      this.engine.dispose?.();
      this.engine = this.createWasmEngine(false);
      loadDiagnostics = this.engine.load(liveDocument);
    }
    let engineDiagnostics: Diag[] = [];
    if (this.engine.name === 'wasm' && loadDiagnostics.some(diagnostic => diagnostic.severity === 'error')) {
      // the WASM engine cannot run this circuit; if the JS engine can, use it and say why (never silently)
      // a JS engine that throws on the circuit is no fallback: WASM's own message stays (beta hunt HN12 / HM1: a bare buzzer,
      // speaker or csa threw TypeError in the JS load and halted the live view, where WASM said "no ground")
      const jsEngine = new JsEngine();
      let jsDiagnostics: Diag[] | null = null;
      try { jsDiagnostics = jsEngine.load(liveDocument); } catch (error) { console.error('JS live engine could not load the circuit:', error); }
      if (jsDiagnostics && !jsDiagnostics.some(diagnostic => diagnostic.severity === 'error')) {
        engineDiagnostics = loadDiagnostics.filter(diagnostic => diagnostic.severity === 'error').map(diagnostic => ({ ...diagnostic, severity: 'warning' as const, message: `WASM engine: ${diagnostic.message} Using the JS live engine for this circuit.` }));
        this.engine.dispose?.();
        this.engine = jsEngine;
        loadDiagnostics = jsDiagnostics;
      }
    }
    this.afterTopology(document, sampler);
    this.applyMaxStep(true);
    this.pendingSimTime = 0;
    this.resetFrameAccumulators();
    return { diags: loadDiagnostics, engineDiags: engineDiagnostics };
  }

  private edit(document: BscDoc, sampler: SamplerSpec): { reloaded: boolean; diags: Diag[]; engineDiags: Diag[]; stepDiags: Diag[] } {
    // running on the JS fallback because WASM could not run an earlier version (e.g. no ground yet): try WASM again
    if (this.preferredEngine === 'wasm' && this.wasmModule && (this.engine.name !== 'wasm' || (this.isNative(this.engine) && this.nativeBroken))) return { reloaded: true, stepDiags: [], ...this.load(document, sampler) };
    this.circuitDoc = document;
    const editDiagnostics = this.engine.edit(this.liveDoc(document));
    // the edit made the circuit impossible for WASM: reload, which falls back to JS when JS can run it (and says why)
    if (this.engine.name === 'wasm' && editDiagnostics.some(diagnostic => diagnostic.severity === 'error')) return { reloaded: true, stepDiags: [], ...this.load(document, sampler) };
    this.afterTopology(document, sampler);
    this.applyMaxStep(true);
    let stepDiagnostics: Diag[] = [];
    // while paused, one timestep refreshes pin currents so readouts are not stale
    if (!this.running && this.engine.runnable() && !this.mcuDebug.halted) {
      const engine = this.engine;
      const report = engine instanceof WasmEngine ? engine.advanceSteps(engine.dt(), stepBudget(1)) : engine.advance(engine.dt(), 50);
      stepDiagnostics = report.diags;
      if (report.halted) this.halted = true;
    }
    this.drain();
    return { reloaded: false, diags: editDiagnostics, engineDiags: [], stepDiags: stepDiagnostics };
  }

  /** Max step = min(circuit dt, timebase / STEPS_PER_TIMEBASE). `reset`: a load / edit just restored the circuit's dt.
   *  tuneMaxStep may then raise it while the engine cannot keep up with the timebase. */
  private applyMaxStep(reset: boolean) {
    const engine = this.engine;
    if (!this.circuitDoc || typeof engine.setDt !== 'function') return;
    const circuitMaxDt = documentMaxDt(this.circuitDoc, engine.name);
    this.baseDt = circuitMaxDt;
    if (reset) this.appliedDt = circuitMaxDt;
    const desiredDt = Math.min(circuitMaxDt, this.speed / STEPS_PER_TIMEBASE);
    this.dtCapped = desiredDt !== circuitMaxDt;
    if (desiredDt > 0 && desiredDt !== this.appliedDt) { engine.setDt(desiredDt); this.appliedDt = desiredDt; }
    this.tuneWallMs = 0; this.tuneSimTime = 0; this.tuneBusyMs = 0;
  }

  /** The circuit the live engine runs: the document itself, except in Live quality Fast, where each sine source faster
   *  than FAST_K / timebase is held at its average (amplitude 0, offset kept). Its step limit (20 steps a cycle) would
   *  otherwise hold every step short. Records which sources, for the warnings. */
  private liveDoc(document: BscDoc): BscDoc {
    const { list: sources, above: frequencyLimit } = this.fastList(document);
    this.heldSources = sources; this.heldSourcesKey = sources.map(source => source.id).join(',');
    this.fastFrequencyLimit = sources.length ? frequencyLimit : 0;
    if (!sources.length) return document;
    const heldSourceIds = new Set(sources.map(source => source.id));
    return { ...document, parts: document.parts.map(part => heldSourceIds.has(part.id) ? { ...part, p: { ...(part.p ?? {}), amp: 0, freq: 0, phase: 0 } } : part) };
  }

  private fastList(document: BscDoc): { list: { id: string; freq: number }[]; above: number } {
    if (this.quality !== 'fast' || !(this.speed > 0)) return { list: [], above: 0 };
    const frequencyLimit = FAST_K / this.speed;
    const sources: { id: string; freq: number }[] = [];
    for (const part of document.parts) {
      if (part.type !== 'vsin' && part.type !== 'isin') continue;
      const partParams = (part.p ?? {}) as Record<string, unknown>;
      const frequency = typeof partParams.freq === 'number' ? partParams.freq : 50, amplitude = typeof partParams.amp === 'number' ? partParams.amp : (part.type === 'vsin' ? 5 : 1e-3);
      if (frequency > frequencyLimit && amplitude !== 0) sources.push({ id: part.id, freq: frequency });
    }
    return { list: sources, above: frequencyLimit };
  }

  /** Quality or timebase changed: when the set of held sources changes, give the engine the new circuit (an edit keeps
   *  the state, as a part edit does). */
  private refreshHeldSources() {
    if (!this.circuitDoc) return;
    const sourceKey = this.fastList(this.circuitDoc).list.map(source => source.id).join(',');
    if (sourceKey === this.heldSourcesKey) return;
    this.edit(this.circuitDoc, this.samplerSpec);
    this.frameDirty = true;
  }

  /** Keep the document copy current for parameter edits that go straight to the engine (no new document follows). */
  private patchDoc(id: string, key: string, value: unknown) {
    const document = this.circuitDoc;
    if (!document || !document.parts.some(part => part.id === id)) return;
    this.circuitDoc = { ...document, parts: document.parts.map(part => part.id === id ? { ...part, p: { ...(part.p ?? {}), [key]: value } } : part) };
  }

  /** Keep the timebase: when the engine covers less simulated time per real second than asked at the circuit's own
   *  step (a 2 ns step at 1 ms/s needs 500,000 steps a second), raise the live max step, at most to
   *  timebase / STEPS_PER_TIMEBASE; when it keeps up with time to spare, bring the step back toward the circuit's.
   *  Measured over TUNE_MS windows of wall time. Simulate (F5) never sees this: it is the live view's step only. */
  private tuneMaxStep(wallMs: number, simAdvanced: number, busyMs: number) {
    const engine = this.engine;
    if (this.quality === 'exact' || !this.circuitDoc || typeof engine.setDt !== 'function' || !(this.appliedDt > 0) || !(this.baseDt > 0)) return;
    this.tuneWallMs += wallMs; this.tuneSimTime += simAdvanced; this.tuneBusyMs += busyMs;
    if (this.tuneWallMs < TUNE_MS) return;
    const timebaseSpeed = this.speed;
    const coverage = this.tuneSimTime / (timebaseSpeed * this.tuneWallMs / 1000), cpuFraction = this.tuneBusyMs / this.tuneWallMs;
    this.tuneWallMs = 0; this.tuneSimTime = 0; this.tuneBusyMs = 0;
    const lowerDt = Math.min(this.baseDt, timebaseSpeed / STEPS_PER_TIMEBASE), upperDt = Math.max(lowerDt, timebaseSpeed / STEPS_PER_TIMEBASE);
    let nextDt = this.appliedDt;
    if (coverage < 0.9 && this.appliedDt < upperDt) nextDt = Math.min(upperDt, this.appliedDt * Math.min(8, Math.max(1.5, 1.2 / Math.max(coverage, 1e-3))));
    else if (coverage >= 0.98 && cpuFraction < 0.35 && this.appliedDt > lowerDt) nextDt = Math.max(lowerDt, this.appliedDt / 1.5);
    if (nextDt !== this.appliedDt && nextDt > 0) { engine.setDt(nextDt); this.appliedDt = nextDt; this.dtCapped = nextDt !== this.baseDt; }
  }

  private createWasmEngine(native = false): LiveEngine {
    const wasmEngine = new WasmEngine(native && this.nativeWasmModule ? this.nativeWasmModule : this.wasmModule);
    wasmEngine.lazy = true;
    if (native && this.nativeWasmModule) (wasmEngine as any).isNative = true;
    return wasmEngine;
  }

  private isNative(engine: LiveEngine): boolean { return !!(engine as any).isNative; }

  /** Run this circuit on the native engine: desktop app, the transport works, and the switch says so ('auto': heavy
   *  circuits only, NATIVE_PARTS). Same calls, same frames (bs_live), so the choice changes speed only. */
  private shouldUseNative(document: BscDoc): boolean {
    if (!this.nativeWasmModule || this.nativeBroken || this.nativeMode === 'off') return false;
    return this.nativeMode === 'on' || (AUTO_NATIVE && document.parts.length >= NATIVE_PARTS);
  }

  private afterTopology(document: BscDoc, sampler: SamplerSpec) {
    const pinOffsets = new Int32Array(document.parts.length + 1);
    for (let partIndex = 0; partIndex < document.parts.length; partIndex++) pinOffsets[partIndex + 1] = pinOffsets[partIndex] + document.parts[partIndex].pins.length;
    this.pinOffsets = pinOffsets;
    this.halted = !this.engine.runnable();
    this.setSampler(sampler);
    for (const debugMessage of this.mcuDebug.apply(this.engine, document)) this.postToUi(debugMessage, []);
  }

  private info(): CoreInfo {
    const frame = this.engine.frame();
    const engine = this.engine;
    const hasDigital = typeof engine.takeDigital === 'function' && (engine as any).hasDigital?.() !== false;
    const channels = hasDigital && typeof engine.digitalChannels === 'function' ? engine.digitalChannels() : [];
    return {
      v: this.version, engine: engine.name as 'js' | 'wasm', native: this.isNative(engine), runnable: engine.runnable(), dt: engine.dt(), pinOff: this.pinOffsets,
      netOfPoint: [...frame.netOfPoint], nNodes: frame.nodeV.length, channels: hasDigital && channels.length ? channels : null,
    };
  }

  /* ------------------------------------------------------------ sampling */
  private setSampler(samplerSpec: SamplerSpec) {
    this.samplerSpec = samplerSpec;
    const netByPoint = this.engine.frame().netOfPoint;
    const pointCount = samplerSpec.pts.length >> 1;
    this.netIds = new Int32Array(pointCount);
    for (let pointIndex = 0; pointIndex < pointCount; pointIndex++) { const netId = netByPoint.get(pkey(samplerSpec.pts[2 * pointIndex], samplerSpec.pts[2 * pointIndex + 1])); this.netIds[pointIndex] = netId === undefined ? -1 : netId; }
    this.partEntries = Uint32Array.from(samplerSpec.parts);
    // quantity probes read a part's readout after the currents (an engine entry with READOUT_ENTRY; the JS engine reads
    // its frame's extra by key)
    this.readouts = (samplerSpec.ro ?? []).map(readout => ({ id: this.circuitDoc?.parts[readout.part]?.id ?? '', key: readout.key }));
    if (this.engine instanceof WasmEngine) {
      const partEngineEntries = this.engine.engineParts(this.partEntries), readoutEngineEntries = this.engine.readoutEntries(samplerSpec.ro ?? []);
      this.enginePartEntries = new Uint32Array(partEngineEntries.length + readoutEngineEntries.length); this.enginePartEntries.set(partEngineEntries); this.enginePartEntries.set(readoutEngineEntries, partEngineEntries.length);
    } else this.enginePartEntries = new Uint32Array(0);
    this.rowStride = 1 + pointCount + samplerSpec.parts.length + this.readouts.length;
    this.rowCount = 0;
    this.peakReset();
    if (this.engine instanceof WasmEngine) this.engine.setSampler(this.netIds, this.enginePartEntries, 2 * this.sampleInterval);
    // nets on the logic analyzer: every step in the engine, so no edge between two rows is lost
    const logicSpecs = samplerSpec.logic ?? [], engine = this.engine;
    this.logicEnabled = engine instanceof WasmEngine && engine.canLogic() && logicSpecs.length > 0;
    if (engine instanceof WasmEngine && engine.canLogic()) engine.setLogic(Int32Array.from(logicSpecs, logic => (logic.pt >= 0 && logic.pt < pointCount ? this.netIds[logic.pt] : -1)), Float64Array.from(logicSpecs, logic => logic.thr));
    if (this.sampleRows.length < this.rowStride * 64) this.sampleRows = new Float64Array(this.rowStride * 64);
  }

  private peakReset() {
    const channelCount = this.rowStride - 1, peakState = this.peak;
    if (peakState.minimums.length !== channelCount) { peakState.minimums = new Float64Array(channelCount); peakState.maximums = new Float64Array(channelCount); peakState.minimumTimes = new Float64Array(channelCount); peakState.maximumTimes = new Float64Array(channelCount); }
    if (peakState.values.length < this.rowStride) peakState.values = new Float64Array(this.rowStride);
    peakState.intervalCount = 0; peakState.active = false;
  }
  /** Current values into peak.values ([t, channels...]). */
  private readNow() {
    const engine = this.engine, values = this.peak.values;
    if (engine instanceof WasmEngine) { engine.sample(this.netIds, this.enginePartEntries, values, 0); return; }
    const frame = engine.frame();
    values[0] = frame.t;
    for (let netIndex = 0; netIndex < this.netIds.length; netIndex++) values[1 + netIndex] = this.netIds[netIndex] >= 0 ? frame.nodeV[this.netIds[netIndex]] : NaN;
    for (let entryIndex = 0; entryIndex < this.partEntries.length; entryIndex++) { const packedEntry = this.partEntries[entryIndex], pinCurrents = frame.pinI[packedEntry & 0xFFFFFF]; values[1 + this.netIds.length + entryIndex] = pinCurrents ? pinCurrents[packedEntry >>> 24] ?? NaN : NaN; }
    this.readoutsInto(frame, values, 1 + this.netIds.length + this.partEntries.length);
  }
  /** The quantity probes' readouts of frame `frame` into `destination` from `rowOffset` (the JS engine's path). */
  private readoutsInto(frame: { extra?: Record<string, Record<string, number>> }, destination: Float64Array, rowOffset: number) {
    for (let readoutIndex = 0; readoutIndex < this.readouts.length; readoutIndex++) { const readout = this.readouts[readoutIndex], value = frame.extra?.[readout.id]?.[readout.key]; destination[rowOffset + readoutIndex] = typeof value === 'number' ? value : NaN; }
  }
  /** Peak detect: fold the current values into the open bin; a full bin (2 sample intervals) becomes two rows. */
  private accumulate() {
    this.readNow();
    const peakState = this.peak, values = peakState.values, channelCount = this.rowStride - 1, time = values[0];
    if (peakState.intervalCount === 0) {
      peakState.startTime = time;
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) { const value = values[1 + channelIndex]; peakState.minimums[channelIndex] = value; peakState.maximums[channelIndex] = value; peakState.minimumTimes[channelIndex] = time; peakState.maximumTimes[channelIndex] = time; }
    } else {
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
        const value = values[1 + channelIndex];
        if (value < peakState.minimums[channelIndex] || !(peakState.minimums[channelIndex] === peakState.minimums[channelIndex])) { peakState.minimums[channelIndex] = value; peakState.minimumTimes[channelIndex] = time; }
        if (value > peakState.maximums[channelIndex] || !(peakState.maximums[channelIndex] === peakState.maximums[channelIndex])) { peakState.maximums[channelIndex] = value; peakState.maximumTimes[channelIndex] = time; }
      }
    }
    peakState.intervalCount++;
    const binDuration = 2 * this.sampleInterval;
    if (time - peakState.startTime < binDuration) return;
    // two rows at the bin's first and last step: per channel the extreme that came first, then the other one. On a
    // slope those are the bin's ends, so the trace stays a slope (rows at 1/4 and 3/4 drew it as a staircase).
    for (let extremeIndex = 0; extremeIndex < 2; extremeIndex++) {
      const rowOffset = this.reserveRow();
      this.sampleRows[rowOffset] = extremeIndex ? time : peakState.startTime;
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
        const minimumFirst = peakState.minimumTimes[channelIndex] <= peakState.maximumTimes[channelIndex];
        this.sampleRows[rowOffset + 1 + channelIndex] = (extremeIndex === 0) === minimumFirst ? peakState.minimums[channelIndex] : peakState.maximums[channelIndex];
      }
      this.rowCount++;
    }
    this.frameDirty = true;
    peakState.intervalCount = 0;
  }
  /** Room for one more row; returns its offset. */
  private reserveRow(): number {
    const stride = this.rowStride;
    if ((this.rowCount + 1) * stride > this.sampleRows.length) {
      if (this.rowCount >= MAX_ROWS) {
        const halfCount = this.rowCount >> 1;
        for (let thinningIndex = 0; thinningIndex < halfCount; thinningIndex++) this.sampleRows.copyWithin(thinningIndex * stride, (2 * thinningIndex + 1) * stride, (2 * thinningIndex + 2) * stride);
        this.rowCount = halfCount;
      } else {
        const grownRows = new Float64Array(this.sampleRows.length * 2);
        grownRows.set(this.sampleRows.subarray(0, this.rowCount * stride));
        this.sampleRows = grownRows;
      }
    }
    return this.rowCount * stride;
  }

  /** The rows the engine took itself since the last call. */
  private pullSamples() {
    const engine = this.engine;
    if (!(engine instanceof WasmEngine) || !engine.canSample()) return;
    const stride = this.rowStride, sampledLength = engine.sampledLen();
    if (!sampledLength) return;
    const addedRowCount = Math.floor(sampledLength / stride);
    // a row at a time for the room: thinning when nobody reads works as for every other row
    let requiredLength = (this.rowCount + addedRowCount) * stride;
    if (requiredLength > this.sampleRows.length) {
      if (this.rowCount + addedRowCount > MAX_ROWS && this.rowCount >= 2) {
        const halfCount = this.rowCount >> 1;
        for (let thinningIndex = 0; thinningIndex < halfCount; thinningIndex++) this.sampleRows.copyWithin(thinningIndex * stride, (2 * thinningIndex + 1) * stride, (2 * thinningIndex + 2) * stride);
        this.rowCount = halfCount;
        requiredLength = (this.rowCount + addedRowCount) * stride;
      }
      if (requiredLength > this.sampleRows.length) {
        const grownRows = new Float64Array(Math.max(requiredLength, this.sampleRows.length * 2));
        grownRows.set(this.sampleRows.subarray(0, this.rowCount * stride));
        this.sampleRows = grownRows;
      }
    }
    const copiedLength = engine.takeSamples(this.sampleRows.subarray(this.rowCount * stride, this.rowCount * stride + addedRowCount * stride));
    this.rowCount += Math.floor(copiedLength / stride);
    if (copiedLength) this.frameDirty = true;
  }

  /** One row of samples at the current engine time. */
  private record() {
    this.pullSamples();
    this.roomForRow();
    const rowOffset = this.rowCount * this.rowStride;
    const engine = this.engine;
    if (engine instanceof WasmEngine) engine.sample(this.netIds, this.enginePartEntries, this.sampleRows, rowOffset);
    else {
      const frame = engine.frame();
      this.sampleRows[rowOffset] = frame.t;
      for (let netIndex = 0; netIndex < this.netIds.length; netIndex++) this.sampleRows[rowOffset + 1 + netIndex] = this.netIds[netIndex] >= 0 ? frame.nodeV[this.netIds[netIndex]] : NaN;
      for (let entryIndex = 0; entryIndex < this.partEntries.length; entryIndex++) { const packedEntry = this.partEntries[entryIndex], pinCurrents = frame.pinI[packedEntry & 0xFFFFFF]; this.sampleRows[rowOffset + 1 + this.netIds.length + entryIndex] = pinCurrents ? pinCurrents[packedEntry >>> 24] ?? NaN : NaN; }
      this.readoutsInto(frame, this.sampleRows, rowOffset + 1 + this.netIds.length + this.partEntries.length);
    }
    this.rowCount++;
    this.frameDirty = true;
  }

  /** Room in rows for one more row (thinning when nobody reads, as for every other row). */
  private roomForRow() {
    const stride = this.rowStride;
    if ((this.rowCount + 1) * stride > this.sampleRows.length) {
      if (this.rowCount >= MAX_ROWS) {
        // nobody is reading (UI not drawing): keep every other row
        const halfCount = this.rowCount >> 1;
        for (let thinningIndex = 0; thinningIndex < halfCount; thinningIndex++) this.sampleRows.copyWithin(thinningIndex * stride, (2 * thinningIndex + 1) * stride, (2 * thinningIndex + 2) * stride);
        this.rowCount = halfCount;
      } else {
        const grownRows = new Float64Array(this.sampleRows.length * 2);
        grownRows.set(this.sampleRows.subarray(0, this.rowCount * stride));
        this.sampleRows = grownRows;
      }
    }
  }

  /** The native engine: one slice of the loop below in one call to the app (runSlice), the same advance calls in the
   *  same chunks as the WASM path, so the same steps, rows and frames; it saves the round trips (one per advance, one
   *  per playhead copy, one per frame shown). The rows come from the engine's sampler (probes) or, with none, as one
   *  time-only row per chunk like record(); the playhead copies within the page's budget. */
  private nativeSlice(engine: WasmEngine, engineDt: number): { covered: number; busy: boolean } {
    const now = performance.now();
    if (now - this.snapshotWindowStart > 1000) { this.snapshotWindowStart = now; this.snapshotCopyMs = 0; }
    const snapshotsAllowed = !!this.circuitDoc && (this.energyEnabled || this.snapshotCopyMs <= SNAP_BUDGET_MS);
    const timeOnlyRows = this.rowStride <= 1;
    const chunkDuration = timeOnlyRows ? Math.max(this.sampleInterval, engineDt) : Math.max(this.snapshotInterval, engineDt);
    // the frame to show always comes with the slice: the UI's ack posts the next frame outside this loop, and a frame
    // call of its own is a whole round trip (about 5 ms in the real exe, against 0.03 ms of engine work)
    const report = engine.runSlice({ acc: this.pendingSimTime, chunk: chunkDuration, maxMs: SLICE_MS, snapSim: this.snapshotSimTime, snapHalf: this.snapshotInterval / 2, maxSnaps: snapshotsAllowed ? NATIVE_MAX_SNAPS : 0, frame: true, tRows: timeOnlyRows });
    this.stepCount += report.steps; this.wallTimeMs += report.wallMs; this.simAdvanced += report.simTime;
    this.pendingSimTime -= report.simTime;
    if (report.diags.length) this.diags.push(...report.diags);
    if (report.steps || report.simTime > 0) {
      this.pullSamples();
      for (let rowIndex = 0; rowIndex < report.trows.length; rowIndex++) { this.roomForRow(); this.sampleRows[this.rowCount * this.rowStride] = report.trows[rowIndex]; this.rowCount++; this.frameDirty = true; }
      this.snapshotSimTime = report.snapSim;
      const snapshotBatch = report.snaps, recordLength = 1 + snapshotBatch.nv + snapshotBatch.np, pinCount = this.pinOffsets[this.pinOffsets.length - 1];
      if (snapshotBatch.n) {
        const copyStart = performance.now();
        if (this.snapshotPinCurrents.length !== pinCount) this.snapshotPinCurrents = new Float64Array(pinCount);
        if (this.snapshotNodeVoltages.length !== snapshotBatch.nv) this.snapshotNodeVoltages = new Float64Array(snapshotBatch.nv);
        for (let snapshotIndex = 0; snapshotIndex < snapshotBatch.n; snapshotIndex++) {
          const recordOffset = snapshotIndex * recordLength;
          this.snapshotNodeVoltages.set(snapshotBatch.data.subarray(recordOffset + 1, recordOffset + 1 + snapshotBatch.nv));
          engine.mapPins(snapshotBatch.data, snapshotBatch.offs, this.snapshotPinCurrents, this.pinOffsets, recordOffset + 1 + snapshotBatch.nv);
          if (this.snapshotCopyMs <= SNAP_BUDGET_MS) this.playheadSnaps.push(snapshotBatch.data[recordOffset], this.snapshotNodeVoltages, this.snapshotPinCurrents);
          if (this.energyEnabled) this.energySnaps.push(snapshotBatch.data[recordOffset], this.snapshotNodeVoltages, this.snapshotPinCurrents);
        }
        this.snapshotCopyMs += performance.now() - copyStart;
      }
    }
    if (report.halted) {
      this.halted = true;
      if (nativeStats.ioErrors) this.nativeBroken = true;
    }
    return { covered: report.simTime, busy: report.busy };
  }

  /* ------------------------------------------------------------ the native engine's own run */
  /** The native engine runs the loop itself: desktop, the switch on, and nothing that needs the page between two
   *  chunks (an armed MCU debugger polls after each, a Step across a wait runs as fast as it goes). */
  private autoFits(fast: boolean): boolean {
    const engine = this.engine;
    return this.nativeAutoEnabled && !fast && !this.mcuDebug.armed.size && !this.mcuDebug.halted && this.isNative(engine) && engine instanceof WasmEngine && engine.canAuto() && (this.rowStride <= 1 || engine.canSample());
  }

  /** The run's settings, as the page's own loop would chunk it (loopOnce, the engine taking the rows). */
  private autoCfg() {
    const timeOnlyRows = this.rowStride <= 1, now = performance.now();
    if (now - this.snapshotWindowStart > 1000) { this.snapshotWindowStart = now; this.snapshotCopyMs = 0; }
    const snapshotsAllowed = !!this.circuitDoc && (this.energyEnabled || this.snapshotCopyMs <= SNAP_BUDGET_MS);
    return { speed: this.speed, chunk: timeOnlyRows ? this.sampleInterval : this.snapshotInterval, snapHalf: this.snapshotInterval / 2, maxSnaps: snapshotsAllowed ? NATIVE_MAX_SNAPS : 0, tRows: timeOnlyRows, snapSim: this.snapshotSimTime };
  }

  /** Start the run or change its settings, and fetch what it did when the last fetch has been shown. */
  private autoStep(now: number, stale: boolean) {
    const engine = this.engine as WasmEngine;
    const config = this.autoCfg();
    const configKey = `${config.speed}|${config.chunk}|${config.snapHalf}|${config.maxSnaps}|${config.tRows}`;
    if (!this.autoRunning || configKey !== this.autoConfigKey) {
      try { engine.autoGo(config); } catch (error) {
        // the app did not take it: halt with the error (the next load or edit runs on WASM when the app is gone)
        console.error('native live engine:', error);
        this.autoRunning = false; this.halted = true; this.frameDirty = true;
        this.diags.push(...toDiags(error));
        if (nativeStats.ioErrors) this.nativeBroken = true;
        return;
      }
      if (!this.autoRunning) this.autoLastTime = now;
      this.autoRunning = true; this.autoConfigKey = configKey;
    }
    // one fetch at a time, none while a command waits for it, none while the UI is not drawing (the run then stops
    // by itself after STALE_MS) and none before the last one was posted
    if (this.autoPullPromise || this.autoPullWaiters || stale || this.frameDirty) return;
    this.autoPullPromise = engine.autoPullAsync().then(report => {
      this.autoPullPromise = null;
      try { this.autoTake(engine, report); } catch (error) { console.error('native live engine:', error); this.halted = true; this.autoRunning = false; }
      this.loop();
    });
  }

  /** Stop the run and take what it did up to there (the engine then stands where the page knows it). */
  private autoHalt() {
    const engine = this.engine;
    this.autoRunning = false;
    if (!(engine instanceof WasmEngine) || !this.isNative(engine)) return;
    this.autoTake(engine, engine.autoPull(true));
  }

  /** What the run did: the same bookkeeping as the page's own loop (steps, rows, playhead copies, timebase tuning). */
  private autoTake(engine: WasmEngine, report: AutoReport) {
    if (engine !== this.engine) return;
    const now = performance.now();
    const wallMs = Math.max(0, now - this.autoLastTime);
    this.autoLastTime = now;
    this.stepCount += report.steps; this.wallTimeMs += report.wallMs; this.simAdvanced += report.simTime;
    if (report.diags.length) this.diags.push(...report.diags);
    if (report.lag) this.lagging = true;
    if (report.steps || report.simTime > 0) {
      this.pullSamples();
      for (let rowIndex = 0; rowIndex < report.trows.length; rowIndex++) { this.roomForRow(); this.sampleRows[this.rowCount * this.rowStride] = report.trows[rowIndex]; this.rowCount++; }
      this.snapshotSimTime = report.snapSim;
      const snapshotBatch = report.snaps, recordLength = 1 + snapshotBatch.nv + snapshotBatch.np, pinCount = this.pinOffsets[this.pinOffsets.length - 1];
      if (snapshotBatch.n) {
        const copyStart = performance.now();
        if (now - this.snapshotWindowStart > 1000) { this.snapshotWindowStart = now; this.snapshotCopyMs = 0; }
        if (this.snapshotPinCurrents.length !== pinCount) this.snapshotPinCurrents = new Float64Array(pinCount);
        if (this.snapshotNodeVoltages.length !== snapshotBatch.nv) this.snapshotNodeVoltages = new Float64Array(snapshotBatch.nv);
        for (let snapshotIndex = 0; snapshotIndex < snapshotBatch.n; snapshotIndex++) {
          const recordOffset = snapshotIndex * recordLength;
          this.snapshotNodeVoltages.set(snapshotBatch.data.subarray(recordOffset + 1, recordOffset + 1 + snapshotBatch.nv));
          engine.mapPins(snapshotBatch.data, snapshotBatch.offs, this.snapshotPinCurrents, this.pinOffsets, recordOffset + 1 + snapshotBatch.nv);
          if (this.snapshotCopyMs <= SNAP_BUDGET_MS) this.playheadSnaps.push(snapshotBatch.data[recordOffset], this.snapshotNodeVoltages, this.snapshotPinCurrents);
          if (this.energyEnabled) this.energySnaps.push(snapshotBatch.data[recordOffset], this.snapshotNodeVoltages, this.snapshotPinCurrents);
        }
        this.snapshotCopyMs += performance.now() - copyStart;
      }
    }
    this.drain();
    this.frameDirty = true;
    if (report.halted) {
      this.halted = true;
      this.autoRunning = false;
      if (nativeStats.ioErrors) this.nativeBroken = true;
    } else if (!report.on) this.autoRunning = false;
    else this.tuneMaxStep(wallMs, report.simTime, report.wallMs);
  }

  /** Digital edges and console lines since the last call. */
  private drain() {
    const engine = this.engine;
    if (typeof engine.takeDigital === 'function') {
      try {
        const digitalData = engine.takeDigital();
        for (let edgeIndex = 0; edgeIndex < digitalData.t.length; edgeIndex++) { this.digitalEdges.t.push(digitalData.t[edgeIndex]); this.digitalEdges.ch.push(digitalData.ch[edgeIndex]); this.digitalEdges.value.push(digitalData.value[edgeIndex]); }
      } catch { /* engine without digital channels */ }
    }
    if (typeof engine.takeLogs === 'function') {
      try { const logLines = engine.takeLogs(); if (logLines.length) { this.logs.push(...logLines); if (this.logs.length > 4000) this.logs.splice(0, this.logs.length - 4000); } } catch (error) { console.error('takeLogs failed', error); }
    }
  }

  private resetFrameAccumulators() {
    this.rowCount = 0;
    this.digitalEdges = { t: [], ch: [], value: [] };
    this.logs = [];
    this.diags = [];
    this.stepCount = 0; this.wallTimeMs = 0; this.simAdvanced = 0; this.lagging = false;
  }

  /* ------------------------------------------------------------ frames */
  private borrowBuffer(valueCount: number): Float64Array {
    const byteCount = valueCount * 8;
    const poolIndex = this.bufferPool.findIndex(buffer => buffer.byteLength === byteCount);
    if (poolIndex >= 0) return new Float64Array(this.bufferPool.splice(poolIndex, 1)[0]);
    return new Float64Array(valueCount);
  }

  /** Store the whole frame for the paused playhead: at the scope's sample spacing, within the time budget. */
  private storeSnapshot(advancedSimTime: number, force = false) {
    this.snapshotSimTime += advancedSimTime;
    if (!this.circuitDoc || (!force && this.snapshotSimTime < this.snapshotInterval / 2)) return;
    const now = performance.now();
    if (now - this.snapshotWindowStart > 1000) { this.snapshotWindowStart = now; this.snapshotCopyMs = 0; }
    if (!force && !this.energyEnabled && this.snapshotCopyMs > SNAP_BUDGET_MS) return;
    this.snapshotSimTime = 0;
    const engine = this.engine, pinCount = this.pinOffsets[this.pinOffsets.length - 1];
    if (this.snapshotPinCurrents.length !== pinCount) this.snapshotPinCurrents = new Float64Array(pinCount);
    let time: number;
    if (engine instanceof WasmEngine) {
      const report = engine.fillFrame(nodeCount => { if (this.snapshotNodeVoltages.length !== nodeCount) this.snapshotNodeVoltages = new Float64Array(nodeCount); return this.snapshotNodeVoltages; }, this.snapshotPinCurrents, this.pinOffsets);
      time = report.t;
    } else {
      const frame = engine.frame();
      time = frame.t;
      if (this.snapshotNodeVoltages.length !== frame.nodeV.length) this.snapshotNodeVoltages = new Float64Array(frame.nodeV.length);
      this.snapshotNodeVoltages.set(frame.nodeV);
      const parts = this.circuitDoc.parts;
      for (let partIndex = 0; partIndex < parts.length; partIndex++) {
        const partPinCurrents = frame.pinI[partIndex], startOffset = this.pinOffsets[partIndex], endOffset = this.pinOffsets[partIndex + 1];
        for (let pinOffset = 0; pinOffset < endOffset - startOffset; pinOffset++) this.snapshotPinCurrents[startOffset + pinOffset] = partPinCurrents ? partPinCurrents[pinOffset] ?? 0 : 0;
      }
    }
    if (this.snapshotCopyMs <= SNAP_BUDGET_MS || force) this.playheadSnaps.push(time, this.snapshotNodeVoltages, this.snapshotPinCurrents);
    if (this.energyEnabled) this.energySnaps.push(time, this.snapshotNodeVoltages, this.snapshotPinCurrents);
    this.snapshotCopyMs += performance.now() - now;
  }

  private postFrame(force: boolean, reply?: number) {
    const engine = this.engine;
    const pinCount = this.pinOffsets[this.pinOffsets.length - 1];
    let time: number, engineDt: number, iterationCount: number, nodeVoltages: Float64Array, pinCurrents: Float64Array;
    let extra: Record<string, Record<string, number>> | null = null;
    if (engine instanceof WasmEngine) {
      pinCurrents = this.borrowBuffer(pinCount);
      const report = engine.fillFrame(nodeCount => this.borrowBuffer(nodeCount), pinCurrents, this.pinOffsets);
      time = report.t; engineDt = report.dt; iterationCount = report.iters; nodeVoltages = report.nodeV; extra = report.extra;
    } else {
      const frame = engine.frame();
      time = frame.t; engineDt = engine.dt(); iterationCount = (engine as any).iters ?? 0;
      nodeVoltages = this.borrowBuffer(frame.nodeV.length);
      for (let nodeIndex = 0; nodeIndex < nodeVoltages.length; nodeIndex++) nodeVoltages[nodeIndex] = frame.nodeV[nodeIndex];
      pinCurrents = this.borrowBuffer(pinCount);
      const parts = this.circuitDoc ? this.circuitDoc.parts : [];
      for (let partIndex = 0; partIndex < parts.length; partIndex++) {
        const partPinCurrents = frame.pinI[partIndex], startOffset = this.pinOffsets[partIndex], endOffset = this.pinOffsets[partIndex + 1];
        for (let pinOffset = 0; pinOffset < endOffset - startOffset; pinOffset++) pinCurrents[startOffset + pinOffset] = partPinCurrents ? partPinCurrents[pinOffset] ?? 0 : 0;
      }
      extra = frame.extra && Object.keys(frame.extra).length ? frame.extra : null;
    }
    const rows = this.sampleRows.slice(0, this.rowCount * this.rowStride);
    const logicEdges = this.logicEnabled && engine instanceof WasmEngine ? engine.takeLogic() : null;
    const frameMessage: FrameMsg = {
      t: 'frame', v: this.version, reply, force, time, dt: engineDt, iters: iterationCount, nodeV: nodeVoltages, pinI: pinCurrents, extra,
      sv: this.samplerSpec.sv, stride: this.rowStride, nRows: this.rowCount, rows,
      dig: this.digitalEdges.t.length ? this.digitalEdges : null, ldig: logicEdges, logs: this.logs, diags: this.diags,
      halted: this.halted || !engine.runnable(), steps: this.stepCount, wallMs: this.wallTimeMs, simAdv: this.simAdvanced, lag: this.lagging,
      maxDt: this.dtCapped ? this.appliedDt : 0, baseDt: this.baseDt > 0 ? this.baseDt : 0,
      simplified: this.heldSources, simplifyAbove: this.fastFrequencyLimit,
    };
    this.resetFrameAccumulators();
    this.frameDirty = false;
    this.frameAcked = false;
    this.lastPostTime = performance.now();
    this.postToUi(frameMessage, [nodeVoltages.buffer, pinCurrents.buffer, rows.buffer]);
  }

  /* ------------------------------------------------------------ loop */
  private kick() {
    if ((!this.running && this.mcuDebug.fast === null) || this.scheduleMode === 'now') return;
    if (this.scheduleTimer) { clearTimeout(this.scheduleTimer); this.scheduleTimer = null; }
    this.schedule(true);
  }
  private schedule(immediate: boolean) {
    if (immediate && this.chan) { this.scheduleMode = 'now'; this.chan.port2.postMessage(0); return; }
    this.scheduleMode = 'timer';
    this.scheduleTimer = setTimeout(() => { this.scheduleTimer = null; this.loop(); }, immediate ? 0 : IDLE_MS);
  }

  private loop() {
    try { this.loopOnce(); } catch (error) {
      // halt with the error rather than stopping silently (in the worker it would take the whole engine down)
      console.error('live engine:', error);
      this.halted = true;
      this.diags.push({ severity: 'error', code: 'E_ENGINE', message: `The live engine failed: ${error instanceof Error ? error.message : String(error)}`, fix: 'Restart the simulation; report it if it happens again.', parts: [], at: [], time: null, source: 'wasm' });
      try { this.postFrame(true); } catch { /* nothing left to show */ }
    }
  }

  private loopOnce() {
    this.scheduleMode = 'none';
    const nowTime = performance.now();
    const wallDeltaSec = Math.min(0.1, Math.max(0, (nowTime - this.lastLoopTime) / 1000));
    this.lastLoopTime = nowTime;
    const uiStale = !this.frameAcked && nowTime - this.lastAckTime > STALE_MS;
    let sliceExhausted = false;
    // Step across a wait runs the circuit as fast as it goes to the next statement, whatever the timebase
    const debugFast = this.mcuDebug.fast !== null;
    // Play while a program holds the circuit: it carries on first (unless the same instant stops one again)
    if (this.running && this.mcuDebug.halted && !this.mcuDebug.resume(this.engine, debugMessage => this.postToUi(debugMessage, []))) this.running = false;
    // the native engine runs the loop on its own thread: the page only fetches what it did, once per screen frame;
    // while a fetch is on its way nothing else calls the app (the replies keep the engine's order)
    if (this.autoPullPromise) {
      if (this.frameDirty && (this.frameAcked || nowTime - this.lastPostTime > 250)) this.postFrame(false);
      this.schedule(false);
      return;
    }
    const shouldAdvance = (this.running || debugFast) && !this.halted && this.engine.runnable();
    if (shouldAdvance && this.autoFits(debugFast)) {
      this.autoStep(nowTime, uiStale);
      if (this.frameDirty && (this.frameAcked || nowTime - this.lastPostTime > 250)) this.postFrame(false);
      if (!this.halted) this.schedule(false);
      return;
    }
    if (this.autoRunning) this.autoHalt();
    if ((this.running || debugFast) && !this.halted && this.engine.runnable() && (!uiStale || debugFast)) {
      const timebaseSpeed = this.speed;
      if (debugFast) this.pendingSimTime = Infinity; else this.pendingSimTime += timebaseSpeed * wallDeltaSec;
      const engine = this.engine, engineDt = engine.dt();
      const sliceStart = performance.now();
      let coveredSimTime = 0;
      // the native engine: the whole slice in one call (never while a debugger may stop a program, or a Step runs)
      if (this.nativeSliceEnabled && !debugFast && !this.mcuDebug.armed.size && this.isNative(engine) && engine instanceof WasmEngine && engine.canRunSlice() && (this.rowStride <= 1 || engine.canSample())) {
        const sliceReport = this.nativeSlice(engine, engineDt);
        coveredSimTime = sliceReport.covered; sliceExhausted = sliceReport.busy;
      } else while (this.pendingSimTime > 0) {
        const remainingSliceMs = SLICE_MS - (performance.now() - sliceStart);
        if (remainingSliceMs <= 0.25) { sliceExhausted = true; break; }
        // the engine takes the rows itself: it only comes back for the playhead's frame copies
        const engineTakesRows = engine instanceof WasmEngine && engine.canSample() && this.rowStride > 1;
        // else several engine steps per sample interval: step finely and peak-detect, or one advance per sample
        const peakDetect = !engineTakesRows && this.sampleInterval > 2 * engineDt && this.rowStride > 1;
        if (peakDetect !== this.peak.active) { this.peak.intervalCount = 0; this.peak.active = peakDetect; }
        let requestedSimTime = engineTakesRows ? Math.min(this.pendingSimTime, Math.max(this.snapshotInterval, engineDt)) : peakDetect ? Math.min(this.pendingSimTime, Math.max(engineDt, this.sampleInterval / 4)) : Math.min(this.pendingSimTime, Math.max(this.sampleInterval, engineDt));
        // native: bigger calls (the engine still takes every row), but never while a debugger may stop the program
        if (engineTakesRows && this.isNative(engine) && !this.mcuDebug.armed.size) {
          const microsecondsPerStep = nativeStats.steps > 50 ? (nativeStats.advMs * 1000) / nativeStats.steps : 50;
          requestedSimTime = Math.min(this.pendingSimTime, Math.max(requestedSimTime, engineDt * Math.max(1, Math.floor((NATIVE_CALL_MS * 1000) / Math.max(1, microsecondsPerStep)))));
        }
        const report = engine.advance(requestedSimTime, remainingSliceMs);
        this.stepCount += report.steps; this.wallTimeMs += report.wallMs; this.simAdvanced += report.simTime;
        this.pendingSimTime -= report.simTime; coveredSimTime += report.simTime;
        if (report.diags.length) this.diags.push(...report.diags);
        if (report.steps || report.simTime > 0) { if (engineTakesRows) this.pullSamples(); else if (peakDetect) this.accumulate(); else this.record(); this.storeSnapshot(report.simTime); }
        if (report.halted) {
          this.halted = true;
          // the app stopped answering: the next load or edit runs on WASM
          if (this.isNative(engine) && nativeStats.ioErrors) this.nativeBroken = true;
          break;
        }
        // a program stopped at a breakpoint or a step: the live view holds at that instant
        if (this.mcuDebug.armed.size) { const debugMessage = this.mcuDebug.poll(engine); if (debugMessage) { this.postToUi(debugMessage, []); if (debugMessage.halt) this.running = false; break; } }
        if (report.simTime <= 0) break;
      }
      this.drain();
      // more than 0.1 s of wall time behind: drop the backlog (and say so) instead of spiralling
      if (debugFast) this.pendingSimTime = 0;
      else if (this.pendingSimTime > timebaseSpeed * 0.1) { this.pendingSimTime = 0; this.lagging = true; }
      if (!debugFast) this.tuneMaxStep(wallDeltaSec * 1000, coveredSimTime, performance.now() - sliceStart);
      this.frameDirty = true;
    } else if (this.running) this.drain();
    // one frame per UI animation frame (the UI acks each); if acks stop (UI busy), still deliver samples every 250 ms
    if (this.frameDirty && (this.frameAcked || nowTime - this.lastPostTime > 250)) this.postFrame(false);
    if ((!this.running && this.mcuDebug.fast === null) || this.halted) return;
    if (uiStale && this.mcuDebug.fast === null) { this.schedule(false); return; }
    this.schedule(sliceExhausted);
  }
}
