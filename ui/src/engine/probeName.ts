// A probe's name and colour, one source of truth for every view (schematic tag, live scope, pop-outs, Logic, the
// Analysis view of every analysis, references, measurements, exports, the agent tools).
//  - `label` is the probe's automatic name ("V OUT", "I R1") and its identity: ids (p:<label>), scope options, the
//    traces of a run are keyed by it. It never changes when the user names the probe.
//  - `name` is the user's own name ("Gate drive"), shown instead of the label wherever the probe appears; absent =
//    the automatic name (old files are unchanged).
//  - `color` is the probe's colour, stored on the probe when it is made (assigned once), so adding or removing other
//    probes, extra traces in a plot or another result order never changes it. A probe from an older file without one
//    keeps the colour of its place in the list until a probe before it is removed (then its colour is written down).
// No engine imports: the tests load it in plain node (ui/tests/probe-names.test.mjs).
import type { BscProbe } from './types';

/** The trace colours, in the order new probes take them (tokens.css --tr1 .. --tr6). */
export const PROBE_COLOURS = ['var(--tr1)', 'var(--tr2)', 'var(--tr3)', 'var(--tr4)', 'var(--tr5)', 'var(--tr6)'];

/** The user's own name of a probe, or null when it has none. */
export function customName(probe: BscProbe | undefined | null): string | null {
  const name = probe && typeof probe.name === 'string' ? probe.name.trim() : '';
  return name ? name : null;
}

/** The name a probe shows everywhere: the user's own, else the automatic one. */
export const probeName = (probe: BscProbe): string => customName(probe) ?? probe.label;

/** A probe's own stored colour, or null. */
export function ownColour(probe: BscProbe): string | null {
  const colour = typeof probe.color === 'string' ? probe.color.trim() : '';
  return colour ? colour : null;
}

/** A probe's colour: its own, else the one of its place `position` in the probe list. */
export const probeColour = (probe: BscProbe, position: number): string => ownColour(probe) ?? PROBE_COLOURS[((position % PROBE_COLOURS.length) + PROBE_COLOURS.length) % PROBE_COLOURS.length];

/** The colour a new probe takes: the one of its place at the end of the list, unless another probe already shows that
 *  colour, then the first trace colour nobody shows (all six in use: by place). */
export function nextProbeColour(probes: readonly BscProbe[]): string {
  const usedColours = new Set(probes.map((probe, position) => probeColour(probe, position)));
  const colourByPlace = PROBE_COLOURS[probes.length % PROBE_COLOURS.length];
  if (!usedColours.has(colourByPlace)) return colourByPlace;
  return PROBE_COLOURS.find(colour => !usedColours.has(colour)) ?? colourByPlace;
}

/** New probes appended to `before` each get a stored colour (one given by the caller stays). */
export function withColours(before: readonly BscProbe[], made: BscProbe[]): BscProbe[] {
  const all: BscProbe[] = [...before];
  return made.map(probe => { const added = ownColour(probe) ? probe : { ...probe, color: nextProbeColour(all) }; all.push(added); return added; });
}

/** Probes left after some were removed: a probe without its own colour that would change colour (its place moved)
 *  gets the colour it showed written down, so removing a probe never recolours the others. */
export function keepColours(before: readonly BscProbe[], after: BscProbe[]): BscProbe[] {
  const coloursBefore = new Map<BscProbe, string>();
  before.forEach((probe, position) => { if (!ownColour(probe)) coloursBefore.set(probe, probeColour(probe, position)); });
  let coloursChanged = false;
  const afterWithColours = after.map((probe, position) => {
    const originalColour = coloursBefore.get(probe);
    if (!originalColour || originalColour === probeColour(probe, position)) return probe;
    coloursChanged = true;
    return { ...probe, color: originalColour };
  });
  return coloursChanged ? afterWithColours : after;
}

/** The probe a name refers to (the user's own name first, then the automatic one; case does not matter). */
export function probeByName(probes: readonly BscProbe[], name: string): BscProbe | undefined {
  const trimmedName = name.trim();
  if (!trimmedName) return undefined;
  const lowercaseName = trimmedName.toLowerCase();
  return probes.find(probe => customName(probe) === trimmedName) ?? probes.find(probe => probe.label === trimmedName)
    ?? probes.find(probe => customName(probe)?.toLowerCase() === lowercaseName) ?? probes.find(probe => probe.label.toLowerCase() === lowercaseName);
}

/** Names shown by more than one probe (a user's name that another probe shows too, as its own or automatic name),
 *  lower case. The pair of a voltage and a current probe that share one tag counts once. */
export function duplicateNames(probes: readonly BscProbe[]): Set<string> {
  const keysByLabel = new Map<string, Set<string>>();
  for (const probe of probes) {
    const label = probeName(probe).toLowerCase(), key = typeof probe.pair === 'string' && probe.pair ? 'pair:' + probe.pair : 'p:' + probe.label;
    const keys = keysByLabel.get(label) ?? new Set<string>(); keys.add(key); keysByLabel.set(label, keys);
  }
  return new Set([...keysByLabel].filter(([, keys]) => keys.size > 1).map(([label]) => label));
}

