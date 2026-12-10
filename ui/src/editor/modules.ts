// Modules: a sheet box with named pins seen as a part of the schematic. Pure analysis for the create dialog and the
// pin window (no signals, no editor): what a selection would give as pins, a guess of each pin's direction and why, and
// for a placed module: each pin's tie inside, what it joins outside, and the nets inside a pin could be tied to.
//
// Direction is a LABEL (how a pin is drawn, sorted and monitored); it never changes the solved circuit. A pin marked
// out can still carry current either way, and a file without directions reads every pin as "both".
import type { BscDoc, BscSheet, BscSheetPin, PinDir, Pt } from '../engine/types';
import { pkey, sheetPinAt, isBusName } from '../engine/types';
import { buildTopology } from '../engine/topology';
import { CATALOG } from './symbols/catalog';
import { devicePinNames } from './symbols/index';
import { subcircuitFromSelection, pinTiePoints, netAtPoint, type ModulePlan, type PinSide } from './docops';

export const DIR_NAME: Record<PinDir, string> = { in: 'Input', out: 'Output', io: 'Both' };
export const SIDE_NAME: Record<PinSide, string> = { l: 'Left', r: 'Right', t: 'Top', b: 'Bottom' };
/** The direction of a pin: a file from before directions has none, which reads as both. */
export const dirOf = (p: { dir?: unknown }): PinDir => (p.dir === 'in' || p.dir === 'out' ? p.dir : 'io');
/** The sentence that goes wherever a user reads about directions. */
export const DIR_NOTE = 'Direction is a label: it changes how a pin is drawn, sorted and monitored, never the solved circuit. A pin marked output can still carry current in either direction.';

/* ------------------------------------------------------------ direction guess */
type Role = 'drive' | 'load' | 'passive';
const OUT_RE = /^(out\d*|output|y\d*|q\d*|qn|q̅|qb|dout\d*|do\d*|o\d*|co|cout|sum|vo|vout|sw|lx|oa|ob)$/i;
const IN_RE = /^(in\d*|input|in[+−-]|inp|inn|ain\d*|din\d*|clk\d*|clock|en|enable|oe|cs|sel\d*|set|reset|rst|trig|thr|ctrl|cont|dis|fb|ref|sense|vin|j|k|d\d*|a\d*|b\d*|s|r)$/i;

/** Does this pin of a part drive its net, read it, or neither? Sources drive; ICs by their pin names; a transistor's gate or
 *  base reads; passive parts are neither. */
export function pinRole(part: { type: string; variant?: string; p?: Record<string, any>; pins?: Pt[] }, pin: number): Role {
  const info = CATALOG[part.type];
  if (!info || part.type === 'gnd') return 'passive';
  if (info.family === 'source') return 'drive';
  if (info.family === 'passive') return 'passive';
  let nm = '';
  try { nm = String(devicePinNames(part as never)[pin] ?? '').trim(); } catch { /* a part without pin names */ }
  if (info.family === 'semi') return /^(g|gate|b|base)$/i.test(nm) ? 'load' : 'passive';
  if (OUT_RE.test(nm)) return 'drive';
  if (IN_RE.test(nm)) return 'load';
  return 'passive';
}

