import type { Pt } from '../../engine/types';
import type { Pen, Style } from './pen';

export interface SymState {
  type: string;
  variant?: string;
  p: Record<string, any>;
  /** two-pin parts: distance between the pins in px (local frame: pin 1 at (-len/2, 0), pin 2 at (len/2, 0)) */
  len: number;
  /** pin positions in local px (canonical orientation) */
  pins: Pt[];
  /** live values when simulating */
  live?: { i?: number; pinI?: ArrayLike<number>; /** voltage at each pin */ pinV?: ArrayLike<number>; extra?: Record<string, number>; /** run time of the frame (s) */ t?: number };
  /** a fuse / PPTC that is open (editor/fuseState.ts): live, with the flash of the moment it went, or blown in a run */
  pop?: { open: boolean; flash: number; word: string; runAt?: number };
  /** an LED's rated forward current (the part's `ifmax`, A): its glow is full there (15 mA when none is given) */
  rated?: number;
}

/** A lead from a pin into the body; drawn in the pin's voltage colour unless `style` overrides it, current dots run along it. */
export interface Lead {
  pin: number;
  pts: Pt[];
  /** 覆盖引脚电压色；逻辑门用它保持与门体同色，避免 5 V 电平显示成绿色引脚。 */
  style?: Style;
}

export interface SymDef {
  /** two-pin: body length in px (leads are drawn by the renderer up to ±body/2) */
  body?: number;
  /** two-pin: optional body-side lead endpoints in local px; [pin-0 end, pin-1 start], used when a plate or glyph does not end at ±body/2 */
  leadEnds?: (s: SymState) => [number, number];
  /** lead stroke width in local px; defaults to the renderer's standard 2 */
  leadWidth?: number;
  /** two-pin: half height of the body in px (for hit testing and label avoidance) */
  half?: number;
  /** two-pin: x range (local px) where current dots are not drawn, or 'all' */
  dotSkip?: (s: SymState) => [number, number] | 'all' | null;
  /** multi-pin: leads from pins into the body */
  leads?: (s: SymState) => Lead[];
  /** draw the body (and anything that is not a plain lead) */
  draw: (pen: Pen, s: SymState) => void;
  /** two-pin: optional explicit body box (local px) when marks stick out of body/half */
  box?: (s: SymState) => [number, number, number, number];
  /** multi-pin: body bounding box in local px (two-pin parts derive it from body/half) */
  bbox?: (s: SymState) => [number, number, number, number];
}

export const G = 20;
export const grad = (i: number, j: number, x0: number, y0: number, x1: number, y1: number): Style => ({ g: [i, j], x0, y0, x1, y1 });
export const P = (x: number, y: number): Pt => [x * G, y * G];
