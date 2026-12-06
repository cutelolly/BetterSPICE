// Presentation hints for parameter fields: standard values (E-series, supply voltages), linear steps and refused values
// for the common part types. A ParamDef's own group / step / presets / limit win over these (params.ts may set them).
import { engNum as eng } from '@/shell/format';
import { tr, trf } from '@/i18n/tr';
import type { ParamDef, ParamLimit } from './params';

const E6 = [1.0, 1.5, 2.2, 3.3, 4.7, 6.8];
const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const E24 = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
const SERIES = { E6, E12, E24 };

const SUPPLY = [1.2, 1.8, 2.5, 3.3, 5, 9, 12, 15, 24, 48];
const LOGIC = [1.8, 2.5, 3.3, 5, 12, 15];
const POS: ParamLimit = { gt: 0 }, NONNEG: ParamLimit = { ge: 0 };

type Hint = Pick<ParamDef, 'step' | 'presets' | 'limit'>;
/** keyed "type.key", or "*.key" for every type */
const HINTS: Record<string, Hint> = {
  'res.r': { presets: 'E12', limit: POS },
  'pot.r': { presets: [1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6], limit: POS },
  'pot.pos': { step: 0.01, limit: { ge: 0, le: 1 } },
  'cap.c': { presets: 'E6', limit: POS },
  'ind.l': { presets: 'E6', limit: POS },
  '*.esr': { limit: NONNEG }, '*.dcr': { limit: NONNEG }, '*.rs': { limit: NONNEG }, '*.rout': { limit: NONNEG },
  '*.ron': { limit: POS }, '*.roff': { limit: POS },
  'vdc.v': { presets: SUPPLY },
  'battery.v': { presets: [1.2, 1.5, 3, 3.7, 7.4, 9, 11.1, 12, 14.8, 24] },
  'battery.cells': { step: 1, limit: { ge: 1, int: true } },
  'battery.capacity_ah': { presets: [0.22, 0.5, 1, 2, 2.6, 3.5, 5, 7, 12, 100], limit: POS },
  'vsin.freq': { presets: [50, 60, 400, 1e3, 1e4, 1e5, 1e6], limit: POS },
  'isin.freq': { presets: [50, 60, 400, 1e3, 1e4, 1e5, 1e6], limit: POS },
  'vsin.amp': { presets: [0.1, 1, 5, 12, 120 * Math.SQRT2, 230 * Math.SQRT2].map(v => Number(v.toPrecision(4))) },
  'vsin.phase': { step: 1 },
  'vpulse.v2': { presets: SUPPLY }, 'vsquare.vhi': { presets: SUPPLY }, 'vsquare.freq': { presets: [50, 60, 1e3, 1e4, 1e5, 1e6], limit: POS },
  'vfunc.freq': { presets: [50, 60, 1e3, 1e4, 1e5, 1e6], limit: POS }, 'ifunc.freq': { presets: [50, 60, 1e3, 1e4, 1e5, 1e6], limit: POS }, 'vpulse.period': { limit: POS }, 'vpulse.width': { limit: NONNEG },
  '*.rise': { limit: NONNEG }, '*.fall': { limit: NONNEG }, '*.delay': { limit: NONNEG },
  'idc.i': { presets: [1e-6, 1e-5, 1e-4, 1e-3, 1e-2, 0.1, 1] },
  'fuse.itrip': { presets: [0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 20], limit: POS },
  'vref.v': { presets: [1.2, 1.25, 2.048, 2.5, 3, 3.3, 4.096, 5] },
  'reg.vset': { presets: [0.8, 1.2, 1.8, 2.5, 3.3, 5, 9, 12, 15, 24] },
  'reg.eff': { step: 0.01, limit: { gt: 0, le: 1 } },
  'diode.bv': { presets: [2.7, 3.3, 3.9, 4.7, 5.1, 5.6, 6.2, 6.8, 8.2, 10, 12, 15, 18, 24] },
  'opamp.gbw': { presets: [1e5, 1e6, 3e6, 1e7, 1e8], limit: POS },
  'pwmgen.freq': { presets: [1e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6], limit: POS },
  'ctrl.fs': { presets: [1e3, 1e4, 2e4, 5e4, 1e5, 1e6], limit: POS },
  'ctrl.bits': { step: 1, presets: [8, 10, 12, 14, 16, 24], limit: { ge: 1, le: 24, int: true } },
  'ctrl.inputs': { step: 1, limit: { ge: 0, le: 16, int: true } }, 'ctrl.outputs': { step: 1, limit: { ge: 0, le: 16, int: true } },
  'xfmr.k': { step: 0.001, limit: { gt: 0, le: 1 } },
  'xfmr.ratio': { limit: POS },
  'npn.bf': { presets: [20, 50, 100, 200, 300, 500], limit: POS }, 'pnp.bf': { presets: [20, 50, 100, 200, 300, 500], limit: POS },
  '*.vdd': { presets: LOGIC, limit: POS },
  '*.vhi': { presets: [1.8, 3.3, 5, 12] },
};