export interface DirGuess { dir: PinDir; why: string }
/** Direction of a net as the parts of the selection use it: driven inside = output, read inside = input, else both. */
export function guessDir(doc: BscDoc, net: number, inside: Set<string>): DirGuess {
  const t = buildTopology(doc);
  if (net === 0 && t.hasGround) return { dir: 'io', why: 'ground' };
  const drive: string[] = [], load: string[] = [], passive: string[] = [], outsideDrive: string[] = [];
  doc.parts.forEach((p, i) => {
    if (!inside.has(p.id)) {
      // outside the selection: something that drives the net from there makes it an input of the module
      p.pins.forEach((_, j) => { if (t.pinNets[i][j] === net && pinRole(p, j) === 'drive') outsideDrive.push(`${p.id}${p.pins.length > 2 ? ' ' + (() => { try { return String(devicePinNames(p as never)[j] ?? ''); } catch { return ''; } })() : ''}`); });
      return;
    }
    p.pins.forEach((_, j) => {
      if (t.pinNets[i][j] !== net) return;
      const nm = (() => { try { return String(devicePinNames(p as never)[j] ?? ''); } catch { return ''; } })();
      const tag = `${p.id}${nm && p.pins.length > 2 ? ' ' + nm : p.pins.length > 1 ? ' pin ' + (j + 1) : ''}`;
      const r = pinRole(p, j);
      (r === 'drive' ? drive : r === 'load' ? load : passive).push(tag);
    });
  });
  // modules: a pin marked output drives the net, one marked input reads it (a direction set by the user is a fair clue)
  for (const sh of doc.sheets || []) for (const sp of sh.pins || []) {
    const q = sheetPinAt(sh, sp);
    if (t.netOf.get(pkey(q[0], q[1])) !== net || (sp.dir !== 'in' && sp.dir !== 'out')) continue;
    const tag = `${sh.id}.${sp.name}`;
    if (inside.has('sh:' + sh.id)) (sp.dir === 'out' ? drive : load).push(tag);
    else if (sp.dir === 'out') outsideDrive.push(tag);
  }
  const few = (l: string[]) => (l.length > 3 ? l.slice(0, 3).join(', ') + '…' : l.join(', '));
  if (drive.length) return { dir: 'out', why: `driven inside by ${few(drive)}` };
  if (outsideDrive.length) return { dir: 'in', why: `driven from outside by ${few(outsideDrive)}` };
  if (load.length) return { dir: 'in', why: `only read inside, by ${few(load)}` };
  return { dir: 'io', why: passive.length ? `only passive parts inside (${few(passive)}): nothing says which way it goes` : 'nothing inside says which way it goes' };
}

/* ------------------------------------------------------------ the create dialog's proposal */
export interface PlanRow {
  /** net id in the document being turned into a module */
  net: number;
  /** the proposed pin name (the net's label when it has one) */
  name: string;
  /** the net label that gave the name, '' when there is none */
  label: string;
  dir: PinDir;
  /** what the guess of the direction rests on */
  why: string;
  side: PinSide;
  /** true: the net also touches something outside the selection (it must become a pin, or the circuit would change) */
  crossing: boolean;
  /** the parts of the selection on the net, "R1 pin 2, C3 pin 1" */
  where: string;
}
export interface ModuleProposal { rows: PlanRow[]; candidates: PlanRow[]; groundNote: string }

function whereOf(doc: BscDoc, net: number, inside: Set<string>): string {
  const t = buildTopology(doc), out: string[] = [];
  doc.parts.forEach((p, i) => p.pins.forEach((_, j) => { if (inside.has(p.id) && t.pinNets[i][j] === net && p.type !== 'gnd') out.push(p.pins.length > 1 ? `${p.id} pin ${j + 1}` : p.id); }));
  for (const sh of doc.sheets || []) if (inside.has('sh:' + sh.id)) for (const sp of sh.pins || []) { const q = sheetPinAt(sh, sp); if (t.netOf.get(pkey(q[0], q[1])) === net) out.push(`${sh.id}.${sp.name}`); }
  return out.length > 4 ? out.slice(0, 4).join(', ') + ` (+${out.length - 4})` : out.join(', ');
}

/** A name for an unnamed net from the parts of the selection on it: the name of an IC pin ("OUT", "FB"), else the part and
 *  its pin ("U1_OUT", "R2_1"). Never one `used` already has, never a name that would join a net label of the sheet. */
function suggestName(doc: BscDoc, net: number, inside: Set<string>, used: Set<string>, taken: Set<string>, roleName?: () => string): string {
  const t = buildTopology(doc), cands: { part: string; pin: string; plain: boolean }[] = [];
  doc.parts.forEach((p, i) => p.pins.forEach((_, j) => {
    if (!inside.has(p.id) || t.pinNets[i][j] !== net || p.type === 'gnd') return;
    let nm = '';
    try { nm = String(devicePinNames(p as never)[j] ?? '').trim(); } catch { /* none */ }
    const fam = CATALOG[p.type]?.family;
    const word = nm.replace(/\+/g, 'P').replace(/[−-]/g, 'N').replace(/[^A-Za-z0-9_]/g, '');
    const meaningful = !!word && !/^\d+$/.test(word) && fam !== 'passive' && fam !== 'source' && p.pins.length > 2;
    cands.push({ part: p.id, pin: meaningful ? word : String(j + 1), plain: meaningful });
  }));
  const ok = (n: string) => !used.has(n) && !taken.has(n);
  for (const c of cands) if (c.plain && ok(c.pin.toUpperCase())) return c.pin.toUpperCase();
  // nothing on the net names it: IN1, OUT1, ... by the direction it was given
  if (roleName) for (let k = 0; k < 200; k++) { const n = roleName(); if (ok(n)) return n; }
  for (const c of cands) if (ok(`${c.part}_${c.pin}`)) return `${c.part}_${c.pin}`;
  for (let k = 1; ; k++) if (ok('NET' + k)) return 'NET' + k;
}

