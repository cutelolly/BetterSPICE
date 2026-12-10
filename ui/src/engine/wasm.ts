// WasmEngine: adapter over the Rust engine compiled with wasm-bindgen (crates/bs-wasm -> ui/src/engine/wasm/pkg,
// built by scripts/build-wasm.ps1 with --target web). API (AG2, crates/bs-wasm/src/lib.rs):
//   new Engine(json)            throws EngineError { message, diags }
//   advance(simSec, maxSteps)   -> { steps, rejected, t, advanced, budget_hit, wall_ms, diags, stopped }
//   frame()                     -> { t, dt, iters, nodeV, pinI (per part), pinIFlat, pinOffsets, power, state, netOfPoint }
//   netOfPoint()                -> { "x,y": net }   (changes only on edit)
//   partIds()                   -> engine part order (order of pinOffsets)
//   setParam(id, key, number)   throws EngineError;  edit(json) throws EngineError;  diags() -> Diag[]
// Every error becomes a Diag with the exact engine message; nothing is swallowed.
import { bypassOf } from '../editor/bypass';
import type { AdvanceReport, BscDoc, Diag, Frame, LiveEngine, Pt } from './types';
import type { DbgCmd, DbgState } from './mcuDebugTypes';

// import.meta.glob returns {} when the pkg folder does not exist, so the build never breaks.
const PKG = import.meta.glob('./wasm/pkg/*.js');
const moduleEntryKey = () => Object.keys(PKG).find(entryPath => !entryPath.endsWith('_bg.js') && !entryPath.endsWith('.d.js'));

/** A sampler entry with this bit reads a part's readout (bs-engine types.rs READOUT_ENTRY): index | bit | slot << 24. */
export const READOUT_ENTRY = 1 << 23;

export function wasmAvailable(): boolean { return !!moduleEntryKey(); }

function engineDiag(message: string, code = 'E_ENGINE', time: number | null = null): Diag {
  return { severity: 'error', code, message, fix: 'See the message; report it if it looks like an engine bug.', parts: [], at: [], time, source: 'wasm' };
}

export function asDiag(rawDiagnostic: any): Diag {
  const severity = String(rawDiagnostic?.severity || 'error').toLowerCase() === 'warning' ? 'warning' : 'error';
  return {
    severity, code: String(rawDiagnostic?.code || 'E_ENGINE'), message: String(rawDiagnostic?.message ?? rawDiagnostic?.msg ?? JSON.stringify(rawDiagnostic)), fix: String(rawDiagnostic?.fix || ''),
    parts: Array.isArray(rawDiagnostic?.parts) ? rawDiagnostic.parts.map(String) : [], at: Array.isArray(rawDiagnostic?.at) ? (rawDiagnostic.at as Pt[]) : [],
    time: typeof rawDiagnostic?.time === 'number' ? rawDiagnostic.time : null, source: 'wasm',
  };
}

/** Turn a thrown value (EngineError with .diags, Error, JSON string, Diag object/array) into Diags. */
export function toDiags(thrown: unknown): Diag[] {
  const errorObject = thrown as any;
  if (errorObject && Array.isArray(errorObject.diags) && errorObject.diags.length) return errorObject.diags.map(asDiag);
  let normalized: any = thrown;
  if (normalized instanceof Error) normalized = normalized.message;
  if (typeof normalized === 'string') {
    const text = normalized.trim();
    if (text.startsWith('[') || text.startsWith('{')) { try { normalized = JSON.parse(text); } catch { return [engineDiag(text)]; } } else return [engineDiag(text)];
  }
  if (Array.isArray(normalized)) return normalized.map(asDiag);
  if (normalized && typeof normalized === 'object') {
    if (Array.isArray(normalized.diags)) return normalized.diags.map(asDiag);
    if (normalized.code || normalized.message) return [asDiag(normalized)];
  }
  return [engineDiag(String(thrown))];
}

/** Engine capability list from the WASM pkg: type -> variants with real physics ([] = every variant). null until loaded / when the pkg has no capabilities(). */
export let engineCaps: Record<string, string[]> | null = null;
const capabilityCallbacks = new Set<(capabilities: Record<string, string[]>) => void>();
export function onEngineCaps(callback: (capabilities: Record<string, string[]>) => void): () => void { if (engineCaps) callback(engineCaps); capabilityCallbacks.add(callback); return () => capabilityCallbacks.delete(callback); }
/** True when the engine simulates this type / variant (true while the capability list is unknown). */
export function engineSimulates(type: string, variant?: string): boolean {
  if (!engineCaps) return true;
  const variants = engineCaps[type];
  if (!variants) return false;
  return !variants.length || !variant || variant === 'default' || variants.includes(variant);
}

/** Parts named by load errors that say the engine has no model for their type / variant (symbol-only parts). */
const UNSUPPORTED = /does not (support|simulate)|is unknown|not supported|no (simulation )?model for (type|variant)/i;
function unsupportedParts(doc: BscDoc, diags: Diag[]): Map<string, string> {
  const messageByPartId = new Map<string, string>();
  const partIds = new Set(doc.parts.map(part => part.id));
  for (const diagnostic of diags) {
    if (diagnostic.severity !== 'error' || !/^E_(MODEL|PARAM)$/.test(diagnostic.code) || !UNSUPPORTED.test(diagnostic.message)) continue;
    const namedPartIds = diagnostic.parts.length ? diagnostic.parts : [/^(?:WASM engine: )?([A-Za-z_][\w.]*)\b/.exec(diagnostic.message)?.[1] ?? ''];
    for (const partId of namedPartIds) if (partIds.has(partId)) messageByPartId.set(partId, diagnostic.message);
  }
  return messageByPartId;
}