/** Why a name cannot be used for probe `probe` (another probe shows it), or null when it is free. */
export function nameClash(probes: readonly BscProbe[], probe: BscProbe, name: string): string | null {
  const lowercaseName = name.trim().toLowerCase();
  if (!lowercaseName) return null;
  const clashingProbe = probes.find(candidate => candidate !== probe && candidate.label !== probe.label && !(probe.pair && candidate.pair === probe.pair) && (probeName(candidate).toLowerCase() === lowercaseName || candidate.label.toLowerCase() === lowercaseName));
  return clashingProbe ? `Another probe is called ${probeName(clashingProbe)}${customName(clashingProbe) ? ` (${clashingProbe.label})` : ''}` : null;
}

/** The name to show for a result's trace name: a probe's label reads as the probe's name. Knows the wrappers the views
 *  put around a probe's label: a Bode plot's "|V OUT|" and "∠V OUT", a parameter step's "V OUT · R1.r = 1k" and a
 *  kept reference's "ref · V OUT". Anything else comes back as it is. */
export function shownName(name: string, probes: readonly BscProbe[]): string {
  if (!probes.some(probe => customName(probe))) return name;
  const one = (text: string): string => { const probe = probes.find(candidate => candidate.label === text); return probe ? probeName(probe) : text; };
  const bare = (text: string): string => {
    const wrapperMatch = /^([|∠])(.*?)(\|?)$/.exec(text);
    if (wrapperMatch && (wrapperMatch[1] === '∠' || wrapperMatch[3] === '|')) { const innerText = bare(wrapperMatch[2]); return innerText === wrapperMatch[2] ? text : wrapperMatch[1] + innerText + wrapperMatch[3]; }
    const directName = one(text);
    if (directName !== text) return directName;
    if (!text.includes(' · ')) return text;
    return text.split(' · ').map(one).join(' · ');
  };
  return bare(name);
}

/** The probe behind a result's trace name ("V OUT", "|V OUT|", "V OUT · R1.r = 1k"), when there is one: its label. */
export function probeOfTrace(name: string, probes: readonly BscProbe[]): BscProbe | undefined {
  const wrapperMatch = /^[|∠](.*?)\|?$/.exec(name);
  const bareName = wrapperMatch ? wrapperMatch[1] : name;
  return probes.find(probe => probe.label === bareName) ?? probes.find(probe => probe.label === bareName.split(' · ')[0]);
}

/** An engine's signal name in the words the live scope and the probe tags use: "V(PWM)" reads "V PWM", "I(R1)" reads
 *  "I R1" (a probe placed there is named so too), inside a Bode plot's "|…|" / "∠…" as well. A difference "V(A,B)" and
 *  anything else stay as they are; the engine name stays the trace's key and its hint. */
export function wordName(name: string): string {
  const wrapperMatch = /^([|∠]?)(.*?)(\|?)$/.exec(name)!;
  const innerText = wrapperMatch[2];
  const signalMatch = /^([VI])\(([^(),]+)\)$/.exec(innerText);
  if (!signalMatch || (wrapperMatch[1] === '|') !== (wrapperMatch[3] === '|')) return name;
  return `${wrapperMatch[1]}${signalMatch[1]} ${signalMatch[2]}${wrapperMatch[3]}`;
}

/** The set ops that give probe `probe` the name `newName` (a voltage and current pair that shares one tag: both, as "V <name>"
 *  and "I <name>", so the tag reads the name and the two traces stay apart). Empty when nothing changes. */
export function renameOps(probes: readonly BscProbe[], probe: BscProbe, newName: string): { op: 'set'; id: string; key: 'name'; value: string | undefined }[] {
  const trimmedName = newName.trim();
  const members = typeof probe.pair === 'string' && probe.pair ? probes.filter(candidate => candidate.pair === probe.pair) : [probe];
  const hasSharedPairName = members.length > 1;
  const operations: { op: 'set'; id: string; key: 'name'; value: string | undefined }[] = [];
  for (const member of members) {
    const wantedName = !trimmedName ? undefined : hasSharedPairName ? `${member.kind === 'i' ? 'I' : 'V'} ${trimmedName.replace(/^[VI] (?=\S)/, '')}` : trimmedName;
    const value = wantedName === undefined || wantedName === member.label ? undefined : wantedName;
    if ((customName(member) ?? undefined) !== value) operations.push({ op: 'set', id: 'p:' + member.label, key: 'name', value });
  }
  return operations;
}

/** A text that starts with a probe's automatic name ("V OUT final", a tolerance run's measurement) with the probe's own
 *  name in its place ("Output ripple final"); anything else as it is. */
export function leadingName(text: string, probes: readonly BscProbe[]): string {
  let longestMatch: BscProbe | undefined;
  for (const probe of probes) if (customName(probe) && (text === probe.label || text.startsWith(probe.label + ' ')) && (!longestMatch || probe.label.length > longestMatch.label.length)) longestMatch = probe;
  return longestMatch ? probeName(longestMatch) + text.slice(longestMatch.label.length) : text;
}