/**
 * What Ctrl+G would make of `ids`: the nets crossing the selection as proposed pins (names, directions with the reason,
 * sides: inputs left, outputs right, the rest facing their wiring), plus the nets wholly inside that could be pins too.
 * Throws the editor's own message when the selection cannot be made a module.
 */
export function proposeModule(doc: BscDoc, ids: string[], keep?: string[]): ModuleProposal {
  const plan: ModulePlan = { pins: [] };
  subcircuitFromSelection(doc, ids, 'Module', undefined, plan, keep);
  // the parts and modules of the selection
  const inside = new Set(ids.filter(i => doc.parts.some(p => p.id === i) || (doc.sheets || []).some(s => 'sh:' + s.id === i)));
  const t = buildTopology(doc);
  const used = new Set<string>();
  // every name a net label, flag or global of the sheet uses: a pin of that name could join it inside
  const taken = new Set<string>([...doc.labels.map(l => l.name.trim()), ...(doc.globals || []).map(g => g.name.trim()), ...(doc.power || []).map(p => p.net.trim())]);
  for (const p of plan.pins) if (p.label) used.add(p.name);
  const count = { in: 0, out: 0, io: 0 };
  const rows: PlanRow[] = plan.pins.map(p => {
    let g = guessDir(doc, p.net, inside);
    // nothing decides (only passive parts, no source, no outside driver): the wiring comes from the left, so the net is
    // the module's input; it leaves to the right, so it is an output. Marked as a guess by its reason.
    if (g.dir === 'io' && !/^ground/.test(g.why) && (p.side === 'l' || p.side === 'r')) g = { dir: p.side === 'l' ? 'in' : 'out', why: `nothing inside or outside drives it, so it is guessed from where its wiring runs (${p.side === 'l' ? 'from the left: input' : 'to the right: output'})` };
    const side: PinSide = g.dir === 'in' ? 'l' : g.dir === 'out' ? 'r' : p.side;
    const tag = g.dir === 'in' ? 'IN' : g.dir === 'out' ? 'OUT' : 'IO';
    const name = p.label || /^(gnd|0)$/i.test(p.name) ? p.name : suggestName(doc, p.net, inside, used, taken, () => `${tag}${++count[g.dir]}`);
    used.add(name);
    return { net: p.net, name, label: p.label, dir: g.dir, why: g.why, side, crossing: p.crossing, where: whereOf(doc, p.net, inside) };
  });
  const have = new Set(rows.map(r => r.net));
  const candidates: PlanRow[] = [];
  const seen = new Set<number>();
  doc.parts.forEach((p, i) => {
    if (!inside.has(p.id) || p.type === 'gnd') return;
    p.pins.forEach((_, j) => {
      const n = t.pinNets[i][j];
      if (n === undefined || have.has(n) || seen.has(n)) return;
      seen.add(n);
      const g = guessDir(doc, n, inside);
      const label = t.netNames.get(n) || '';
      const name = label && !used.has(label) ? label : suggestName(doc, n, inside, used, taken, () => `${g.dir === 'in' ? 'IN' : g.dir === 'out' ? 'OUT' : 'IO'}${++count[g.dir]}`);
      used.add(name);
      candidates.push({ net: n, name, label, dir: g.dir, why: g.why, side: g.dir === 'in' ? 'l' : g.dir === 'out' ? 'r' : 'r', crossing: false, where: whereOf(doc, n, inside) });
    });
  });
  // the nets between the modules of the selection can be pins too
  for (const sh of doc.sheets || []) {
    if (!inside.has('sh:' + sh.id)) continue;
    for (const sp of sh.pins || []) {
      const q = sheetPinAt(sh, sp), n = t.netOf.get(pkey(q[0], q[1]));
      if (n === undefined || have.has(n) || seen.has(n)) continue;
      seen.add(n);
      const g = guessDir(doc, n, inside), label = t.netNames.get(n) || '';
      let name = label && !used.has(label) ? label : `${sh.id}_${sp.name}`;
      for (let k = 2; used.has(name) || taken.has(name); k++) name = `${sh.id}_${sp.name}_${k}`;
      used.add(name);
      candidates.push({ net: n, name, label, dir: g.dir, why: g.why, side: g.dir === 'in' ? 'l' : 'r', crossing: false, where: whereOf(doc, n, inside) });
    }
  }
  const hasGnd = doc.parts.some(p => inside.has(p.id) && p.type === 'gnd');
  const groundNote = hasGnd && !rows.some(r => /^(gnd|0)$/i.test(r.name)) ? 'Ground is not a pin: the ground symbols inside tie to the main ground of the whole circuit.' : '';
  return { rows, candidates, groundNote };
}

