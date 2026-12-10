// Tiny builder used by examples/_src/*.mjs to write clean .bsc files.
// Placement uses the canonical symbol geometry from devices.mjs, wires are polylines, and wires are split
// at every pin / wire end lying on them (the editor's T-junction rule), so geometry and connectivity agree.
import { DEVICES, pinNames, geometry, ORIENT, tf } from './devices.mjs';

const DIRS = { r: [1, 0], l: [-1, 0], u: [0, -1], d: [0, 1] };
const pointKey = (point) => point[0] + ',' + point[1];

export const slugify = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Orientation `o`: 0..7 or a name saying where the symbol's +x axis points (screen y grows down):
 * 'r' unrotated, 'd' rotated 90 deg clockwise, 'l' 180 deg, 'u' 90 deg counter-clockwise;
 * mirrored: 'mx' flipped top-bottom (+x still right), 'ml' flipped left-right, 'md' (+x down, +y right), 'mu' (+x up, +y left).
 */
const ONAMES = { r: 0, d: 1, l: 2, u: 3, ml: 4, md: 5, mx: 6, mu: 7 };

export class Circuit {
  constructor(meta) {
    this.meta = meta;
    this.parts = [];
    this.wires = [];
    this.labels = [];
    this.probes = [];
    this.byId = new Map();
    this.gndN = 0;
  }
  add(id, type, pins, parameters, variant) {
    if (!DEVICES[type]) throw new Error(`${this.meta.slug}: unknown type ${type}`);
    if (this.byId.has(id)) throw new Error(`${this.meta.slug}: duplicate id ${id}`);
    const part = { id, type };
    if (variant) part.variant = variant;
    part.pins = pins.map(point => [point[0], point[1]]);
    if (parameters && Object.keys(parameters).length) part.p = parameters;
    this.parts.push(part);
    this.byId.set(id, part);
    return part;
  }
  /** Two-pin part from point `start`, `len` units in direction dir ('r','l','u','d'). Pin order: first pin at `start`. */
  two(id, type, start, dir, len, parameters, variant) {
    const delta = DIRS[dir];
    return this.add(id, type, [start, [start[0] + delta[0] * len, start[1] + delta[1] * len]], parameters, variant);
  }
  /** Multi-pin symbol with its canonical origin (0,0) at `origin`, orientation `orientation`. */
  sym(id, type, origin, orientation, parameters, variant) {
    const proto = { type, variant, p: parameters || {} };
    const symbolGeometry = geometry(proto);
    const orientationMatrix = ORIENT[typeof orientation === 'number' ? orientation : ONAMES[orientation ?? 'r']];
    const pins = symbolGeometry.pins.map(offset => { const transformed = tf(orientationMatrix, offset); return [origin[0] + transformed[0], origin[1] + transformed[1]]; });
    return this.add(id, type, pins, parameters, variant);
  }
  pin(id, name) {
    const part = this.byId.get(id);
    if (!part) throw new Error(`${this.meta.slug}: no part ${id}`);
    const names = pinNames(part);
    const pinIndex = typeof name === 'number' ? name : names.indexOf(name);
    if (pinIndex < 0) throw new Error(`${this.meta.slug}: ${id} has no pin ${name} (pins ${names.join(', ')})`);
    return part.pins[pinIndex];
  }
  /** Orthogonal polyline through the given points (each segment must be horizontal or vertical). */
  wire(...pts) {
    for (let pointIndex = 0; pointIndex + 1 < pts.length; pointIndex++) {
      const start = pts[pointIndex], end = pts[pointIndex + 1];
      if (start[0] === end[0] && start[1] === end[1]) continue;
      if (start[0] !== end[0] && start[1] !== end[1]) throw new Error(`${this.meta.slug}: diagonal wire ${start}-${end}`);
      this.wires.push([start[0], start[1], end[0], end[1]]);
    }
    return this;
  }
  /** Wire from a to b with one bend: horizontal first ('h') or vertical first ('v'). */
  route(start, end, first = 'h') {
    const mid = first === 'h' ? [end[0], start[1]] : [start[0], end[1]];
    return this.wire(start, mid, end);
  }
  gnd(at) {
    this.gndN++;
    return this.add('GND' + this.gndN, 'gnd', [at]);
  }
  /** Free text note on the sheet (graphics array): `at` is the top-left corner in grid units. */
  text(at, text, size = 0.5, color, bold) {
    (this.graphics ||= []).push({ kind: 'text', at: [at[0], at[1]], text: Array.isArray(text) ? text.join('\n') : text, size, ...(color ? { color } : {}), ...(bold ? { bold: true } : {}) });
    return this;
  }
  label(name, at) { this.labels.push({ name, at: [at[0], at[1]] }); return this; }
  v(label, at) { this.probes.push({ label, kind: 'v', at: [at[0], at[1]] }); return this; }
  vd(label, at, ref) { this.probes.push({ label, kind: 'vd', at: [at[0], at[1]], ref: [ref[0], ref[1]] }); return this; }
  /** Current probe into `part`; `pin` (name or index) picks the pin for multi-pin parts (stored as the pin index). */
  i(label, part, pin) {
    const pr = { label, kind: 'i', part };
    if (pin !== undefined) {
      const names = pinNames(this.byId.get(part)) || [];
      pr.pin = typeof pin === 'number' ? pin : names.indexOf(pin);
      if (pr.pin < 0) throw new Error(`${this.meta.slug}: probe ${label}: ${part} has no pin ${pin}`);
    }
    this.probes.push(pr);
    return this;
  }

