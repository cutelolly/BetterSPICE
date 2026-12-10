// Probe values from a frame (pure: used by the live view, the offline analyses and their workers).
import type { BscDoc, BscProbe, Frame, Pt } from './types';
import { pkey } from './types';
import { bypassOf } from '../editor/bypass';
import { readoutUnit } from '../panels/inspector/ext-readouts';

/** Value of a probe in a frame (NaN when it cannot be resolved). `doc` is the document the frame belongs to. */
export function probeValue(probe: BscProbe, frame: Frame, doc: BscDoc): number {
  const voltageAt = (at?: Pt) => { if (!at) return NaN; const net = frame.netOfPoint.get(pkey(at[0], at[1])); return net === undefined ? NaN : frame.nodeV[net]; };
  if (probe.kind === 'v') return voltageAt(probe.at);
  if (probe.kind === 'vd') return voltageAt(probe.at) - voltageAt(probe.ref);
  // a bypassed part is not simulated: its current is no number, never the 0 A of a part the engine left out
  if (probe.kind === 'i') { const partIndex = doc.parts.findIndex(candidate => candidate.id === probe.part); if (partIndex >= 0 && bypassOf(doc.parts[partIndex])) return NaN; const pinCurrents = partIndex >= 0 ? frame.pinI[partIndex] : undefined; return pinCurrents ? pinCurrents[probePin(probe)] ?? NaN : NaN; }
  // a physical quantity: the part's readout in the frame (Frame.extra, the engine's Device::readouts)
  if (probe.kind === 'q') { if (!probe.part || !probe.q || bypassOf(doc.parts.find(candidate => candidate.id === probe.part))) return NaN; const readout = frame.extra?.[probe.part]?.[probe.q]; return typeof readout === 'number' ? readout : NaN; }
  return NaN;
}

/** True for a probe of a part's physical quantity (`kind: 'q'`: `part` and the readout key `q`). */
export const isQtyProbe = (probe: BscProbe): boolean => probe.kind === 'q' && typeof probe.part === 'string' && typeof probe.q === 'string' && probe.q !== '';

/** The engine's signal name of a quantity probe: `@M1[rpm]` (bs-engine readouts.rs). */
export const qtySignal = (part: string, quantity: string): string => `@${part}[${quantity}]`;

/** The unit of a probe's value: A for a current, V for a voltage, the readout's unit for a quantity ("rpm", "°C",
 *  "" for a state or a fraction). `doc` gives the part's type (some keys mean other things on other types). */
export function probeUnit(probe: BscProbe, doc?: BscDoc): string {
  if (probe.kind === 'i') return 'A';
  if (probe.kind === 'q') return readoutUnit(doc?.parts.find(candidate => candidate.id === probe.part)?.type ?? '', probe.q ?? '');
  return 'V';
}

/** The pin a current probe reads (`pin`, an index into the part's pins in docs/DEVICES.md order), 0 when not set. */
export function probePin(probe: BscProbe): number {
  const pin = probe.pin;
  return typeof pin === 'number' && Number.isInteger(pin) && pin >= 0 ? pin : 0;
}

/** The bypass of the part a current probe reads ('open' / 'short'), null for any other probe (editor/bypass.ts). */
export function probeBypass(probe: BscProbe, doc: BscDoc): 'open' | 'short' | null {
  return (probe.kind === 'i' || probe.kind === 'q') && probe.part ? bypassOf(doc.parts.find(candidate => candidate.id === probe.part)) : null;
}