/* ------------------------------------------------------------ a placed module */
export interface NetChoice {
  net: number;
  /** the name to show: a label / flag / port name, else the first parts on it */
  name: string;
  named: boolean;
  /** a point on the net a tie can be put at */
  at: Pt;
}
/** The nets of a module's circuit, by name (named ones first), each with a point to tie a pin to. */
export function innerNets(child: BscDoc): NetChoice[] {
  const t = buildTopology(child);
  const at = new Map<number, Pt>();
  // prefer wire ends, then part pins, then anything else
  for (const w of child.wires) { const n = t.netOf.get(pkey(w[0], w[1])); if (n !== undefined && !at.has(n)) at.set(n, [w[0], w[1]]); }
  child.parts.forEach((p, i) => p.pins.forEach((q, j) => { const n = t.pinNets[i][j]; if (n !== undefined && !at.has(n)) at.set(n, [q[0], q[1]]); }));
  for (const [k, n] of t.netOf) if (!at.has(n)) at.set(n, k.split(',').map(Number) as Pt);
  const out: NetChoice[] = [];
  const members = new Map<number, string[]>();
  child.parts.forEach((p, i) => p.pins.forEach((_, j) => { const n = t.pinNets[i][j]; if (p.type === 'gnd' || n === undefined) return; let l = members.get(n); if (!l) members.set(n, l = []); if (l.length < 3) l.push(p.pins.length > 1 ? `${p.id} pin ${j + 1}` : p.id); }));
  for (const [n, p] of at) {
    const nm = t.netNames.get(n);
    const m = members.get(n);
    if (!nm && !m) continue;
    out.push({ net: n, name: nm && !isBusName(nm) ? nm : (m || []).join(', ') || `net at ${p[0]},${p[1]}`, named: !!nm, at: p });
  }
  return out.sort((a, b) => (a.named === b.named ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.named ? -1 : 1));
}

export interface PinRow {
  name: string;
  dir: PinDir;
  /** the direction is set (not the "both" of a file from before directions) */
  dirSet: boolean;
  side: PinSide;
  offset: number;
  /** the pin's point on the parent sheet */
  at: Pt;
  /** how the pin is tied inside: a port on a wire, a net label of its name, both, or not at all */
  tie: 'port' | 'label' | 'both' | 'open';
  /** where inside the pin lands, "Net VOUT" / "R1 pin 2" (null: open) */
  inside: string | null;
  /** the net inside it reaches (null: open) */
  innerNet: number | null;
  /** other pins of this module on the same inner net */
  shared: string[];
  /** what it joins on the parent sheet: parts, labels, other modules' pins */
  outside: string;
  /** nothing touches the pin outside */
  outsideOpen: boolean;
}

