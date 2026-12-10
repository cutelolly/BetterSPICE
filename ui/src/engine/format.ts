// Engineering-notation formatting and parsing ("4.7k" -> 4700).
export const TS = ' '; // thin space between figure and unit

const SI_PREFIXES: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];

export function eng(value: number, unit = '', digits = 3): string {
  if (typeof value !== 'number' || !isFinite(value)) return '–';
  const magnitude = Math.abs(value);
  if (magnitude < 1e-13) return '0' + TS + unit;
  for (const [scale, prefix] of SI_PREFIXES) {
    if (magnitude >= scale * 0.9995) {
      let formatted = (value / scale).toPrecision(digits);
      // beyond the largest prefix (a runaway current of 9e57 A): an exponent, not toFixed's 58-digit string that
      // overflowed the Measurements table; below 1000 of the prefix toPrecision only uses an exponent for 1000 itself
      if (formatted.indexOf('e') >= 0) {
        if (magnitude >= scale * 1e3) return value.toExponential(Math.max(0, digits - 1)).replace('e+', 'e') + TS + unit;
        formatted = (value / scale).toFixed(0);
      }
      return formatted + TS + prefix + unit;
    }
  }
  return (value / 1e-12).toPrecision(digits) + TS + 'p' + unit;
}

/** Compact value for labels: trailing zeros stripped ("470 µF", "2.2 kΩ"). */
export function engv(value: number | string, unit = ''): string {
  // a value written as text ("10n", "100k": an agent's edit or a hand-written file) is read as the engine reads it, so the
  // schematic shows it instead of "–"; text that is not a number is shown as it is
  if (typeof value === 'string') { const numeric = engineValue(value); if (!isFinite(numeric)) return value.trim() || '–'; value = numeric; }
  // a part value below 0.1 pF is femto (a 50 fF parasitic or MEMS capacitor): eng() reads anything under 1e-13 as zero,
  // right for a measured current or voltage but not for a value somebody typed
  const magnitude = Math.abs(value);
  const formatted = magnitude < 1e-13 && magnitude >= 1e-16 ? (value / 1e-15).toPrecision(3) + TS + 'f' + unit : eng(value, unit, 3);
  return formatted.replace(/\.0+(?= )/, '').replace(/(\.\d*?)0+(?= )/, '$1');
}

/** SI prefix letter -> power of ten. Case matters only for M (mega) vs m (milli); "meg" is mega in any case (SPICE style). */
const SI_PREFIX_EXPONENTS: Record<string, number> = { T: 12, t: 12, G: 9, g: 9, M: 6, k: 3, K: 3, m: -3, u: -6, U: -6, 'µ': -6, 'μ': -6, n: -9, N: -9, p: -12, P: -12, f: -15 };
/** "4k7", "2u2", "1R5": the prefix letter doubles as the decimal point (resistor / capacitor code). */
const EMBEDDED_PREFIX_PATTERN = /^([-+]?\d+)([mM][eE][gG]|[TtGgMkKmuUnNpPfµμRr])(\d+)([^\d.,]*)$/;
const PLAIN_NUMBER_PATTERN = /^([-+]?(?:\d+\.?\d*|\.\d+))(?:[eE]([-+]?\d+))?([mM][eE][gG]|[mM][iI][lL]|[TtGgMkKmuUnNpPfµμ])?([^\d.,]*)$/;

/**
 * Parse "4.7k", "10u", "2.2 MΩ", "1e-3", "1meg", "4k7" (= 4.7 k), "10mil". M is mega, m is milli ("1M" = 1e6, "1m" = 1e-3),
 * "meg" is mega in any case, u / U / µ / μ are micro; a trailing unit ("F", "Hz", "V", "Ω") is ignored.
 * Returns NaN for anything that is not a number ("abc", "1,5", "1.2.3", "12/3").
 */
export function parseEng(text: string): number {
  const trimmed = String(text ?? '').trim().replace(/\s+/g, '');
  const embeddedMatch = EMBEDDED_PREFIX_PATTERN.exec(trimmed);
  if (embeddedMatch) {
    const exponent = /^[rR]$/.test(embeddedMatch[2]) ? 0 : SI_PREFIX_EXPONENTS[/^[mM][eE][gG]$/.test(embeddedMatch[2]) ? 'M' : embeddedMatch[2]];
    if (exponent !== undefined) return parseFloat(`${embeddedMatch[1]}.${embeddedMatch[3]}e${exponent}`);
  }
  const plainMatch = PLAIN_NUMBER_PATTERN.exec(trimmed);
  if (!plainMatch) return NaN;
  // "mil" is a thousandth of an inch, as in SPICE (it read as milli: "10mil" was 10 m)
  if (plainMatch[3] && /^mil$/i.test(plainMatch[3])) return parseFloat(`${plainMatch[1]}e${plainMatch[2] ? Number(plainMatch[2]) : 0}`) * 25.4e-6;
  const prefixExponent = plainMatch[3] ? SI_PREFIX_EXPONENTS[/^[mM][eE][gG]$/.test(plainMatch[3]) ? 'M' : plainMatch[3]] : 0;
  // scaling by the decimal exponent (not by multiplying) keeps "4.7u" exactly 4.7e-6
  return parseFloat(`${plainMatch[1]}e${(plainMatch[2] ? Number(plainMatch[2]) : 0) + prefixExponent}`);
}