let moduleLoadPromise: Promise<any> | null = null;
let loadedWasmModule: any = null;
const probeCache = new Map<string, boolean>();
/** Does the loaded WASM engine simulate this part? Loads a one-part circuit and checks for an "unsupported type /
 *  variant" error (the capability list does not name every type yet). null while the engine is not loaded. */
export function probeSimulates(type: string, variant: string | undefined, pins: Pt[], parameters: Record<string, unknown> = {}): boolean | null {
  const cacheKey = type + '|' + (variant ?? '');
  const cachedResult = probeCache.get(cacheKey);
  if (cachedResult !== undefined) return cachedResult;
  if (!loadedWasmModule) return null;
  if (engineCaps && engineCaps[type] && engineSimulates(type, variant)) { probeCache.set(cacheKey, true); return true; }
  const probeDoc = { bsc: 1, name: 'probe', sim: { dt: 1e-6, speed: 1e-3, vRange: 10 }, parts: [{ id: 'X1', type, ...(variant ? { variant } : {}), pins, p: parameters }, { id: 'GND1', type: 'gnd', pins: [pins[0] ?? [0, 0]] }], wires: [], labels: [], probes: [] };
  let simulates = true;
  try { const engine = new loadedWasmModule.Engine(JSON.stringify(probeDoc)); try { engine.free?.(); } catch { /* freed */ } }
  catch (error) { simulates = !toDiags(error).some(diagnostic => diagnostic.severity === 'error' && /^E_(MODEL|PARAM)$/.test(diagnostic.code) && UNSUPPORTED.test(diagnostic.message)); }
  probeCache.set(cacheKey, simulates);
  return simulates;
}
/** Why the engine refuses `value` for this key of this part (its parameter ranges, bs-engine params.rs), in the engine's
 *  words ("allowed > 0"), so a field can refuse it instead of the whole circuit stopping on an error; null when it
 *  takes it, and while the engine is not loaded. */
export function paramRefusal(part: { type: string; variant?: string; pins?: Pt[]; p?: Record<string, unknown> }, key: string, value: number): string | null {
  if (typeof loadedWasmModule?.validate !== 'function') return null;
  const probeDoc = { bsc: 1, name: 'probe', sim: { dt: 1e-6, speed: 1e-3, vRange: 10 }, parts: [{ id: 'X1', type: part.type, ...(part.variant ? { variant: part.variant } : {}), pins: part.pins ?? [], p: { ...part.p, [key]: value } }], wires: [], labels: [], probes: [] };
  try {
    const validationResult = loadedWasmModule.validate(JSON.stringify(probeDoc));
    const parameterDiagnostic = (Array.isArray(validationResult) ? validationResult.map(asDiag) : []).find((diagnostic: Diag) => diagnostic.code === 'E_PARAM' && diagnostic.message.includes(` parameter ${key} = `));
    // "... is out of range. Allowed values: > 0." -> "allowed > 0"
    const allowedMatch = parameterDiagnostic ? /allowed(?: values:)? (.*?)\.?$/i.exec(parameterDiagnostic.message) : null;
    return parameterDiagnostic ? (allowedMatch ? `allowed ${allowedMatch[1]}` : parameterDiagnostic.message) : null;
  } catch { return null; }
}

export async function loadWasmModule(): Promise<any> {
  if (!moduleLoadPromise) {
    const entryPath = moduleEntryKey();
    if (!entryPath) throw new Error('WASM package not found in ui/src/engine/wasm/pkg');
    moduleLoadPromise = (async () => {
      const wasmModule: any = await PKG[entryPath]();
      // the single-file export carries the engine inside the page: __bsWasm hands over its bytes (src/viewer/single.ts)
      if (typeof wasmModule.default === 'function') { const embeddedWasmBytesPromise = (globalThis as { __bsWasm?: () => Promise<Uint8Array> }).__bsWasm?.(); await (embeddedWasmBytesPromise ? wasmModule.default({ module_or_path: embeddedWasmBytesPromise }) : wasmModule.default()); }
      if (typeof wasmModule.Engine !== 'function') throw new Error(`WASM package ${entryPath} has no Engine class`);
      loadedWasmModule = wasmModule;
      if (typeof wasmModule.capabilities === 'function') {
        try { const capabilities = wasmModule.capabilities(); engineCaps = capabilities instanceof Map ? Object.fromEntries(capabilities) : { ...capabilities }; for (const callback of capabilityCallbacks) callback(engineCaps!); } catch { /* older pkg */ }
      }
      return wasmModule;
    })();
    moduleLoadPromise.catch(error => { moduleLoadPromise = null; loadFailure = String((error as any)?.message ?? error); for (const callback of failureCallbacks) callback(loadFailure); });
  }
  return moduleLoadPromise;
}

let loadFailure: string | null = null;
const failureCallbacks = new Set<(failureReason: string) => void>();
/** Call `cb` now (when a load already failed) and whenever the WASM engine fails to load. Returns the unsubscribe. */
export function onWasmLoadFailure(callback: (failureReason: string) => void): () => void { if (loadFailure) callback(loadFailure); failureCallbacks.add(callback); return () => { failureCallbacks.delete(callback); }; }
/** Why the WASM engine did not load (null: it loaded, or no load was tried yet). */
export function wasmLoadFailure(): string | null { return loadFailure; }

/** The message for an analysis that has no built-in JavaScript path (AC, DC sweep, noise, pole-zero, loop gain, tolerance,
 *  parameter steps of a sweep) when the WASM engine did not load: the live view and the operating point still run (OR2 A6). */