  build() {
    // layout helpers (examples/_src/_n.mjs) place parts and route wires lazily, once the whole circuit is known
    const fz = this.finalizers; this.finalizers = null;
    if (fz) for (const finalizer of fz) finalizer();
    // split wires at significant points lying on their interior
    const sig = new Set();
    for (const part of this.parts) for (const pin of part.pins) sig.add(pointKey(pin));
    for (const wire of this.wires) { sig.add(wire[0] + ',' + wire[1]); sig.add(wire[2] + ',' + wire[3]); }
    for (const label of this.labels) sig.add(pointKey(label.at));
    for (const probe of this.probes) for (const point of [probe.at, probe.ref]) if (point) sig.add(pointKey(point));
    // pins of multi-pin parts that a wire passes through (not at its end): almost always a drawing mistake
    const multiPin = new Map();
    for (const part of this.parts) { const symbolGeometry = geometry(part); if (symbolGeometry && !symbolGeometry.two && part.pins.length > 2) part.pins.forEach((pin, pinIndex) => multiPin.set(pointKey(pin), `${part.id} pin ${pinNames(part)[pinIndex]}`)); }
    this.throughPins = [];
    for (const wire of this.wires) {
      const horiz = wire[1] === wire[3];
      const lo = horiz ? Math.min(wire[0], wire[2]) : Math.min(wire[1], wire[3]);
      const hi = horiz ? Math.max(wire[0], wire[2]) : Math.max(wire[1], wire[3]);
      for (let coordinate = lo + 1; coordinate < hi; coordinate++) {
        const key = horiz ? coordinate + ',' + wire[1] : wire[0] + ',' + coordinate;
        if (multiPin.has(key)) this.throughPins.push(`wire ${wire.join(',')} passes through ${multiPin.get(key)} at (${key})`);
      }
    }
    const out = [];
    const seen = new Set();
    for (const wire of this.wires) {
      const horiz = wire[1] === wire[3];
      const lo = horiz ? Math.min(wire[0], wire[2]) : Math.min(wire[1], wire[3]);
      const hi = horiz ? Math.max(wire[0], wire[2]) : Math.max(wire[1], wire[3]);
      const cuts = [lo];
      for (let coordinate = lo + 1; coordinate < hi; coordinate++) if (sig.has(horiz ? coordinate + ',' + wire[1] : wire[0] + ',' + coordinate)) cuts.push(coordinate);
      cuts.push(hi);
      for (let cutIndex = 0; cutIndex + 1 < cuts.length; cutIndex++) {
        const seg = horiz ? [cuts[cutIndex], wire[1], cuts[cutIndex + 1], wire[1]] : [wire[0], cuts[cutIndex], wire[0], cuts[cutIndex + 1]];
        const key = seg.join(',');
        if (!seen.has(key)) { seen.add(key); out.push(seg); }
      }
    }
    this.autoLabels(out);
    const meta = this.meta;
    const doc = { bsc: 1, name: meta.name, category: meta.category, description: meta.description, sim: meta.sim, parts: this.parts, wires: out };
    if (this.labels.length) doc.labels = this.labels;
    doc.probes = this.probes;
    if (this.graphics?.length) doc.graphics = this.graphics;
    if (this.ports?.length) doc.ports = this.ports;
    if (this.sheets?.length) doc.sheets = this.sheets;
    return doc;
  }
}

