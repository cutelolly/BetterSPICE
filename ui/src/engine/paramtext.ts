// Numbers written as text in an op ("10n", "100k"): what a part parameter stores (pure: editor/docops.ts and its test).
// The CLI's doc ops (crates/bs-cli/src/doc.rs param_number) follow the same rule.
import { engineValue } from './format';

/** A whole SPICE number: digits, an exponent, a scale (meg, mil, t g k m u n p f) and a unit in letters ("10n", "4.7 kOhm", "5V"). */
const SPICE_NUM = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*[a-zµΩ]*$/i;
/** Keys that name a model or its file, whatever their text looks like: a catalog id such as "7072060977862815" or
 *  "0954232024e4669c" reads as a SPICE number (about 750 catalog ids do), and stored as one the model is lost. */
export const MODEL_TEXT_KEYS = new Set(['model', 'modelId', 'modelLine', 'modelText', 'lib', 'libSource', 'title', 'pinout']);

/** The value to store for parameter `key` of part `id`: engineering text as the number the engine reads (SPICE rules,
 *  engineValue). `numeric`: the part's catalog has the key as a number; `text`: some part keeps text under this key.
 *  Text that is not a number is refused for a numeric parameter and kept for any other key; "auto" is kept (the word some
 *  numeric parameters take for "work it out": a gate's tpd, a diode's is, a winding ratio). Non-text values pass. */
export function storedParam(value: unknown, numeric: boolean, text: boolean, id: string, key: string, kind?: string): unknown {
  if (typeof value !== 'string' || /^auto$/i.test(value.trim()) || MODEL_TEXT_KEYS.has(key)) return value;
  if (!numeric && (text || !SPICE_NUM.test(value.trim()))) return value;
  const parsed = engineValue(value, kind, key);
  if (isFinite(parsed)) return parsed;
  throw new Error(`${id}.${key} is a number: "${value}" is not one. Write it as 10n, 100k, 4.7u, 2.2meg or 1e-9 (SPICE scale letters), or null to clear it.`);
}