const DECIMAL_NUMBER_PATTERN = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const ENGINE_PREFIX_SCALE: Record<string, number> = { t: 1e12, g: 1e9, k: 1e3, m: 1e-3, u: 1e-6, 'µ': 1e-6, n: 1e-9, p: 1e-12, f: 1e-15 };
/**
 * A part value stored as text in the circuit ("10n", "100k": a hand-written file or an agent's set_param), read exactly as
 * the engine reads it (bs-engine params.rs parse_value, Part::num), so what the schematic, the Inspector and the
 * Measurements table show is what is simulated. This is SPICE style, unlike parseEng (typed values): the letter after the
 * number is the scale in either case ("1M" is 1 milli, "1meg" is mega, "1F" is femto) and the rest is ignored ("4k7" is
 * 4 k, "2.2 k" is 2.2), as ngspice reads a parameter. The value of a resistor, capacitor or inductor (`kind` res / cap /
 * ind with `key` r / c / l) reads RKM text as ngspice's R, C and L lines do ("4k7" is 4.7 k: params.rs part_value).
 * NaN where the engine uses the part's default instead (empty text, not a number, inf, nan).
 */
export function engineValue(text: string, kind?: string, key?: string): number {
  if (kind && key && RKM_PARAMETER_KEYS[kind] === key) return rkmValue(text, kind === 'res');
  const trimmed = String(text ?? '').trim();
  if (DECIMAL_NUMBER_PATTERN.test(trimmed)) return Number(trimmed);
  const lowercaseText = trimmed.replace(/[A-Z]/g, character => character.toLowerCase());
  let numberEnd = 0;
  while (numberEnd < lowercaseText.length && /[0-9.+\-e]/.test(lowercaseText[numberEnd])) numberEnd++;
  const numberText = lowercaseText.slice(0, numberEnd), suffix = lowercaseText.slice(numberEnd);
  if (!DECIMAL_NUMBER_PATTERN.test(numberText)) return NaN;
  const value = Number(numberText) * (suffix.startsWith('meg') ? 1e6 : suffix.startsWith('mil') ? 25.4e-6 : ENGINE_PREFIX_SCALE[suffix[0]] ?? 1);
  return isFinite(value) ? value : NaN;
}

/** The value of a resistor, capacitor or inductor: ngspice reads RKM text there (and only there). */
const RKM_PARAMETER_KEYS: Record<string, string> = { res: 'r', cap: 'c', ind: 'l' };
const RKM_PREFIX_SCALE: Record<string, number> = { ...ENGINE_PREFIX_SCALE, r: 1 };
/**
 * The value of a resistor, capacitor or inductor as ngspice reads it on an R, C or L line (bs-engine params.rs parse_rkm):
 * the scale letter may also be the decimal point, "4k7" is 4.7 k, "1.5k7" 1.57 k, "2R2" and "R5" 2.2 and 0.5, "1meg5"
 * 1.5 meg; `mil` takes no digits after it; in a resistor value `f` is no scale ("4F7" is 4). Junk after the number that is
 * not a letter ("1.2.3", "2..2") is no value. ui/tests/value-text-table.json holds ngspice-47's readings.
 */
function rkmValue(text: string, isResistor: boolean): number {
  const trimmed = String(text ?? '').trim();
  if (DECIMAL_NUMBER_PATTERN.test(trimmed)) return Number(trimmed);
  const lowercaseText = trimmed.toLowerCase();
  const leadingRMatch = /^([-+]?)r(\d+)/.exec(lowercaseText);
  if (leadingRMatch) return Number(`${leadingRMatch[1]}0.${leadingRMatch[2]}`);
  const match = /^([-+]?(?:\d+\.?\d*|\.\d+))(e[-+]?\d+)?(.*)$/.exec(lowercaseText);
  if (!match) return NaN;
  const [, mantissa, exponentText, remainder] = match;
  if (remainder && !/^\p{L}/u.test(remainder)) return NaN;
  const prefixScale = remainder.startsWith('meg') ? ['meg', 1e6] as const : remainder.startsWith('mil') ? ['mil', 25.4e-6] as const
    : remainder[0] && remainder[0] in RKM_PREFIX_SCALE && !(isResistor && remainder[0] === 'f') ? [remainder[0], RKM_PREFIX_SCALE[remainder[0]]] as const : null;
  const value = Number(mantissa + (exponentText ?? ''));
  if (!prefixScale) return isFinite(value) ? value : NaN;
  const digits = /^\d+/.exec(remainder.slice(prefixScale[0].length))?.[0];
  const scaledValue = exponentText || !digits || prefixScale[0] === 'mil' ? value * prefixScale[1] : Number(mantissa + (mantissa.includes('.') ? '' : '.') + digits) * prefixScale[1];
  return isFinite(scaledValue) ? scaledValue : NaN;
}

/** A part parameter as the engine reads it (Part::num): a number, true / false as 1 / 0, text as engineValue (the RKM rules
 *  for the value of a resistor, capacitor or inductor when `kind` and `key` say it is one), else `fallback`. */
export function partNum(value: unknown, fallback: number, kind?: string, key?: string): number {
  if (typeof value === 'number') return isFinite(value) ? value : fallback;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') { const numeric = engineValue(value, kind, key); return isFinite(numeric) ? numeric : fallback; }
  return fallback;
}