export function noWasmMessage(analysisName: string, cause?: unknown): string {
  const failureReason = cause !== undefined ? String((cause as any)?.message ?? cause) : loadFailure;
  return `${analysisName} needs the WASM engine, which did not load${failureReason ? ` (${failureReason})` : ''}. The live view and the operating point still run on the built-in JavaScript engine. Reload the page, or rebuild ui/src/engine/wasm/pkg (scripts/build-wasm.ps1).`;
}

/** Load the WASM engine for an analysis that needs it; when it cannot load, throw the honest message instead of the raw load error. */
export async function needWasm(analysisName: string): Promise<any> {
  try { return await loadWasmModule(); } catch (error) { throw new Error(noWasmMessage(analysisName, error)); }
}

/** What the native engine's own run did since the last pull (WasmEngine.autoPull). */
export type AutoReport = AdvanceReport & { lag: boolean; on: boolean; snapSim: number; snaps: { n: number; nv: number; np: number; data: Float64Array; offs: Float64Array }; trows: Float64Array };

export class WasmEngine implements LiveEngine {
  readonly name = 'wasm';
  private engineHandle: any = null;
  private currentFrame: Frame = { t: 0, nodeV: [], pinI: [], netOfPoint: new Map() };
  private currentDt = 1e-6;
  private canRun = false;
  private currentDoc: BscDoc | null = null;
  private netByPointKey = new Map<string, number>();
  /** doc part index -> engine part index (-1 when the engine has no such part) */
  private partIndexByDocIndex: number[] = [];
  private zeroPinCurrents: number[][] = [];
  iters = 0;
  private microsecondsPerStep = 20;
  /** Lazy mode (the live worker): advance() does not rebuild the JS frame; frame() does when it is stale. */
  lazy = false;
  private frameStale = false;
  private tNow = 0;

  constructor(private wasmModule: any) {}

  load(doc: BscDoc): Diag[] {
    this.dispose();
    return this.create(doc);
  }

  /** Parts the engine cannot simulate (id -> engine message): left out of the engine, drawn as symbols with no current. */
  private symbolOnlyParts = new Map<string, string>();
  private engineDoc(doc: BscDoc): BscDoc {
    return this.symbolOnlyParts.size ? { ...doc, parts: doc.parts.filter(part => !this.symbolOnlyParts.has(part.id)) } : doc;
  }
  private symbolOnlyDiags(doc: BscDoc): Diag[] {
    const warnings: Diag[] = [];
    for (const [partId, reason] of this.symbolOnlyParts) {
      const part = doc.parts.find(candidate => candidate.id === partId);
      if (!part) continue;
      warnings.push({ severity: 'warning', code: 'W_SYMBOL_ONLY', source: 'wasm', parts: [partId], at: [], time: null,
        message: `${partId} (${part.type}${part.variant ? ' ' + part.variant : ''}) is symbol only: the engine has no simulation model for it yet, so it is left unconnected and the rest of the circuit runs. Engine: ${reason.replace(/^WASM engine: /, '')}`,
        fix: `Replace ${partId} with a simulated part for live results, or keep it for the drawing only.` });
    }
    return warnings;
  }
  /** Run fn on the engine doc; when it fails only because of unsupported parts, leave those out and retry. */
  private withSymbolOnly(doc: BscDoc, fn: (engineDocument: BscDoc) => void): Diag[] | null {
    for (const partId of [...this.symbolOnlyParts.keys()]) if (!doc.parts.some(part => part.id === partId)) this.symbolOnlyParts.delete(partId);
    for (let round = 0; round < 8; round++) {
      try { fn(this.engineDoc(doc)); return null; } catch (thrown) {
        const diagnostics = toDiags(thrown);
        const unsupportedMessages = unsupportedParts(doc, diagnostics);
        const freshPartIds = [...unsupportedMessages.keys()].filter(partId => !this.symbolOnlyParts.has(partId));
        if (!freshPartIds.length || diagnostics.some(diagnostic => diagnostic.severity === 'error' && !diagnostic.parts.some(partId => unsupportedMessages.has(partId)) && !UNSUPPORTED.test(diagnostic.message))) return diagnostics;
        for (const partId of freshPartIds) this.symbolOnlyParts.set(partId, unsupportedMessages.get(partId)!);
      }
    }
    return [engineDiag('The WASM engine could not load the circuit after leaving out the parts it does not simulate.')];
  }

  private create(doc: BscDoc): Diag[] {
    this.currentDoc = doc;
    this.currentDt = doc.sim?.dt || 1e-6;
    this.symbolOnlyParts = new Map();
    const failureDiagnostics = this.withSymbolOnly(doc, engineDocument => { this.engineHandle = new this.wasmModule.Engine(JSON.stringify(engineDocument)); });
    if (failureDiagnostics) {
      this.engineHandle = null;
      this.canRun = false;
      this.currentFrame = { t: 0, nodeV: [], pinI: doc.parts.map(part => part.pins.map(() => 0)), netOfPoint: new Map() };
      return failureDiagnostics;
    }
    const diagnostics = [...this.readDiags(), ...this.symbolOnlyDiags(doc)];
    this.canRun = !diagnostics.some(diagnostic => diagnostic.severity === 'error');
    this.remap();
    this.pull();
    return diagnostics;
  }

  private readDiags(): Diag[] {
    if (!this.engineHandle) return [];
    try { const engineDiagnostics = this.engineHandle.diags(); return Array.isArray(engineDiagnostics) ? engineDiagnostics.map(asDiag) : []; } catch (thrown) { return toDiags(thrown); }
  }

