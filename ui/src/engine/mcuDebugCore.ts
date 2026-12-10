// The MCU debugger in the live core (engine/live/core.ts, in the worker): passes commands to the engine (Live::debug),
// keeps which MCUs are armed and which one holds the circuit, and runs Step across a wait as fast as the engine goes.
// With no MCU armed the core's loop pays one size test per advance chunk.
import type { BscDoc, LiveEngine } from './types';
import type { DbgCmd, DbgMsg, DbgState } from './mcuDebugTypes';

/** A Step that has not reached the next statement after this much wall time stops running the circuit fast. */
const STEP_WALL_MS = 4000;

interface DbgApi { debug(part: string, cmd: DbgCmd): DbgState; debugHalted(): string }
function debugApi(liveEngine: LiveEngine): DbgApi | null {
  const debugCapable = liveEngine as unknown as Partial<DbgApi> & { hasDebug?: () => boolean };
  return typeof debugCapable.debug === 'function' && typeof debugCapable.debugHalted === 'function' && debugCapable.hasDebug?.() !== false ? (debugCapable as DbgApi) : null;
}

export class McuDebugCore {
  /** MCUs with breakpoints or a pause / step waiting: the core asks the engine after every advance chunk */
  armed = new Set<string>();
  /** the MCU whose program holds the circuit (the core does not advance) */
  halted: string | null = null;
  /** Step across a wait: the MCU, and when it started */
  fast: string | null = null;
  private fastSince = 0;

  private track(part: string, state: DbgState | null) { if (state?.armed) this.armed.add(part); else this.armed.delete(part); }
  private state(debug: DbgApi, part: string): DbgState | null { try { return debug.debug(part, { op: 'state' }); } catch { return null; } }

  /** After a load or an edit: the breakpoints of every MCU from the document (a rebuilt part starts without them).
   *  Returns a message for an MCU that no longer holds the circuit (its program was rebuilt). */
  apply(liveEngine: LiveEngine, doc: BscDoc): DbgMsg[] {
    const wasHalted = this.halted;
    this.armed.clear(); this.halted = null; this.fast = null;
    const debug = debugApi(liveEngine);
    if (!debug) return [];
    for (const part of doc.parts) {
      const breakpoints = (part as { breakpoints?: unknown }).breakpoints;
      if (part.type !== 'mcu' || !Array.isArray(breakpoints) || !breakpoints.length) continue;
      try { this.track(part.id, debug.debug(part.id, { op: 'bp', lines: breakpoints.filter((line): line is number => typeof line === 'number') })); } catch { /* a Rhai program, or the part did not load */ }
    }
    const haltedPart = debug.debugHalted();
    if (haltedPart) { this.halted = haltedPart; this.armed.add(haltedPart); }
    return wasHalted && wasHalted !== haltedPart ? [{ t: 'debug', part: wasHalted, state: this.state(debug, wasHalted) }] : [];
  }

  /** A command from the Code tab; the first message answers it (id), more follow for another MCU that stopped. */
  command(liveEngine: LiveEngine, part: string, cmd: DbgCmd, id: number): DbgMsg[] {
    const debug = debugApi(liveEngine);
    if (!debug) return [{ t: 'debug', id, part, state: null, note: 'error', error: 'This live engine has no debugger. The MCU debugger needs the WASM engine.' }];
    const messages: DbgMsg[] = [];
    const resumesExecution = cmd.op === 'step' || cmd.op === 'cont' || cmd.op === 'pause' || cmd.op === 'off';
    // another MCU holds the circuit: it carries on first (its breakpoints stay)
    if (resumesExecution && this.halted && this.halted !== part) {
      const otherPart = this.halted;
      try { const otherState = debug.debug(otherPart, { op: 'cont' }); this.track(otherPart, otherState); messages.push({ t: 'debug', part: otherPart, state: otherState }); } catch { /* gone */ }
      this.halted = null;
    }
    let debugState: DbgState;
    try { debugState = debug.debug(part, cmd); } catch (error) {
      const message = (error as { diags?: { message?: string }[] })?.diags?.[0]?.message ?? (error instanceof Error ? error.message : String(error));
      return [...messages, { t: 'debug', id, part, state: null, note: 'error', error: message }];
    }
    this.track(part, debugState);
    if (cmd.op === 'state') return [{ t: 'debug', id, part, state: debugState }];
    const previouslyHalted = this.halted;
    this.halted = debug.debugHalted() || null;
    if (cmd.op === 'cont' || cmd.op === 'off' || this.halted) this.fast = null;
    if (cmd.op === 'step' && !this.halted) { this.fast = part; this.fastSince = performance.now(); }
    messages.push({ t: 'debug', id, part, state: debugState, halt: !!debugState.halted && resumesExecution, stepping: this.fast === part });
    // the rest of the instant stopped another MCU
    if (this.halted && this.halted !== part && this.halted !== previouslyHalted) messages.push({ t: 'debug', part: this.halted, state: this.state(debug, this.halted), halt: true });
    return messages;
  }

  /** Before the core advances (Play, the toolbar step): the halted program carries on. False when the same instant
   *  stopped a program again (the message says where). */
  resume(liveEngine: LiveEngine, post: (message: DbgMsg) => void): boolean {
    const debug = debugApi(liveEngine), haltedPart = this.halted;
    if (!debug || !haltedPart) { this.halted = null; return true; }
    try { this.track(haltedPart, debug.debug(haltedPart, { op: 'cont' })); } catch { /* gone */ }
    this.halted = debug.debugHalted() || null;
    if (this.halted) { post({ t: 'debug', part: this.halted, state: this.state(debug, this.halted), halt: true }); return false; }
    post({ t: 'debug', part: haltedPart, state: this.state(debug, haltedPart) });
    return true;
  }

  /** After an advance chunk: a program that stopped (the core stops advancing), or a Step that ran out of time. */
  poll(liveEngine: LiveEngine): DbgMsg | null {
    const debug = debugApi(liveEngine);
    if (!debug) return null;
    const haltedPart = debug.debugHalted();
    if (haltedPart) {
      this.halted = haltedPart; this.fast = null;
      return { t: 'debug', part: haltedPart, state: this.state(debug, haltedPart), halt: true };
    }
    if (this.fast && performance.now() - this.fastSince > STEP_WALL_MS) {
      const fastPart = this.fast;
      this.fast = null;
      return { t: 'debug', part: fastPart, state: this.state(debug, fastPart), note: 'none' };
    }
    return null;
  }

  /** The circuit is gone (load of another document, park): nothing is armed. */
  clear() { this.armed.clear(); this.halted = null; this.fast = null; }
}