/** Gives every net a voltage probe sits on a name (so analysis legends read V(VOUT), not V(N@x,y)): a net without a
 *  label gets one at the probe point, named after the probe ("V out" -> VOUT); ground nets are skipped. */
Circuit.prototype.autoLabels = function (segs) {
  const parent = new Map();
  const find = (key) => { if (!parent.has(key)) parent.set(key, key); while (parent.get(key) !== key) key = parent.get(key); return key; };
  const uni = (firstKey, secondKey) => { const firstRoot = find(firstKey), secondRoot = find(secondKey); if (firstRoot !== secondRoot) parent.set(firstRoot, secondRoot); };
  for (const seg of segs) uni(seg[0] + ',' + seg[1], seg[2] + ',' + seg[3]);
  const byName = new Map();
  for (const label of this.labels) { const key = pointKey(label.at); if (byName.has(label.name)) uni(byName.get(label.name), key); else byName.set(label.name, key); }
  const gnd = new Set(this.parts.filter(part => part.type === 'gnd').map(part => pointKey(part.pins[0])));
  const named = () => new Set(this.labels.map(label => find(pointKey(label.at))));
  const used = new Set(this.labels.map(label => label.name));
  for (const probe of this.probes) {
    if (probe.kind !== 'v') continue;
    for (const point of [probe.at]) {
      if (!point) continue;
      const rootKey = find(pointKey(point));
      if (named().has(rootKey) || [...gnd].some(groundKey => find(groundKey) === rootKey)) continue;
      let base = probe.label.replace(/^V\s+/i, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase() || 'N';
      if (/^[0-9]/.test(base)) base = 'N' + base;
      let name = base, suffix = 2;
      while (used.has(name)) name = base + '_' + suffix++;
      used.add(name);
      this.labels.push({ name, at: [point[0], point[1]] });
    }
  }
};

/** Compact, diff-friendly JSON: one part / wire / label / probe per line. */
export function dumpBsc(doc) {
  const toJson = (value) => JSON.stringify(value);
  const lines = ['{'];
  const head = ['bsc', 'name', 'category', 'description', 'sim'];
  const rest = Object.keys(doc).filter(key => !head.includes(key));
  const entries = [];
  for (const key of head) if (doc[key] !== undefined) entries.push(`  ${toJson(key)}: ${toJson(doc[key])}`);
  for (const key of rest) {
    const value = doc[key];
    if (Array.isArray(value)) {
      if (!value.length) { entries.push(`  ${toJson(key)}: []`); continue; }
      if (key === 'wires') {
        const rows = [];
        for (let offset = 0; offset < value.length; offset += 6) rows.push('    ' + value.slice(offset, offset + 6).map(toJson).join(', '));
        entries.push(`  ${toJson(key)}: [\n${rows.join(',\n')}\n  ]`);
      } else entries.push(`  ${toJson(key)}: [\n${value.map(item => '    ' + toJson(item)).join(',\n')}\n  ]`);
    } else entries.push(`  ${toJson(key)}: ${toJson(value)}`);
  }
  lines.push(entries.join(',\n'));
  lines.push('}');
  return lines.join('\n') + '\n';
}
