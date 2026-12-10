// One probe, a chosen quantity: voltage, current or both. A "both" probe is stored as two ordinary probes (a voltage
// probe and a current probe) that share a `pair` id, so every consumer (the live scope, the analyses, the MCP tools,
// older builds) sees the same two probes it always has, and an old build opens a new file with at least the voltage and
// the current. The first of the two in the list is the primary: it carries the tag on the canvas and the tag choice.
// Fields added to a probe (all optional, ignored by older builds):
//   pair     id shared by the voltage and the current probe of one probe
//   tagShow  on the primary: which of the pair the tag reads, 'v' | 'i' | 'vi' (default both)
//   noScope  on a member: it is measured (analyses use it) but not drawn on the live scope
import type { BscDoc, BscProbe, Pt } from './types';
import { probePin } from './probe';

export type Quantity = 'v' | 'i' | 'vi';
const isCurrentProbe = (probe: BscProbe) => probe.kind === 'i';
type PointToNet = (point: Pt) => number | undefined;

/** The other member of a probe's pair, if it has one. */
export function companion(probes: readonly BscProbe[], probe: BscProbe): BscProbe | undefined {
  const pairId = probe.pair;
  return typeof pairId === 'string' && pairId ? probes.find(candidate => candidate !== probe && candidate.pair === pairId && isCurrentProbe(candidate) !== isCurrentProbe(probe)) : undefined;
}
/** What one probe measures: its own quantity, both when it has a companion. */
export function quantityOf(probes: readonly BscProbe[], probe: BscProbe): Quantity {
  return companion(probes, probe) ? 'vi' : isCurrentProbe(probe) ? 'i' : 'v';
}
/** The member that carries the tag: the first of its pair in the list (a probe without a pair is its own primary). */
export function isPrimary(probes: readonly BscProbe[], probe: BscProbe): boolean {
  const other = companion(probes, probe);
  return !other || probes.indexOf(probe) < probes.indexOf(other);
}
/** The probes whose values the tag of primary `probe` reads, voltage first. */
export function tagMembers(probes: readonly BscProbe[], probe: BscProbe): BscProbe[] {
  const other = companion(probes, probe);
  const members = other ? [probe, other].sort((first, second) => Number(isCurrentProbe(first)) - Number(isCurrentProbe(second))) : [probe];
  const selected = probe.tagShow === 'v' ? members.filter(member => !isCurrentProbe(member)) : probe.tagShow === 'i' ? members.filter(isCurrentProbe) : members;
  return selected.length ? selected : members;
}
/** The probes the live scope draws (a member marked noScope is measured but not drawn). */
export const onScope = (probe: BscProbe) => probe.noScope !== true;

export type CurrentOffer = { part: string } | { why: string };
/** The part whose current a probe at grid point `at` can show: a pin of a two-pin part, or a net with exactly two pins
 *  where one is such a part. `pointToNet` maps a grid point to its net. Else the reason there is no single current path. */
export function currentOffer(doc: BscDoc, pointToNet: PointToNet, at: Pt): CurrentOffer {
  const isTwoPinPart = (part: BscDoc['parts'][number]) => part.pins.length === 2 && part.type !== 'gnd';
  const partAtPin = doc.parts.find(part => isTwoPinPart(part) && part.pins.some(pin => pin[0] === at[0] && pin[1] === at[1]));
  if (partAtPin) return { part: partAtPin.id };
  const net = pointToNet(at);
  if (net === undefined) return { why: 'There is no wire or pin here to measure a current in.' };
  const partsOnNet: BscDoc['parts'][number][] = [];
  for (const part of doc.parts) if (part.type !== 'gnd') for (const pin of part.pins) if (pointToNet(pin) === net) partsOnNet.push(part);
  if (partsOnNet.length === 2) { const twoPinPart = partsOnNet.find(isTwoPinPart); if (twoPinPart) return { part: twoPinPart.id }; }
  return { why: partsOnNet.length < 2 ? 'Only one part pin is on this net, so no current flows here.' : `${partsOnNet.length} part pins meet on this net, so there is no single current path. Probe a part pin to get its current.` };
}

/** The point a probe measures its voltage at, and the part whose current it can measure. */
function endpoints(doc: BscDoc, probe: BscProbe, pointToNet: PointToNet): { at?: Pt; part?: string; why?: string } {
  if (probe.kind === 'vd') return { at: probe.at, why: 'A difference probe measures voltage only.' };
  // a part's physical quantity is neither a voltage nor a current: nothing to switch it to
  if (probe.kind === 'q') return { why: 'This probe shows a physical quantity of its part.' };
  if (isCurrentProbe(probe)) { const part = doc.parts.find(candidate => candidate.id === probe.part); return { at: part?.pins[probePin(probe)] ?? part?.pins[0], part: probe.part }; } // (the pin the current is read at: its voltage is that pin's)
  if (!probe.at) return { why: 'This probe has no point.' };
  const currentEntry = currentOffer(doc, pointToNet, probe.at);
  return 'part' in currentEntry ? { at: probe.at, part: currentEntry.part } : { at: probe.at, why: currentEntry.why };
}