  private remap() {
    const document = this.currentDoc!;
    this.netByPointKey = new Map();
    const netOfPoint = this.engineHandle.netOfPoint();
    if (netOfPoint instanceof Map) for (const [pointKey, netId] of netOfPoint) this.netByPointKey.set(String(pointKey), Number(netId));
    else if (netOfPoint) for (const pointKey of Object.keys(netOfPoint)) this.netByPointKey.set(pointKey.replace(/\s/g, ''), Number(netOfPoint[pointKey]));
    let enginePartIds: string[] = [];
    try { enginePartIds = Array.from(this.engineHandle.partIds() as any[]).map(String); } catch { enginePartIds = document.parts.map(part => part.id); }
    const partIndexById = new Map(enginePartIds.map((partId, enginePartIndex) => [partId, enginePartIndex]));
    this.partIndexByDocIndex = document.parts.map(part => partIndexById.get(part.id) ?? -1);
    this.zeroPinCurrents = document.parts.map(part => part.pins.map(() => 0));
  }

  /** frame().extra per part (engine part order or keyed by id) -> keyed by part id */
  private mapExtra(rawExtra: any): Record<string, Record<string, number>> | undefined {
    if (!rawExtra) return undefined;
    if (Array.isArray(rawExtra)) {
      const extraByPartId: Record<string, Record<string, number>> = {};
      const document = this.currentDoc;
      if (document) document.parts.forEach((part, docPartIndex) => { const enginePartIndex = this.partIndexByDocIndex[docPartIndex]; if (enginePartIndex >= 0 && rawExtra[enginePartIndex]) extraByPartId[part.id] = { ...rawExtra[enginePartIndex] }; });
      return extraByPartId;
    }
    return JSON.parse(JSON.stringify(rawExtra));
  }

  private pull() {
    if (!this.engineHandle) return;
    const frame = this.engineHandle.frame();
    if (!frame) return;
    const perPartPinCurrents: ArrayLike<number>[] | null = Array.isArray(frame.pinI) ? frame.pinI : null;
    const flatPinCurrents: ArrayLike<number> = perPartPinCurrents ? (frame.pinIFlat || []) : (frame.pinI || []);
    const pinOffsets: ArrayLike<number> = frame.pinOffsets || [];
    const mappedPinCurrents = this.partIndexByDocIndex.map((enginePartIndex, docPartIndex) => {
      if (enginePartIndex < 0) return this.zeroPinCurrents[docPartIndex];
      // the engine refills the same arrays every call: keep copies
      if (perPartPinCurrents) return perPartPinCurrents[enginePartIndex] ? Float64Array.from(perPartPinCurrents[enginePartIndex]) : this.zeroPinCurrents[docPartIndex];
      if (pinOffsets[enginePartIndex] === undefined) return this.zeroPinCurrents[docPartIndex];
      const start = pinOffsets[enginePartIndex], end = pinOffsets[enginePartIndex + 1] ?? start;
      return (flatPinCurrents as any).subarray ? (flatPinCurrents as Float64Array).subarray(start, end) : Array.prototype.slice.call(flatPinCurrents, start, end);
    });
    this.currentFrame = { t: frame.t ?? 0, nodeV: frame.nodeV ? Float64Array.from(frame.nodeV) : [], pinI: mappedPinCurrents, netOfPoint: this.netByPointKey, extra: frame.extra ? this.mapExtra(frame.extra) : undefined };
    if (typeof frame.dt === 'number' && frame.dt > 0) this.currentDt = frame.dt;
    if (typeof frame.iters === 'number') this.iters = frame.iters;
    this.tNow = this.currentFrame.t;
    this.frameStale = false;
  }

