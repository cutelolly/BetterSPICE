// A power flag with a voltage (`v`) is an ideal DC source from its net to the main ground (0.6.1). The Rust engine adds the
// source itself while netlisting (crates/bs-engine/src/circuit.rs, power_sources); this is the same rule for the JS
// fallback engine and for the editor's checks and labels. A flag without `v` is only a net name, as before.
import type { BscDoc, BscPower, BscPart } from './types';

/** The flag's voltage in volts, or null for a plain flag, a ground flag and anything that is not a finite number. */
export function powerFlagVoltage(powerFlag: BscPower): number | null {
  if (powerFlag.style === 'gnd' || /^(gnd|0)$/i.test(powerFlag.net.trim())) return null;
  const rawVoltage = powerFlag.v;
  const voltage = typeof rawVoltage === 'number' ? rawVoltage : typeof rawVoltage === 'string' ? parseVoltageText(rawVoltage) : null;
  return voltage !== null && Number.isFinite(voltage) ? voltage : null;
}

/** "5V", "+3.3V", "-12 V", "3V3", "5" (digits only counts when `allowBareNumber`) to volts; null when the text is not a voltage. */
export function parseVoltageText(text: string, allowBareNumber = true): number | null {
  const trimmed = text.trim().replace(/\s+/g, '');
  let match = /^([+-]?\d+(?:\.\d+)?)[Vv]$/.exec(trimmed);
  if (match) return Number(match[1]);
  match = /^([+-]?)(\d+)[Vv](\d+)$/.exec(trimmed); // 3V3 = 3.3 V
  if (match) return Number(`${match[1]}${match[2]}.${match[3]}`);
  if (allowBareNumber && /^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return null;
}

/** A voltage the way a flag shows it: "+3.3V", "-12V", "+0.5V". */
export function formatFlagVoltage(voltage: number): string {
  const magnitude = Math.abs(voltage);
  const digits = magnitude >= 100 ? String(+magnitude.toPrecision(5)) : String(+magnitude.toPrecision(4));
  return `${voltage < 0 ? '-' : '+'}${digits}V`;
}

/** The part id of a net's implicit source, the same as the Rust engine's (circuit.rs power_source_id): a sign becomes a letter
 *  (`+` P, `-` N, so +5V and -5V are PWR_P5V and PWR_N5V, W1-01), anything else but letters, digits and `_` becomes `_`. */
export const powerSourceId = (net: string) =>
  `PWR_${net.trim().replace(/\+/g, 'P').replace(/-/g, 'N').replace(/[^A-Za-z0-9_]/gu, '_')}`;

export interface PowerConflict { net: string; a: { v: number; at: [number, number] }; b: { v: number; at: [number, number] } }

/** The nets whose flags give two voltages. */
export function powerConflicts(doc: BscDoc): PowerConflict[] {
  const firstVoltageByNet = new Map<string, { v: number; at: [number, number] }>();
  const conflicts: PowerConflict[] = [];
  for (const powerFlag of doc.power || []) {
    const voltage = powerFlagVoltage(powerFlag);
    if (voltage === null) continue;
    const net = powerFlag.net.trim();
    const firstEntry = firstVoltageByNet.get(net);
    if (!firstEntry) firstVoltageByNet.set(net, { v: voltage, at: [powerFlag.at[0], powerFlag.at[1]] });
    else if (Math.abs(firstEntry.v - voltage) > 1e-12 * Math.max(1, Math.abs(firstEntry.v), Math.abs(voltage)) && !conflicts.some(conflict => conflict.net === net)) conflicts.push({ net, a: firstEntry, b: { v: voltage, at: [powerFlag.at[0], powerFlag.at[1]] } });
  }
  return conflicts;
}

/** The document with one `vdc` (and its ground) per net whose flags carry a voltage; the same object when none does. */
export function withPowerSources(doc: BscDoc): BscDoc {
  const netsWithSource = new Set<string>();
  const addedParts: BscPart[] = [];
  let groundOffset = 0;
  for (const powerFlag of doc.power || []) {
    const voltage = powerFlagVoltage(powerFlag);
    const net = powerFlag.net.trim();
    if (voltage === null || netsWithSource.has(net)) continue;
    netsWithSource.add(net);
    const groundPoint: [number, number] = [-1_000_000 - groundOffset, -1_000_000];
    groundOffset++;
    addedParts.push({ id: powerSourceId(net), type: 'vdc', pins: [[powerFlag.at[0], powerFlag.at[1]], groundPoint], p: { v: voltage } } as BscPart);
    addedParts.push({ id: `${powerSourceId(net)}_G`, type: 'gnd', pins: [groundPoint], p: {} } as BscPart);
  }
  return addedParts.length ? { ...doc, parts: [...doc.parts, ...addedParts] } : doc;
}