/** What a probe can be switched to: voltage, current, and the reason when current is not offered. */
export function offerFor(doc: BscDoc, probe: BscProbe, pointToNet: PointToNet): { v: boolean; i: boolean; why: string } {
  const endpoint = endpoints(doc, probe, pointToNet);
  return { v: !!endpoint.at, i: !!endpoint.part, why: endpoint.part ? '' : endpoint.why ?? 'No single current path here.' };
}

/** Ops that make probe `p` measure quantity `q`. `voltageLabel(at)` names a new voltage probe, `newPair()` makes a pair id.
 *  The reason, instead of ops, when the point has no single current path. */
export function quantityOps(doc: BscDoc, probe: BscProbe, quantity: Quantity, pointToNet: PointToNet, voltageLabel: (at: Pt, part?: string) => string, newPair: () => string): { ops: any[] } | { why: string } {
  const probes = doc.probes;
  if (quantity === quantityOf(probes, probe)) return { ops: [] };
  const endpoint = endpoints(doc, probe, pointToNet);
  const wantVoltage = quantity !== 'i', wantCurrent = quantity !== 'v';
  if (wantCurrent && !endpoint.part) return { why: endpoint.why ?? 'No single current path here.' };
  if (wantVoltage && !endpoint.at) return { why: 'No point to measure a voltage at.' };
  const probeOpId = (target: BscProbe) => 'p:' + target.label;
  const companionProbe = companion(probes, probe);
  const members = companionProbe ? [probe, companionProbe] : [probe];
  const hasVoltage = members.some(member => !isCurrentProbe(member)), hasCurrent = members.some(isCurrentProbe);
  const pairId = wantVoltage && wantCurrent ? (probe.pair || newPair()) : '';
  const scope = probe.scope;
  const movedFields: Record<string, unknown> = { ...(probe.value === true ? { value: true } : {}), ...(Array.isArray(probe.tag) ? { tag: probe.tag } : {}) };
  const addedProbes: BscProbe[] = [];
  if (wantVoltage && !hasVoltage) addedProbes.push({ label: voltageLabel(endpoint.at!, endpoint.part), kind: 'v', at: endpoint.at, ...(scope !== undefined ? { scope } : {}) });
  if (wantCurrent && !hasCurrent) addedProbes.push({ label: `I ${endpoint.part}`, kind: 'i', part: endpoint.part, ...(scope !== undefined ? { scope } : {}) });
  const removedProbes = members.filter(member => (isCurrentProbe(member) ? !wantCurrent : !wantVoltage));
  const keptProbes = members.filter(member => !removedProbes.includes(member));
  const ops: any[] = [];
  // a probe that has nothing left to carry its tag passes it to the new one
  addedProbes.forEach((addedProbe, addIndex) => ops.push({ op: 'probe', probe: { ...addedProbe, ...(pairId ? { pair: pairId } : {}), ...(!keptProbes.length && addIndex === 0 ? movedFields : {}) } }));
  for (const keptProbe of keptProbes) {
    if (pairId && keptProbe.pair !== pairId) ops.push({ op: 'set', id: probeOpId(keptProbe), key: 'pair', value: pairId });
    if (!pairId) for (const key of ['pair', 'noScope', 'tagShow']) if (keptProbe[key] !== undefined) ops.push({ op: 'set', id: probeOpId(keptProbe), key, value: undefined });
  }
  if (removedProbes.includes(probe) && keptProbes.length) for (const [key, value] of Object.entries(movedFields)) ops.push({ op: 'set', id: probeOpId(keptProbes[0]), key, value });
  if (removedProbes.length) ops.push({ op: 'del', ids: removedProbes.map(probeOpId) });
  return { ops };
}

/** Ops for the scope choice of a probe: which members the live scope draws. */
export function scopeOps(probes: readonly BscProbe[], probe: BscProbe, quantity: Quantity): any[] {
  const other = companion(probes, probe), members = other ? [probe, other] : [probe];
  return members.map(member => ({ op: 'set', id: 'p:' + member.label, key: 'noScope', value: (isCurrentProbe(member) ? quantity === 'v' : quantity === 'i') ? true : undefined }));
}
export function scopeChoice(probes: readonly BscProbe[], probe: BscProbe): Quantity {
  const other = companion(probes, probe), members = other ? [probe, other] : [probe];
  const shown = members.filter(onScope);
  const showsVoltage = shown.some(member => !isCurrentProbe(member)), showsCurrent = shown.some(isCurrentProbe);
  return showsVoltage && showsCurrent ? 'vi' : showsCurrent ? 'i' : 'v';
}

/** The probe to keep selected after probe `p` was switched to another quantity (`before`, `after`: the probe lists around the
 *  change): `p` itself when it is still there, else the member of its pair that is left, else the probe the change added. Null:
 *  none (the probe was deleted). Voltage to current removes the voltage probe the user had selected; the choice must not
 *  lose the selection with it. */
export function selectionAfter(before: readonly BscProbe[], after: readonly BscProbe[], probe: BscProbe): string | null {
  if (after.some(candidate => candidate.label === probe.label)) return 'p:' + probe.label;
  const companionProbe = companion(before, probe), labelsBefore = new Set(before.map(candidate => candidate.label));
  const remaining = after.find(candidate => (companionProbe && candidate.label === companionProbe.label) || !labelsBefore.has(candidate.label));
  return remaining ? 'p:' + remaining.label : null;
}