  /** Doc part indexes -> engine part indexes for sample() (0xFFFFFFFF where the engine has no such part). Each entry
   *  may carry a pin in its top 8 bits (`index | pin << 24`: the current into that pin), kept in the result. */
  engineParts(parts: ArrayLike<number>): Uint32Array {
    const encodedEngineParts = new Uint32Array(parts.length);
    for (let partIndex = 0; partIndex < parts.length; partIndex++) { const packedPart = parts[partIndex] >>> 0, enginePartIndex = this.partIndexByDocIndex[packedPart & 0xFFFFFF]; encodedEngineParts[partIndex] = enginePartIndex === undefined || enginePartIndex < 0 ? 0xFFFFFFFF : (enginePartIndex | ((packedPart >>> 24) << 24)) >>> 0; }
    return encodedEngineParts;
  }
  /** Sampler entries for part readouts (SamplerSpec.ro: doc part index and readout key): the engine part index with
   *  READOUT_ENTRY and the key's place among the part's readouts in the top 8 bits (bs-engine types.rs READOUT_ENTRY;
   *  the slot is the order of the frame's extra[id], the engine's readout order); 0xFFFFFFFF when there is no such one. */
  readoutEntries(readouts: ReadonlyArray<{ part: number; key: string }>): Uint32Array {
    const encodedEntries = new Uint32Array(readouts.length);
    const extra = readouts.length ? this.frame().extra : undefined;
    for (let readoutIndex = 0; readoutIndex < readouts.length; readoutIndex++) {
      const { part, key } = readouts[readoutIndex], enginePartIndex = this.partIndexByDocIndex[part], partId = this.currentDoc?.parts[part]?.id;
      const readoutSlot = partId && extra?.[partId] ? Object.keys(extra[partId]).indexOf(key) : -1;
      encodedEntries[readoutIndex] = enginePartIndex === undefined || enginePartIndex < 0 || readoutSlot < 0 || readoutSlot > 255 || enginePartIndex >= READOUT_ENTRY ? 0xFFFFFFFF : (enginePartIndex | READOUT_ENTRY | (readoutSlot << 24)) >>> 0;
    }
    return encodedEntries;
  }
  /** The engine takes scope rows itself, every step (a pkg older than Engine.setSampler does not). */
  canSample() { return !!this.engineHandle && typeof this.engineHandle.setSampler === 'function'; }
  setSampler(netIds: Int32Array, encodedParts: Uint32Array, samplerBin: number) { this.engineHandle?.setSampler?.(netIds, encodedParts, samplerBin); }
  setSamplerBin(bin: number) { this.engineHandle?.setSamplerBin?.(bin); }
  /** The engine thresholds the logic-analyzer nets on every step (a pkg older than Engine.setLogic does not). */
  canLogic() { return !!this.engineHandle && typeof this.engineHandle.setLogic === 'function' && typeof this.engineHandle.takeLogic === 'function'; }
  setLogic(netIds: Int32Array, thresholds: Float64Array) { this.engineHandle?.setLogic?.(netIds, thresholds); }
  /** Logic edges since the last call: [t, channel, level] triples. */
  takeLogic(): Float64Array { const logicEdges = this.engineHandle?.takeLogic?.(); return logicEdges instanceof Float64Array ? logicEdges : Float64Array.from(logicEdges ?? []); }
  sampledLen(): number { return this.engineHandle?.sampledLen?.() ?? 0; }
  takeSamples(destination: Float64Array): number { return this.engineHandle?.takeSamples?.(destination) ?? 0; }
  private sampleBuffer = new Float64Array(1);
  /** One scope sample without building the JS frame: out[off] = t, then V(nets), then I(pin) of `eparts` (`index | pin << 24`)
   *  (from engineParts). Falls back to the full frame on a pkg without Engine.sample. */
  sample(netIds: Int32Array, encodedParts: Uint32Array, destination: Float64Array, destinationOffset: number) {
    const sampleLength = 1 + netIds.length + encodedParts.length;
    if (this.engineHandle && typeof this.engineHandle.sample === 'function') {
      if (this.sampleBuffer.length !== sampleLength) this.sampleBuffer = new Float64Array(sampleLength);
      this.engineHandle.sample(netIds, encodedParts, this.sampleBuffer);
      destination.set(this.sampleBuffer, destinationOffset);
      return;
    }
    const frame = this.frame();
    destination[destinationOffset] = frame.t;
    for (let netIndex = 0; netIndex < netIds.length; netIndex++) destination[destinationOffset + 1 + netIndex] = netIds[netIndex] >= 0 ? frame.nodeV[netIds[netIndex]] : NaN;
    const docPartIndexByEngineIndex = new Map(this.partIndexByDocIndex.map((enginePartIndex, docPartIndex) => [enginePartIndex, docPartIndex]));
    for (let encodedPartIndex = 0; encodedPartIndex < encodedParts.length; encodedPartIndex++) {
      const packedPart = encodedParts[encodedPartIndex];
      // a readout entry (readoutEntries): the part's readout by its place in the frame's extra
      if (packedPart !== 0xFFFFFFFF && packedPart & READOUT_ENTRY) { const docPartIndex = docPartIndexByEngineIndex.get(packedPart & (READOUT_ENTRY - 1)), partId = docPartIndex !== undefined ? this.currentDoc?.parts[docPartIndex]?.id : undefined, readouts = partId ? frame.extra?.[partId] : undefined; const readoutValue = readouts ? Object.values(readouts)[packedPart >>> 24] : undefined; destination[destinationOffset + 1 + netIds.length + encodedPartIndex] = typeof readoutValue === 'number' ? readoutValue : NaN; continue; }
      const docPartIndex = docPartIndexByEngineIndex.get(packedPart & 0xFFFFFF); const pinCurrents = docPartIndex !== undefined ? frame.pinI[docPartIndex] : undefined; destination[destinationOffset + 1 + netIds.length + encodedPartIndex] = pinCurrents ? pinCurrents[packedPart >>> 24] ?? NaN : NaN;
    }
  }
  /** Copy the latest solution in doc part order (pins[pinOff[i] + j] = current into pin j of doc part i) without
   *  building per-part arrays; nodeV comes from alloc(node count). One engine frame() call per UI frame. */
  fillFrame(allocateNodeVoltages: (nodeCount: number) => Float64Array, pins: Float64Array, pinOff: Int32Array): { t: number; dt: number; iters: number; nodeV: Float64Array; extra: Record<string, Record<string, number>> | null } {
    if (!this.engineHandle) { pins.fill(0); return { t: this.tNow, dt: this.currentDt, iters: this.iters, nodeV: allocateNodeVoltages(0), extra: null }; }
    const frame = this.engineHandle.frame();
    const engineNodeVoltages: Float64Array | undefined = frame?.nodeV;
    const nodeV = allocateNodeVoltages(engineNodeVoltages ? engineNodeVoltages.length : 0);
    if (engineNodeVoltages) nodeV.set(engineNodeVoltages);
    this.mapPins(frame?.pinIFlat, frame?.pinOffsets, pins, pinOff);
    if (frame && typeof frame.dt === 'number' && frame.dt > 0) this.currentDt = frame.dt;
    if (frame && typeof frame.iters === 'number') this.iters = frame.iters;
    let extra: Record<string, Record<string, number>> | null = null;
    if (frame && frame.extra) { const mappedExtra = this.mapExtra(frame.extra); if (mappedExtra && Object.keys(mappedExtra).length) extra = mappedExtra; }
    return { t: frame?.t ?? this.tNow, dt: this.currentDt, iters: this.iters, nodeV, extra };
  }


