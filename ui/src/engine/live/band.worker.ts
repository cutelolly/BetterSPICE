// Web Worker of one corner engine of the live tolerance band (bandCore.ts, state/band.ts). It loads the same WASM
// module as the nominal live engine, answers 'plan' (the toleranced parts, from the engine's own tolerance code) and
// runs one BandCore.
/// <reference lib="webworker" />
import { BandCore, type BandEngine, type ToBand } from './bandCore';
import { WasmEngine, loadWasmModule } from '../wasm';

const scope = self as unknown as DedicatedWorkerGlobalScope;
let wasmModule: any = null;
const core = new BandCore((message, transfer) => scope.postMessage(message, transfer), () => { const workerEngine = new WasmEngine(wasmModule); workerEngine.lazy = true; return workerEngine as unknown as BandEngine; });

type Msg = ToBand | { t: 'init' } | { t: 'plan'; req: number; doc: string };

scope.onmessage = async (event: MessageEvent<Msg>) => {
  const message = event.data;
  if (message.t === 'init') {
    try { wasmModule = await loadWasmModule(); scope.postMessage({ t: 'ready', ok: true }); } catch (error) { scope.postMessage({ t: 'ready', ok: false, error: error instanceof Error ? error.message : String(error) }); }
    return;
  }
  if (message.t === 'plan') {
    // bs_engine::tolerance::tol_parts: the parts with a tolerance (p.tol, or 1 % / 10 % / 20 % for R / C / L)
    try { scope.postMessage({ t: 'plan', req: message.req, parts: wasmModule.tolParts(message.doc), error: null }); } catch (error) { scope.postMessage({ t: 'plan', req: message.req, parts: null, error: error instanceof Error ? error.message : String(error) }); }
    return;
  }
  try { core.handle(message); } catch (error) { console.error('band worker:', error); }
};