/** Slider range for a source's time offsets (Start delay, PWL time offset): 0 to one period of the source (two
 *  periods when the value is already past one), so a kHz source's delay slider moves in microseconds, not over 1 s.
 *  undefined for any other field (the default range applies). */
export function periodRange(type: string, key: string, p: Record<string, any> | undefined, v: number): { min: number; max: number } | undefined {
  if (key !== 'delay' && key !== 'td') return undefined;
  const n = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN);
  let per = NaN;
  if (type === 'vpulse') per = n(p?.period ?? 1e-5);
  else if (['vsin', 'isin', 'vsquare', 'vfunc', 'ifunc'].includes(type)) per = 1 / n(p?.freq ?? (type === 'vsin' || type === 'isin' ? 50 : 1e3));
  else if (type === 'vpwl' && Array.isArray(p?.points)) per = Math.max(0, ...p!.points.map((q: any) => n(Array.isArray(q) ? q[0] : NaN)).filter(isFinite));
  if (!(per > 0) || !isFinite(per)) return undefined;
  const max = isFinite(v) && v > per ? 2 * Math.ceil(v / per) * per : per;
  return { min: 0, max: Number(max.toPrecision(6)) };
}

const numOf = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN);
/** the largest 1-2-5 value not above x */
const niceDown = (x: number) => { const d = Math.pow(10, Math.floor(Math.log10(x))); return [5, 2, 1].map(m => m * d).find(m => m <= x * 1.0001) ?? d; };
/** the smallest 1-2-5 value not below x */
const niceUp = (x: number) => { const d = Math.pow(10, Math.floor(Math.log10(x))); return [1, 2, 5, 10].map(m => m * d).find(m => m >= x * 0.9999) ?? d * 10; };

/** Sliders that are on by default for the waveform fields of the sources (the toggle beside a label still hides one). */
const SLIDER_ON: Record<string, string[]> = {
  vsin: ['freq', 'phase', 'offset'], isin: ['freq', 'phase', 'offset'],
  vsquare: ['freq', 'duty', 'rise', 'fall'],
  vpulse: ['period', 'width', 'rise', 'fall'],
  'vfunc:square': ['freq', 'duty', 'rise', 'fall'], 'ifunc:square': ['freq', 'duty', 'rise', 'fall'],
  'vfunc:sine': ['freq', 'phase', 'offset'], 'ifunc:sine': ['freq', 'phase', 'offset'],
};
export function sliderDefaultOn(type: string, variant: string | undefined, p: Record<string, any> | undefined, key: string): boolean {
  if (type === 'vfunc' || type === 'ifunc') {
    const w = String(p?.wave ?? variant ?? 'square');
    return !!SLIDER_ON[`${type}:${w === 'sin' ? 'sine' : w}`]?.includes(key);
  }
  return !!SLIDER_ON[type]?.includes(key);
}

/** Slider range for the waveform fields of a source: frequency 1 Hz ... 1 MHz (log), duty 0 ... 100 %, rise / fall
 *  1 ns ... just under half a period (log), phase ±180°, DC offset around the amplitude, pulse width 0 ... period.
 *  The range always takes in the present value v. undefined for any other field (the default range applies). */
export function sourceRange(type: string, key: string, p: Record<string, any> | undefined, v: number): { min: number; max: number; log: boolean } | undefined {
  const isSrc = ['vsin', 'isin', 'vsquare', 'vpulse', 'vfunc', 'ifunc'].includes(type);
  if (!isSrc) return undefined;
  const ok = isFinite(v);
  const per = type === 'vpulse' ? numOf(p?.period ?? 1e-5) : 1 / numOf(p?.freq ?? (type === 'vsin' || type === 'isin' ? 50 : 1e3));
  switch (key) {
    case 'freq': return { min: ok && v > 0 ? Math.min(1, Math.pow(10, Math.floor(Math.log10(v)))) : 1, max: ok && v > 0 ? Math.max(1e6, Math.pow(10, Math.ceil(Math.log10(v)))) : 1e6, log: true };
    case 'period': return { min: ok && v > 0 ? Math.min(1e-8, Math.pow(10, Math.floor(Math.log10(v)))) : 1e-8, max: ok && v > 0 ? Math.max(1, Math.pow(10, Math.ceil(Math.log10(v)))) : 1, log: true };
    case 'duty': return { min: 0, max: 1, log: false };
    case 'width': return per > 0 && isFinite(per) ? { min: 0, max: ok && v > per ? niceUp(v) : per, log: false } : undefined;
    case 'rise': case 'fall': {
      if (!(per > 0) || !isFinite(per)) return undefined;
      const max = Math.max(niceDown(per * 0.45), ok ? v : 0);
      const min = Math.min(1e-9, ok && v > 0 ? Math.pow(10, Math.floor(Math.log10(v))) : 1e-9);
      return min < max ? { min, max: Number(max.toPrecision(3)), log: max / min >= 100 } : undefined;
    }
    case 'phase': { const m = ok && Math.abs(v) > 180 ? 360 : 180; return { min: -m, max: m, log: false }; }
    case 'offset': {
      const base = Math.max(Math.abs(numOf(p?.amp ?? NaN)) || 0, Math.abs(numOf(p?.vpp ?? p?.ipp ?? NaN)) || 0, Math.abs(ok ? v : 0), type.startsWith('i') ? 1e-3 : 1);
      const m = niceUp(2 * base);
      return { min: -m, max: m, log: false };
    }
  }
  return undefined;
}