  /** Engine-order pin currents (flat + offsets) into doc order (pins[pinOff[i] + j], 0 where the engine has none). */
  mapPins(flatPinCurrents: ArrayLike<number> | undefined, enginePinOffsets: ArrayLike<number> | undefined, pins: Float64Array, pinOff: Int32Array, baseOffset = 0) {
    for (let docPartIndex = 0; docPartIndex < this.partIndexByDocIndex.length; docPartIndex++) {
      const enginePartIndex = this.partIndexByDocIndex[docPartIndex], docPinStart = pinOff[docPartIndex], docPinEnd = pinOff[docPartIndex + 1];
      if (enginePartIndex < 0 || !flatPinCurrents || !enginePinOffsets) { pins.fill(0, docPinStart, docPinEnd); continue; }
      const enginePinStart = enginePinOffsets[enginePartIndex], enginePinEnd = enginePinOffsets[enginePartIndex + 1] ?? enginePinStart;
      for (let pinIndex = 0; pinIndex < docPinEnd - docPinStart; pinIndex++) pins[docPinStart + pinIndex] = enginePinStart + pinIndex < enginePinEnd ? flatPinCurrents[baseOffset + enginePinStart + pinIndex] : 0;
    }
  }

  /** The native engine (engine/live/native.ts) runs a whole slice of the live loop in one call. */
  canRunSlice(): boolean { return !!this.engineHandle && typeof this.engineHandle.runSlice === 'function'; }
  /** One slice on the native engine (see native.ts runSlice); the same bookkeeping as advance(). */
  runSlice(options: { acc: number; chunk: number; maxMs: number; snapSim: number; snapHalf: number; maxSnaps: number; frame: boolean; tRows: boolean }): AdvanceReport & { busy: boolean; snapSim: number; snaps: { n: number; nv: number; np: number; data: Float64Array; offs: Float64Array }; trows: Float64Array } {
    const wallStartMs = performance.now(), simStartTime = this.tNow;
    const report = { steps: 0, simTime: 0, wallMs: 0, diags: [] as Diag[], halted: false, busy: false, snapSim: options.snapSim, snaps: { n: 0, nv: 0, np: 0, data: new Float64Array(0), offs: new Float64Array(0) }, trows: new Float64Array(0) };
    if (!this.engineHandle || !this.canRun) { report.halted = true; return report; }
    try {
      const engineReport = this.engineHandle.runSlice(options);
      report.steps = engineReport.steps; this.tNow = engineReport.t; report.busy = engineReport.busy; report.snapSim = engineReport.snapSim; report.snaps = engineReport.snaps; report.trows = engineReport.trows;
      if (Array.isArray(engineReport.diags)) report.diags.push(...engineReport.diags.map(asDiag));
      if (engineReport.stopped) report.halted = true;
    } catch (thrown) {
      report.diags.push(...toDiags(thrown));
      report.halted = true;
    }
    this.frameStale = true;
    if (!this.lazy) try { this.pull(); } catch (thrown) { report.diags.push(...toDiags(thrown)); report.halted = true; }
    report.simTime = this.tNow - simStartTime;
    report.wallMs = performance.now() - wallStartMs;
    if (report.steps > 0) this.microsecondsPerStep = 0.7 * this.microsecondsPerStep + 0.3 * ((report.wallMs * 1000) / report.steps);
    if (report.halted || report.diags.some(diagnostic => diagnostic.severity === 'error')) { report.halted = true; this.canRun = false; }
    return report;
  }

  /** The native engine runs the live loop itself (native.ts go / pull): the session steps on its own thread, paced by
   *  the timebase, and the page fetches what it did. */
  canAuto(): boolean { return !!this.engineHandle && typeof this.engineHandle.go === 'function' && typeof this.engineHandle.pullAsync === 'function'; }
  autoGo(options: { speed: number; chunk: number; snapHalf: number; maxSnaps: number; tRows: boolean; snapSim: number }) { this.engineHandle.go(options); }
  /** What the run did since the last pull (waiting for the answer; `stop` ends the run). */
  autoPull(stop: boolean): AutoReport {
    const simStartTime = this.tNow;
    try { return this.autoReport(this.engineHandle.pull(stop), simStartTime); } catch (thrown) { return this.autoFailed(thrown); }
  }
  /** The same without waiting. */
  autoPullAsync(): Promise<AutoReport> {
    const simStartTime = this.tNow;
    return (this.engineHandle.pullAsync() as Promise<any>).then(engineReport => this.autoReport(engineReport, simStartTime), thrown => this.autoFailed(thrown));
  }
  private autoReport(engineReport: any, simStartTime: number): AutoReport {
    const report: AutoReport = { steps: engineReport.steps, simTime: 0, wallMs: engineReport.wallMs, diags: Array.isArray(engineReport.diags) ? engineReport.diags.map(asDiag) : [], halted: !!engineReport.stopped, lag: engineReport.lag, on: engineReport.on, snapSim: engineReport.snapSim, snaps: engineReport.snaps, trows: engineReport.trows };
    this.tNow = engineReport.t;
    this.frameStale = true;
    if (!this.lazy) try { this.pull(); } catch (thrown) { report.diags.push(...toDiags(thrown)); report.halted = true; }
    report.simTime = this.tNow - simStartTime;
    if (report.steps > 0 && report.wallMs > 0) this.microsecondsPerStep = 0.7 * this.microsecondsPerStep + 0.3 * ((report.wallMs * 1000) / report.steps);
    if (report.halted || report.diags.some(diagnostic => diagnostic.severity === 'error')) { report.halted = true; this.canRun = false; }
    return report;
  }
  private autoFailed(thrown: unknown): AutoReport {
    this.canRun = false;
    return { steps: 0, simTime: 0, wallMs: 0, diags: toDiags(thrown), halted: true, lag: false, on: false, snapSim: 0, snaps: { n: 0, nv: 0, np: 0, data: new Float64Array(0), offs: new Float64Array(0) }, trows: new Float64Array(0) };
  }

