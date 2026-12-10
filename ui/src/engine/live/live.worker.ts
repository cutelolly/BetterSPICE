// Web Worker entry of the live engine: the UI thread only renders; the engine (WASM, JS fallback) runs here.
/// <reference lib="webworker" />
import { LiveCore } from './core';
import type { ToCore } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const core = new LiveCore((message, transfer) => scope.postMessage(message, transfer));
// commands run strictly in order (a load must finish before the edit that follows it)
let chain: Promise<void> = Promise.resolve();
scope.onmessage = (event: MessageEvent<ToCore>) => {
  const message = event.data;
  chain = chain.then(() => core.handle(message)).catch(error => console.error('live worker:', error));
};
