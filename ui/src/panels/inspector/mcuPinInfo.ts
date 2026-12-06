// The pins of an `mcu` part as the Code tab shows them: the pin map and the hover text. A pin is what the program
// declares or uses (mcu-code.ts `mcuSpecs`), found on the part by name (the generic chip) or through the chip pin it is
// wired to or a board name such as D13 (presets), with its live voltage, state and duty.
import type { BscPart } from '@/engine/types';
import { CATALOG } from '@/editor';
import { mcuSpecs, presetBindings, type McuPin } from '@/editor/symbols/mcu-code';
import { mcuPinState } from '@/editor/symbols/ic';
import { tr, trf } from '@/i18n/tr';

export interface PinRow {
  /** the name in the code */
  name: string;
  /** the chip pin: the preset's own name, or the label after `=` on the generic chip */
  chip: string;
  role: string;
  /** index into part.pins (-1: not on the part) */
  idx: number;
  /** high, low, floating, pwm, analog, or '' when nothing is running */
  state: string;
  volts: number;
  duty?: number;
  /** "high 3.30 V", "42 % at 25kHz", "2.31 V, 2865 counts" */
  text: string;
  /** 1-based line of the first mention in the code */
  line: number;
  spec: McuPin;
}

const ROLE_WORD: Record<string, string> = { out: 'digital output', in: 'digital input', analog: 'analog input', dac: 'dac output', pwm: 'pwm output', bus: 'bus line' };
export const roleWord = (r: string) => tr(ROLE_WORD[r] ?? r);

const fmtV = (v: number) => (Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(1)) + ' V';

/** Chip pin names of the part, in pin order (the generic chip: VDD, GND and the pins of the program). */
export function chipPinNames(part: BscPart): string[] {
  try { return CATALOG[part.type]?.pinNames(part.variant, part.p) ?? []; } catch { return []; }
}

export function pinRows(part: BscPart, code: string, pinV: ArrayLike<number> | null, extra: Record<string, number> | undefined): PinRow[] {
  const specs = mcuSpecs(code);
  const names = chipPinNames(part);
  const variant = part.variant ?? '';
  const preset = ['atmega328p_tqfp32', 'attiny85_dip8', 'stm32f103c8_lqfp48'].includes(variant);
  const bound = preset ? presetBindings(variant, names, specs) : null;
  const vdd = extra && extra.vdd > 0.5 ? extra.vdd : 3.3;
  const rows: PinRow[] = [];
  for (const spec of specs) {
    let idx = -1, chip = spec.phys ?? '';
    if (bound) {
      for (const [c, s] of bound) if (s === spec) { idx = names.indexOf(c); chip = c; }
    } else idx = names.indexOf(spec.name);
    const v = pinV && idx >= 0 ? Number(pinV[idx]) : NaN;
    const duty = extra ? extra[spec.name + '_duty'] : undefined;
    const st = extra ? mcuPinState(spec.role, v, vdd, duty) : null;
    let text = '';
    if (st) {
      if (st.state === 'pwm') text = trf('{duty} % duty, {voltage} now', { duty: Math.round((duty as number) * 100), voltage: fmtV(v) });
      else if (st.state === 'analog') {
        const bits = Number(/(\d+)\s*bits?|bits\s+(\d+)/.exec(spec.note ?? '')?.slice(1).find(Boolean) ?? 12);
        text = spec.role === 'dac' ? fmtV(v) : trf('{voltage}, {counts} counts', { voltage: fmtV(v), counts: Math.round(Math.min(Math.max(v, 0), vdd) / vdd * (2 ** bits - 1)) });
      } else text = `${tr(st.state)} ${fmtV(v)}`;
    }
    rows.push({ name: spec.name, chip, role: spec.role, idx, state: st?.state ?? '', volts: v, duty: duty !== undefined && isFinite(duty) ? duty : undefined, text, line: spec.line, spec });
  }
  return rows;
}

/** The text of the hover over a pin name: what it is and what it does now. */
export function pinTip(r: PinRow): string {
  const chip = r.chip && r.chip !== r.name ? ` (${r.chip})` : '';
  const note = r.spec.note ? trf(', {note}', { note: r.spec.note }) : '';
  return r.text
    ? trf('{name}{chip}: {role}{note}. {text}', { name: r.name, chip, role: roleWord(r.role), note, text: r.text })
    : trf('{name}{chip}: {role}{note}. Run the simulation to see its value.', { name: r.name, chip, role: roleWord(r.role), note });
}