  /** Advance with a budget of engine steps, not wall time (the paused Step, the refresh after a paused edit): the same
   *  steps on every engine and machine. */
  advanceSteps(simSec: number, maxSteps: number): AdvanceReport { return this.advance(simSec, 0, Math.max(1, Math.floor(maxSteps))); }

  advance(simSec: number, maxMs: number, steps?: number): AdvanceReport {
    const report: AdvanceReport = { steps: 0, simTime: 0, wallMs: 0, diags: [] };
    if (!this.engineHandle || !this.canRun) { report.halted = true; return report; }
    const wallStartMs = performance.now(), simStartTime = this.tNow;
    // the engine takes a step budget: derive it from the measured cost per step
    const maxSteps = steps ?? Math.max(1, Math.floor((maxMs * 1000) / Math.max(0.2, this.microsecondsPerStep)));
    try {
      const engineReport = this.engineHandle.advance(simSec, maxSteps);
      if (engineReport && typeof engineReport === 'object') {
        if (typeof engineReport.steps === 'number') report.steps = engineReport.steps;
        if (typeof engineReport.t === 'number') this.tNow = engineReport.t;
        if (Array.isArray(engineReport.diags)) report.diags.push(...engineReport.diags.map(asDiag));
        if (engineReport.stopped) report.halted = true;
      }
    } catch (thrown) {
      report.diags.push(...toDiags(thrown));
      report.halted = true;
    }
    if (this.lazy) this.frameStale = true;
    else try { this.pull(); } catch (thrown) { report.diags.push(...toDiags(thrown)); report.halted = true; }
    report.simTime = this.tNow - simStartTime;
    report.wallMs = performance.now() - wallStartMs;
    if (report.steps > 0) this.microsecondsPerStep = 0.7 * this.microsecondsPerStep + 0.3 * ((report.wallMs * 1000) / report.steps);
    if (report.halted || report.diags.some(diagnostic => diagnostic.severity === 'error')) { report.halted = true; this.canRun = false; }
    return report;
  }

  frame(): Frame { if (this.frameStale) { try { this.pull(); } catch { this.frameStale = false; } } return this.currentFrame; }

  setParam(partId: string, key: string, value: unknown): Diag | null {
    // no engine because the circuit failed to load (a loop of voltage sources, no ground): the load already said why, and the
    // next load takes the new value from the document. A "not loaded" row per edit used to pile up in Diagnostics.
    if (!this.engineHandle || !this.currentDoc) return null;
    this.currentDoc = { ...this.currentDoc, parts: this.currentDoc.parts.map(part => (part.id === partId ? (key === 'variant' ? { ...part, variant: String(value) } : { ...part, p: { ...(part.p || {}), [key]: value } }) : part)) };
    let numericValue: number | null = null;
    if (typeof value === 'number') numericValue = value;
    else if (typeof value === 'boolean') numericValue = value ? 1 : 0;
    if (numericValue === null || key === 'variant') {
      // non-numeric (model name, colour, kind, code): re-load through edit, state kept where nets survive
      const diagnostics = this.edit(this.currentDoc);
      return diagnostics.find(diagnostic => diagnostic.severity === 'error') || null;
    }
    // a bypassed part is not in the engine: the value waits in the document until the part is back (editor/bypass.ts)
    if (this.symbolOnlyParts.has(partId) || bypassOf(this.currentDoc.parts.find(part => part.id === partId))) return null;
    try { this.engineHandle.setParam(partId, key, numericValue); return null; } catch (thrown) { return toDiags(thrown)[0]; }
  }

  /** A slider dragged while running: the number moves there linearly over the simulated time since the drag's previous
   *  value (Live::ramp_param) instead of jumping. An engine build without it sets the value outright. */
  rampParam(partId: string, key: string, value: number, firstSpan: number, maxSpan: number): Diag | null {
    if (!this.engineHandle || !this.currentDoc || typeof this.engineHandle.rampParam !== 'function' || this.symbolOnlyParts.has(partId) || key === 'variant' || bypassOf(this.currentDoc.parts.find(part => part.id === partId))) return this.setParam(partId, key, value);
    this.currentDoc = { ...this.currentDoc, parts: this.currentDoc.parts.map(part => (part.id === partId ? { ...part, p: { ...(part.p || {}), [key]: value } } : part)) };
    try { this.engineHandle.rampParam(partId, key, value, firstSpan, maxSpan); return null; } catch (thrown) { return toDiags(thrown)[0]; }
  }

  sendText(partId: string, text: string): Diag | null {
    if (!this.engineHandle) return engineDiag('The WASM engine is not loaded.');
    if (typeof this.engineHandle.sendText !== 'function') return engineDiag('This WASM build cannot send Console text. Rebuild it (scripts/build-wasm.sh).');
    try { this.engineHandle.sendText(partId, text); return null; } catch (thrown) { return toDiags(thrown)[0]; }
  }

  edit(doc: BscDoc): Diag[] {
    if (!this.engineHandle) return this.create(doc);
    this.currentDoc = doc;
    const failureDiagnostics = this.withSymbolOnly(doc, engineDocument => { this.engineHandle.edit(JSON.stringify(engineDocument)); });
    if (failureDiagnostics) { this.canRun = false; return failureDiagnostics; }
    const diagnostics = [...this.readDiags(), ...this.symbolOnlyDiags(doc)];
    this.canRun = !diagnostics.some(diagnostic => diagnostic.severity === 'error');
    this.remap();
    this.pull();
    return diagnostics;
  }