/** Values far outside anything the part can be (beyond a real component, not just an unusual one), per "type.key".
 *  Not refused (a model may want an extreme on purpose): the field warns under the value. */
const SOFT: Record<string, [number, number]> = {
  'res.r': [1e-6, 1e12], 'pot.r': [1e-3, 1e12],
  'cap.c': [1e-15, 1e4], 'ind.l': [1e-12, 1e3],
  'vdc.v': [-1e5, 1e5], 'battery.v': [0, 1e4], 'idc.i': [-1e4, 1e4],
  'vsin.freq': [0, 1e12], 'isin.freq': [0, 1e12],
};
export function softRange(type: string, key: string): [number, number] | undefined {
  return SOFT[`${type}.${key}`];
}
/** The warning for a value outside the soft range of its field, or null (a non-number says nothing here). */
export function rangeWarning(range: [number, number] | undefined, v: number, unit = ''): string | null {
  if (!range || !isFinite(v)) return null;
  if (v > range[1] || v < range[0]) return trf('{value} is far outside what a real part can be ({low} to {high}). The simulation will run, but the result is not a circuit anyone can build.', { value: eng(v, unit), low: eng(range[0], unit), high: eng(range[1], unit) });
  return null;
}

/** The def with its hints filled in (own fields win). */
export function hinted(type: string, d: ParamDef): ParamDef {
  const h = HINTS[`${type}.${d.key}`] ?? HINTS[`*.${d.key}`];
  if (!h) return d;
  return { ...d, step: d.step ?? h.step, presets: d.presets ?? h.presets, limit: d.limit ?? h.limit };
}

/** Standard values to offer around v: an E-series over the decade below, of and above v; a list as given. */
export function presetValues(p: ParamDef['presets'], v: number): number[] {
  if (!p) return [];
  if (Array.isArray(p)) return p;
  const base = SERIES[p];
  const d = isFinite(v) && v > 0 ? Math.floor(Math.log10(v) + 1e-9) : 0;
  const out: number[] = [];
  for (let e = d - 1; e <= d + 1; e++) for (const m of base) out.push(Number((m * Math.pow(10, e)).toPrecision(3)));
  return out;
}

/** Why v is refused by the limit, or null. */
export function limitReason(l: ParamLimit | undefined, v: number, unit = ''): string | null {
  if (!l) return null;
  if (l.int && !Number.isInteger(v)) return tr('must be a whole number');
  if (l.gt !== undefined && !(v > l.gt)) return l.gt === 0 ? tr('must be above zero') : trf('must be above {limit}', { limit: eng(l.gt, unit) });
  if (l.ge !== undefined && !(v >= l.ge)) return l.ge === 0 ? tr('cannot be negative') : trf('must be at least {limit}', { limit: eng(l.ge, unit) });
  if (l.le !== undefined && !(v <= l.le)) return trf('must be at most {limit}', { limit: eng(l.le, unit) });
  return null;
}

/** What a field shows when its key is not set, for a field that can be left unset (else undefined): the def's own
 *  `unset` text, "∞" for an infinite default (no breakdown, no Early effect), "auto" for a derived one. */
export function unsetText(d: ParamDef): string | undefined {
  const text = d.unset ?? (d.def === Infinity ? '∞' : d.def === 'auto' ? 'auto' : undefined);
  return text === undefined ? undefined : tr(text);
}

/** A part's raw value for a field that can be unset counts as unset: missing, empty, or the word auto. */
export function isUnsetRaw(raw: unknown): boolean {
  return raw === undefined || raw === null || (typeof raw === 'string' && /^\s*(auto)?\s*$/i.test(raw));
}

/** a 0 / 1 choice reads No / Yes (a model level 1 / 2 / 3 stays numbers) */
export const yesNo = (o: string[]) => o.length === 2 && o.includes('0') && o.includes('1');
