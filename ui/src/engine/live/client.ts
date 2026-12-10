// UI-thread side of the live engine: starts the Web Worker (live.worker.ts) and falls back to running the same
// LiveCore on the UI thread when a worker cannot start (no Worker support, blocked script, ?worker=0).
// LiveCore (and the JS engine it falls back on) is loaded only for the inline mode: with the worker it lives in the
// worker's bundle, and importing it here put ~80 kB of engine code on the UI thread's startup path.
import type { LiveCore } from './core';
import type { FromCore, ToCore } from './protocol';

export class LiveClient {
  mode: 'worker' | 'inline' = 'inline';
  private worker: Worker | null = null;
  private core: Promise<LiveCore> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private alive = false;

  /** onRestart: the worker failed after start; the client switched to the inline core and the caller must
   *  re-send the engine preference and the document. */
  constructor(private onMsg: (message: FromCore) => void, private onRestart: () => void, preferWorker = true) {
    if (preferWorker && typeof Worker !== 'undefined') {
      try {
        const worker = new Worker(new URL('./live.worker.ts', import.meta.url), { type: 'module', name: 'betterspice-live' });
        worker.onmessage = (event: MessageEvent<FromCore>) => { this.alive = true; this.onMsg(event.data); };
        worker.onerror = (event: ErrorEvent) => {
          console.error('live engine worker failed; running the engine on the UI thread instead:', event.message || event);
          if (this.worker !== worker) return;
          worker.terminate();
          this.worker = null;
          this.startInline();
          this.onRestart();
        };
        this.worker = worker;
        this.mode = 'worker';
        return;
      } catch (error) {
        console.error('live engine worker could not start; running the engine on the UI thread:', error);
      }
    }
    this.startInline();
  }

  /** True once the worker answered at least once (or inline). */
  get ready() { return this.mode === 'inline' || this.alive; }

  private startInline() {
    this.mode = 'inline';
    this.core = import('./core').then(({ LiveCore }) => new LiveCore(message => setTimeout(() => this.onMsg(message), 0)));
  }

  send(message: ToCore, transfer: Transferable[] = []) {
    if (this.worker) { this.worker.postMessage(message, transfer); return; }
    const core = this.core!;
    this.chain = this.chain.then(async () => (await core).handle(message)).catch(error => console.error('live engine:', error));
  }
}