  digitalChannels(): { name: string; width: number; part: string }[] {
    if (!this.engineHandle || typeof this.engineHandle.digitalChannels !== 'function') return [];
    try { const channels = this.engineHandle.digitalChannels(); return Array.isArray(channels) ? channels.map((channel: any) => ({ name: String(channel.name), width: Number(channel.width) || 1, part: String(channel.part ?? '') })) : []; } catch { return []; }
  }
  takeDigital(): { t: ArrayLike<number>; ch: ArrayLike<number>; value: ArrayLike<number> } {
    if (!this.engineHandle || typeof this.engineHandle.takeDigital !== 'function') return { t: [], ch: [], value: [] };
    const digitalData = this.engineHandle.takeDigital();
    return digitalData && digitalData.t ? digitalData : { t: [], ch: [], value: [] };
  }
  /** Console lines (ctrl log() / print) since the last call, drained. [] when the pkg has no takeLogs. */
  takeLogs(): { t: number; part: string; text: string }[] {
    if (!this.engineHandle || typeof this.engineHandle.takeLogs !== 'function') return [];
    const logLines = this.engineHandle.takeLogs();
    return Array.isArray(logLines) ? logLines.map((logEntry: any) => ({ t: Number(logEntry.t), part: String(logEntry.part ?? ''), text: String(logEntry.text ?? '') })) : [];
  }
  /** The MCU debugger (Live::debug, engine/mcuDebugCore.ts): a command for one MCU and its state. Throws EngineError. */
  debug(partId: string, cmd: DbgCmd): DbgState {
    if (!this.engineHandle || typeof this.engineHandle.debug !== 'function') throw new Error('This WASM build has no MCU debugger. Rebuild it (scripts/build-wasm.sh).');
    const debugState = this.engineHandle.debug(partId, JSON.stringify(cmd)) as DbgState;
    // a resumed program may have changed a pin: the frame is refilled
    if (cmd.op !== 'state') { if (this.lazy) this.frameStale = true; else this.pull(); }
    return debugState;
  }
  /** The MCU whose program holds the circuit, or "". */
  debugHalted(): string { return this.engineHandle && typeof this.engineHandle.debugHalted === 'function' ? String(this.engineHandle.debugHalted()) : ''; }
  hasDebug() { return !!this.engineHandle && typeof this.engineHandle.debug === 'function'; }
  /** True when the loaded pkg exports the digital channel API. */
  hasDigital() { return !!this.engineHandle && typeof this.engineHandle.digitalChannels === 'function' && typeof this.engineHandle.takeDigital === 'function'; }
  dt() { return this.currentDt; }
  /** Live max step (older pkg builds without setDt keep the circuit's dt). */
  setDt(dt: number) { if (dt > 0 && this.engineHandle && typeof this.engineHandle.setDt === 'function') this.engineHandle.setDt(dt); }
  runnable() { return this.canRun; }
  dispose() { try { this.engineHandle?.free?.(); } catch { /* already freed */ } this.engineHandle = null; }
}

/** Parts a netlist leaves out: the export writes a comment for each ("* X1 (subckt) on N1 N2: approximate-class model, not exported"). */
export function notExported(text: string): string[] {
  return [...text.matchAll(/^\* (\S+) \([^)]*\)[^:\n]*: approximate-class model, not exported$/gm)].map(match => match[1]);
}

/** Text for a `* ...` comment line of a netlist: every control character (line breaks too) is a space, the rule of the
 *  Rust exporter (bs_engine::export::comment_text, Unicode category Cc). */
const commentText = (text: string) => String(text).replace(/\p{Cc}/gu, ' ');

/** ngspice netlist of a circuit through the WASM engine's exportSpice (File → Export SPICE netlist). Parts the engine
 *  does not simulate are left out and listed in a comment at the top. Throws Diag[] (as an Error with .diags) on failure. */
export async function exportSpiceNetlist(doc: BscDoc): Promise<{ text: string; left: string[] }> {
  const wasmModule = await loadWasmModule();
  if (typeof wasmModule.exportSpice !== 'function') throw Object.assign(new Error('This WASM engine build has no exportSpice. Rebuild ui/src/engine/wasm/pkg (scripts/ensure-wasm.mjs).'), { diags: [] });
  const excludedPartMessages = new Map<string, string>();
  for (let round = 0; round < 8; round++) {
    const exportDoc = excludedPartMessages.size ? { ...doc, parts: doc.parts.filter(part => !excludedPartMessages.has(part.id)) } : doc;
    try {
      let text = String(wasmModule.exportSpice(JSON.stringify(exportDoc)));
      // the names go on a `*` comment line: a line break in an id or type from the file would start a card of its own
      const names = [...excludedPartMessages.keys()].map(partId => { const part = doc.parts.find(candidate => candidate.id === partId)!; return commentText(`${partId} (${part.type}${part.variant ? ' ' + part.variant : ''})`); });
      if (names.length) {
        const newlineIndex = text.indexOf('\n');
        const note = `* Left out (symbol only, no simulation model): ${names.join(', ')}\n`;
        text = newlineIndex >= 0 ? text.slice(0, newlineIndex + 1) + note + text.slice(newlineIndex + 1) : note + text;
      }
      return { text, left: names };
    } catch (thrown) {
      const diagnostics = toDiags(thrown);
      const unsupportedMessages = unsupportedParts(doc, diagnostics);
      const freshPartIds = [...unsupportedMessages.keys()].filter(partId => !excludedPartMessages.has(partId));
      if (!freshPartIds.length) throw Object.assign(new Error(diagnostics.map(diagnostic => diagnostic.message).join(' ')), { diags: diagnostics });
      for (const partId of freshPartIds) excludedPartMessages.set(partId, unsupportedMessages.get(partId)!);
    }
  }
  throw Object.assign(new Error('Netlist export failed after leaving out the parts the engine does not simulate.'), { diags: [] });
}