/** What is on the parent's net at `pt`, in words, leaving out the module's own pin. */
export function outsideOf(parent: BscDoc, sheet: BscSheet, pt: Pt): { text: string; open: boolean } {
  const t = buildTopology(parent), n = netAtPoint(parent, pt);
  if (n === undefined) return { text: 'nothing', open: true };
  const bits: string[] = [];
  parent.parts.forEach((p, i) => p.pins.forEach((_, j) => { if (t.pinNets[i][j] === n && p.type !== 'gnd') bits.push(p.pins.length > 1 ? `${p.id} pin ${j + 1}` : p.id); }));
  for (const sh of parent.sheets || []) for (const sp of sh.pins || []) {
    const q = sheetPinAt(sh, sp);
    if (t.netOf.get(pkey(q[0], q[1])) === n && !(sh.id === sheet.id && q[0] === pt[0] && q[1] === pt[1])) bits.push(`${sh.id}.${sp.name}`);
  }
  const names = new Set<string>();
  for (const l of parent.labels) if (t.netOf.get(pkey(l.at[0], l.at[1])) === n && !isBusName(l.name)) names.add(l.name);
  for (const g of parent.globals || []) if (t.netOf.get(pkey(g.at[0], g.at[1])) === n) names.add(g.name);
  for (const g of parent.power || []) if (t.netOf.get(pkey(g.at[0], g.at[1])) === n) names.add(g.net);
  for (const p of parent.parts) if (p.type === 'gnd' && p.pins.length && t.netOf.get(pkey(p.pins[0][0], p.pins[0][1])) === n) names.add('ground');
  const label = [...names].slice(0, 3).map(x => `net ${x}`);
  const all = [...bits.slice(0, 4), ...label];
  const hasWire = parent.wires.some(w => (w[0] === pt[0] && w[1] === pt[1]) || (w[2] === pt[0] && w[3] === pt[1]));
  const open = !all.length && !hasWire;
  return { text: all.length ? all.join(', ') + (bits.length > 4 ? ` (+${bits.length - 4})` : '') : hasWire ? 'a wire that goes nowhere yet' : 'nothing', open };
}

/** The rows of a module's pin window: pins in the order they are stored, with what each is tied to inside and outside. */
export function pinRows(sheet: BscSheet, parent: BscDoc | null): PinRow[] {
  const child = sheet.doc && typeof sheet.doc === 'object' ? (sheet.doc as BscDoc) : null;
  const ct = child ? buildTopology(child) : null;
  const netName = (n: number): string => {
    const nm = ct!.netNames.get(n);
    if (nm) return `net ${nm}`;
    const m = child!.parts.flatMap((p, i) => p.pins.map((_, j) => (ct!.pinNets[i][j] === n && p.type !== 'gnd' ? (p.pins.length > 1 ? `${p.id} pin ${j + 1}` : p.id) : ''))).filter(Boolean);
    return m.length ? m.slice(0, 3).join(', ') : 'an unnamed net';
  };
  const pins = sheet.pins || [];
  const innerOf = pins.map(sp => {
    if (!child) return { via: 'open' as const, n: null as number | null };
    const tp = pinTiePoints(child, sp.name.trim());
    const pts = [...tp.ports, ...tp.labels];
    const n = pts.length ? netAtPoint(child, pts[0]) ?? null : null;
    return { via: (tp.ports.length && tp.labels.length ? 'both' : tp.ports.length ? 'port' : tp.labels.length ? 'label' : 'open') as PinRow['tie'], n };
  });
  return pins.map((sp, i) => {
    const at = sheetPinAt(sheet, sp);
    const inn = innerOf[i];
    const out = parent ? outsideOf(parent, sheet, at) : { text: '', open: true };
    return {
      name: sp.name, dir: dirOf(sp), dirSet: sp.dir === 'in' || sp.dir === 'out' || sp.dir === 'io', side: sp.side, offset: sp.offset, at,
      tie: inn.via, inside: inn.n === null || !child ? null : netName(inn.n), innerNet: inn.n,
      shared: inn.n === null ? [] : pins.filter((_o, k) => k !== i && innerOf[k].n === inn.n).map(o => o.name),
      outside: out.text, outsideOpen: out.open,
    };
  });
}

/** Rows in the order the window shows them: inputs, then outputs, then both; each group in stored order. */
export function groupRows(rows: PinRow[]): { in: PinRow[]; out: PinRow[]; io: PinRow[] } {
  return { in: rows.filter(r => r.dir === 'in'), out: rows.filter(r => r.dir === 'out'), io: rows.filter(r => r.dir === 'io') };
}

/** Does a pin of this module have a given name (trimmed, as the engine reads it)? */
export const pinNamed = (sh: BscSheet, name: string): BscSheetPin | undefined => (sh.pins || []).find(p => p.name.trim() === name.trim());
