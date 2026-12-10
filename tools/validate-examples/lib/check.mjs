// Geometry, connectivity and parameter checks for one .bsc circuit.
// Returns { errors: string[], warnings: string[] }; every message names the part id, pin and grid point.
import { DEVICES, pinNames, geometry, ORIENT, tf } from './devices.mjs';

const pointKey = (point) => point[0] + ',' + point[1];
const formatPoint = (point) => `(${point[0]}, ${point[1]})`;

// devices whose pins have an implicit ground reference (outputs driven against net 0)
const IMPLICIT_GND = new Set(['not', 'and', 'or', 'nand', 'nor', 'xor', 'dff', 'counter4', 'jkff', 'tff', 'dlatch', 'srlatch']);

/** Body shape of a part in world coordinates: {seg:[a,b]} for two-pin parts, {rect:[x0,y0,x1,y1]} otherwise. */
export function bodyOf(part) {
  const symbolGeometry = geometry(part);
  if (!symbolGeometry) return null;
  if (symbolGeometry.two) return { seg: [part.pins[0], part.pins[1]] };
  if (part.type === 'gnd') return null;
  const orientationMatrix = matchOrientation(part, symbolGeometry);
  if (!orientationMatrix) return null;
  const firstPin = symbolGeometry.pins[0];
  const corners = [[symbolGeometry.body[0], symbolGeometry.body[1]], [symbolGeometry.body[2], symbolGeometry.body[3]]].map(corner => {
    const delta = tf(orientationMatrix, [corner[0] - firstPin[0], corner[1] - firstPin[1]]);
    return [part.pins[0][0] + delta[0], part.pins[0][1] + delta[1]];
  });
  return { rect: [Math.min(corners[0][0], corners[1][0]), Math.min(corners[0][1], corners[1][1]),
    Math.max(corners[0][0], corners[1][0]), Math.max(corners[0][1], corners[1][1])] };
}

/** Orientation matrix that maps the canonical offsets onto the part's pins, or null. */
export function matchOrientation(part, symbolGeometry) {
  symbolGeometry = symbolGeometry || geometry(part);
  const firstPin = symbolGeometry.pins[0];
  for (const orientationMatrix of ORIENT) {
    let matches = true;
    for (let pinIndex = 1; pinIndex < symbolGeometry.pins.length && matches; pinIndex++) {
      const delta = tf(orientationMatrix, [symbolGeometry.pins[pinIndex][0] - firstPin[0], symbolGeometry.pins[pinIndex][1] - firstPin[1]]);
      matches = part.pins[pinIndex] && part.pins[pinIndex][0] === part.pins[0][0] + delta[0] && part.pins[pinIndex][1] === part.pins[0][1] + delta[1];
    }
    if (matches) return orientationMatrix;
  }
  return null;
}

const between = (value, firstBound, secondBound) => value > Math.min(firstBound, secondBound) && value < Math.max(firstBound, secondBound);
/** Point strictly inside an orthogonal segment. */
const onInterior = (point, [start, end]) =>
  (start[0] === end[0] && point[0] === start[0] && between(point[1], start[1], end[1])) ||
  (start[1] === end[1] && point[1] === start[1] && between(point[0], start[0], end[0]));
/** Positive-length overlap of two collinear orthogonal segments. */
function collinearOverlap([firstStart, firstEnd], [secondStart, secondEnd]) {
  if (firstStart[0] === firstEnd[0] && secondStart[0] === secondEnd[0] && firstStart[0] === secondStart[0]) {
    const lo = Math.max(Math.min(firstStart[1], firstEnd[1]), Math.min(secondStart[1], secondEnd[1])), hi = Math.min(Math.max(firstStart[1], firstEnd[1]), Math.max(secondStart[1], secondEnd[1]));
    return hi > lo;
  }
  if (firstStart[1] === firstEnd[1] && secondStart[1] === secondEnd[1] && firstStart[1] === secondStart[1]) {
    const lo = Math.max(Math.min(firstStart[0], firstEnd[0]), Math.min(secondStart[0], secondEnd[0])), hi = Math.min(Math.max(firstStart[0], firstEnd[0]), Math.max(secondStart[0], secondEnd[0]));
    return hi > lo;
  }
  return false;
}
/** Perpendicular crossing strictly inside both segments; returns the point or null. */
function crossing([firstStart, firstEnd], [secondStart, secondEnd]) {
  const firstHorizontal = firstStart[1] === firstEnd[1], secondHorizontal = secondStart[1] === secondEnd[1];
  if (firstHorizontal === secondHorizontal) return null;
  const [horizontalSegment, verticalSegment] = firstHorizontal ? [[firstStart, firstEnd], [secondStart, secondEnd]] : [[secondStart, secondEnd], [firstStart, firstEnd]];
  const crossingPoint = [verticalSegment[0][0], horizontalSegment[0][1]];
  return between(crossingPoint[0], horizontalSegment[0][0], horizontalSegment[1][0]) && between(crossingPoint[1], verticalSegment[0][1], verticalSegment[1][1]) ? crossingPoint : null;
}
/** Segment passes through the open interior of a rect. */
function segInRect([start, end], rect) {
  // body extents in docs/SYMBOLS.md include the stroke (e.g. opamp -2.1 with v+ at -2): ignore that sliver
  const padding = 0.2;
  rect = [rect[0] + padding, rect[1] + padding, rect[2] - padding, rect[3] - padding];
  if (rect[2] - rect[0] <= 0 || rect[3] - rect[1] <= 0) return false;
  if (start[1] === end[1]) { // horizontal
    if (!(start[1] > rect[1] && start[1] < rect[3])) return false;
    const lo = Math.max(Math.min(start[0], end[0]), rect[0]), hi = Math.min(Math.max(start[0], end[0]), rect[2]);
    return hi > lo;
  }
  if (!(start[0] > rect[0] && start[0] < rect[2])) return false;
  const lo = Math.max(Math.min(start[1], end[1]), rect[1]), hi = Math.min(Math.max(start[1], end[1]), rect[3]);
  return hi > lo;
}
const rectsOverlap = (firstRect, secondRect) => Math.min(firstRect[2], secondRect[2]) > Math.max(firstRect[0], secondRect[0]) && Math.min(firstRect[3], secondRect[3]) > Math.max(firstRect[1], secondRect[1]);

export function checkCircuit(circuit) {
  const errors = [], warnings = [];
  const reportError = (message) => errors.push(message), reportWarning = (message) => warnings.push(message);
  const parts = Array.isArray(circuit.parts) ? circuit.parts : [];
  const wires = Array.isArray(circuit.wires) ? circuit.wires : [];
  const labels = Array.isArray(circuit.labels) ? circuit.labels : [];

  // ---- ids, types, pin counts, params
  const ids = new Map();
  const good = [];
  for (const part of parts) {
    if (ids.has(part.id)) reportError(`part ${part.id}: id is used twice`);
    ids.set(part.id, part);
    const deviceSpec = DEVICES[part.type];
    if (!deviceSpec) { reportError(`part ${part.id}: unknown type "${part.type}"`); continue; }
    const names = pinNames(part);
    if (!Array.isArray(part.pins) || part.pins.length !== names.length) {
      reportError(`part ${part.id} (${part.type}${part.variant ? ' ' + part.variant : ''}): has ${part.pins?.length ?? 0} pins, needs ${names.length} (${names.join(', ')})`);
      continue;
    }
    if (part.pins.some(pin => !Number.isInteger(pin[0]) || !Number.isInteger(pin[1]))) { reportError(`part ${part.id}: pin coordinates must be integers`); continue; }
    if (part.variant !== undefined && !deviceSpec.anyVariant && !(deviceSpec.variants || []).includes(part.variant)) reportError(`part ${part.id} (${part.type}): unknown variant "${part.variant}"; allowed ${(deviceSpec.variants || []).join(', ') || 'none'}`);
    for (const [paramName, paramValue] of Object.entries(part.p || {})) {
      const spec = deviceSpec.p[paramName];
      if (!spec) { reportWarning(`part ${part.id} (${part.type}): unknown parameter "${paramName}" is ignored by the engine`); continue; }
      const [typeName] = spec;
      const validType = typeName === 'any' ? true : typeName === 'number' ? typeof paramValue === 'number' && isFinite(paramValue) : typeName === 'string' ? typeof paramValue === 'string'
        : typeName === 'bool' ? (typeof paramValue === 'boolean' || paramValue === 0 || paramValue === 1) : Array.isArray(paramValue);
      if (!validType) reportError(`part ${part.id} (${part.type}): parameter ${paramName} = ${JSON.stringify(paramValue)} must be a ${typeName}`);
    }
    checkParamRanges(part, reportError);
    // geometry
    const symbolGeometry = geometry(part);
    if (symbolGeometry.two) {
      const [firstPin, secondPin] = part.pins;
      if (firstPin[0] !== secondPin[0] && firstPin[1] !== secondPin[1]) { reportError(`part ${part.id} (${part.type}): pins ${formatPoint(firstPin)} and ${formatPoint(secondPin)} are not on one horizontal or vertical line`); continue; }
      const pinDistance = Math.abs(firstPin[0] - secondPin[0]) + Math.abs(firstPin[1] - secondPin[1]);
      if (pinDistance < 2) { reportError(`part ${part.id} (${part.type}): pins ${formatPoint(firstPin)} and ${formatPoint(secondPin)} are ${pinDistance} unit apart; two-pin parts need at least 2`); continue; }
    } else if (part.type !== 'gnd' && !matchOrientation(part, symbolGeometry)) {
      const expectedPins = symbolGeometry.pins.map((offset, pinIndex) => `${names[pinIndex]} ${formatPoint([part.pins[0][0] + offset[0] - symbolGeometry.pins[0][0], part.pins[0][1] + offset[1] - symbolGeometry.pins[0][1]])}`).join(', ');
      reportError(`part ${part.id} (${part.type}): pin positions do not match the ${part.type} symbol in any rotation; with ${names[0]} at ${formatPoint(part.pins[0])} the unrotated symbol has ${expectedPins}`);
      continue;
    }
    good.push(part);
  }
  if (!parts.some(part => part.type === 'gnd')) reportError('circuit: no gnd part; add a ground (E_NO_GROUND)');

  // ---- wires
  const segs = [];
  wires.forEach((wire, wireIndex) => {
    if (!Array.isArray(wire) || wire.length !== 4 || wire.some(coordinate => !Number.isInteger(coordinate))) { reportError(`wire ${wireIndex}: must be [x1, y1, x2, y2] integers`); return; }
    const start = [wire[0], wire[1]], end = [wire[2], wire[3]];
    if (start[0] !== end[0] && start[1] !== end[1]) reportError(`wire ${wireIndex} ${formatPoint(start)}-${formatPoint(end)}: not horizontal or vertical`);
    else if (start[0] === end[0] && start[1] === end[1]) reportError(`wire ${wireIndex} at ${formatPoint(start)}: has zero length`);
    else segs.push({ i: wireIndex, s: [start, end] });
  });

  // ---- point table
  const pts = new Map(); // key -> {p, pins:[{id,pin,name}], wireEnds:[i], labels:[name]}
  const pointAt = (point) => { const key = pointKey(point); if (!pts.has(key)) pts.set(key, { p: point, pins: [], wireEnds: [], labels: [] }); return pts.get(key); };
  for (const part of good) pinNames(part).forEach((pinName, pinIndex) => pointAt(part.pins[pinIndex]).pins.push({ id: part.id, j: pinIndex, name: pinName }));
  for (const { i: wireIndex, s: segment } of segs) { pointAt(segment[0]).wireEnds.push(wireIndex); pointAt(segment[1]).wireEnds.push(wireIndex); }
  // sheet pins (hierarchy): a pin of the box on the sheet, wired like a part pin
  for (const sheet of Array.isArray(circuit.sheets) ? circuit.sheets : []) for (const [pinIndex, sheetPin] of (sheet.pins || []).entries()) {
    const [originX, originY] = sheet.at, [width, height] = sheet.size;
    const point = sheetPin.side === 'r' ? [originX + width, originY + sheetPin.offset] : sheetPin.side === 't' ? [originX + sheetPin.offset, originY] : sheetPin.side === 'b' ? [originX + sheetPin.offset, originY + height] : [originX, originY + sheetPin.offset];
    pointAt(point).pins.push({ id: sheet.id, j: pinIndex, name: sheetPin.name });
  }
  for (const label of labels) {
    if (!label || !Array.isArray(label.at)) continue;
    const entry = pts.get(pointKey(label.at));
    if (!entry || (entry.pins.length === 0 && entry.wireEnds.length === 0)) reportError(`label "${label.name}" at ${formatPoint(label.at)}: not on a pin or wire end`);
    pointAt(label.at).labels.push(label.name);
  }
  const describe = (entry) => [...entry.pins.map(connectedPin => `${connectedPin.id} pin ${connectedPin.name}`), ...entry.wireEnds.map(wireIndex => `wire ${wireIndex} end`)].join(', ');

  // points in the middle of wires (wires join only at endpoints)
  for (const { i: wireIndex, s: segment } of segs) {
    for (const entry of pts.values()) {
      if ((entry.pins.length || entry.wireEnds.length) && onInterior(entry.p, segment)) {
        reportError(`wire ${wireIndex} ${formatPoint(segment[0])}-${formatPoint(segment[1])}: passes through ${describe(entry)} at ${formatPoint(entry.p)} without ending there; wires join only at endpoints, split the wire at ${formatPoint(entry.p)}`);
      }
    }
  }
  for (let firstSegmentIndex = 0; firstSegmentIndex < segs.length; firstSegmentIndex++) for (let secondSegmentIndex = firstSegmentIndex + 1; secondSegmentIndex < segs.length; secondSegmentIndex++) {
    if (collinearOverlap(segs[firstSegmentIndex].s, segs[secondSegmentIndex].s)) reportError(`wires ${segs[firstSegmentIndex].i} and ${segs[secondSegmentIndex].i}: overlap along ${formatPoint(segs[firstSegmentIndex].s[0])}-${formatPoint(segs[firstSegmentIndex].s[1])}`);
    const crossingPoint = crossing(segs[firstSegmentIndex].s, segs[secondSegmentIndex].s);
    if (crossingPoint) reportWarning(`wires ${segs[firstSegmentIndex].i} and ${segs[secondSegmentIndex].i}: cross at ${formatPoint(crossingPoint)} without connecting (avoid crossings where possible)`);
  }

  // every pin touches something; dangling wire ends
  for (const entry of pts.values()) {
    const touches = entry.pins.length + entry.wireEnds.length + entry.labels.length;
    if (entry.pins.length && touches < 2) {
      const connectedPin = entry.pins[0];
      // unused outputs / optional pins of extended ICs (logic packages, muxes...) are fine left open, as in the engine
      const part = ids.get(connectedPin.id), deviceSpec = part && DEVICES[part.type];
      if (deviceSpec && deviceSpec.ext && !deviceSpec.two) reportWarning(`part ${connectedPin.id} pin ${connectedPin.name} at ${formatPoint(entry.p)}: left open (E_UNCONNECTED_PIN warning)`);
      else reportError(`part ${connectedPin.id} pin ${connectedPin.name} at ${formatPoint(entry.p)}: touches nothing (E_UNCONNECTED_PIN)`);
    }
    if (!entry.pins.length && entry.wireEnds.length === 1 && !entry.labels.length) reportError(`wire ${entry.wireEnds[0]}: end at ${formatPoint(entry.p)} is dangling (no pin, wire or label there)`);
  }

  // ---- bodies: overlaps, wires through bodies
  const bodies = good.map(part => ({ p: part, b: bodyOf(part) })).filter(entry => entry.b);
  for (let firstBodyIndex = 0; firstBodyIndex < bodies.length; firstBodyIndex++) for (let secondBodyIndex = firstBodyIndex + 1; secondBodyIndex < bodies.length; secondBodyIndex++) {
    const firstBody = bodies[firstBodyIndex], secondBody = bodies[secondBodyIndex];
    let hit = false;
    if (firstBody.b.seg && secondBody.b.seg) {
      hit = collinearOverlap(firstBody.b.seg, secondBody.b.seg) || !!crossing(firstBody.b.seg, secondBody.b.seg);
      // parallel two-pin bodies one grid unit apart overlap on screen (bodies are about 1 unit wide)
      const [firstStart, firstEnd] = firstBody.b.seg, [secondStart, secondEnd] = secondBody.b.seg;
      const firstLength = Math.abs(firstStart[0] - firstEnd[0]) + Math.abs(firstStart[1] - firstEnd[1]), secondLength = Math.abs(secondStart[0] - secondEnd[0]) + Math.abs(secondStart[1] - secondEnd[1]);
      const firstMidpoint = [(firstStart[0] + firstEnd[0]) / 2, (firstStart[1] + firstEnd[1]) / 2], secondMidpoint = [(secondStart[0] + secondEnd[0]) / 2, (secondStart[1] + secondEnd[1]) / 2];
      if (!hit && firstStart[0] === firstEnd[0] && secondStart[0] === secondEnd[0] && Math.abs(firstStart[0] - secondStart[0]) === 1 && Math.abs(firstMidpoint[1] - secondMidpoint[1]) < 2) hit = firstLength >= 2 && secondLength >= 2;
      if (!hit && firstStart[1] === firstEnd[1] && secondStart[1] === secondEnd[1] && Math.abs(firstStart[1] - secondStart[1]) === 1 && Math.abs(firstMidpoint[0] - secondMidpoint[0]) < 2) hit = firstLength >= 2 && secondLength >= 2;
    }
    else if (firstBody.b.rect && secondBody.b.rect) hit = rectsOverlap(firstBody.b.rect, secondBody.b.rect);
    else hit = segInRect((firstBody.b.seg || secondBody.b.seg), (firstBody.b.rect || secondBody.b.rect));
    if (hit) reportError(`parts ${firstBody.p.id} and ${secondBody.p.id}: drawn on top of each other (${firstBody.p.id} pins ${firstBody.p.pins.map(formatPoint).join(' ')}, ${secondBody.p.id} pins ${secondBody.p.pins.map(formatPoint).join(' ')})`);
  }
  for (const { i: wireIndex, s: segment } of segs) for (const { p: part, b: body } of bodies) {
    if (body.seg) {
      if (collinearOverlap(segment, body.seg)) reportError(`wire ${wireIndex} ${formatPoint(segment[0])}-${formatPoint(segment[1])}: runs along the body of ${part.id} (shorts it visually)`);
      else { const crossingPoint = crossing(segment, body.seg); if (crossingPoint) reportWarning(`wire ${wireIndex}: crosses the body of ${part.id} at ${formatPoint(crossingPoint)}`); }
    } else if (segInRect(segment, body.rect)) reportError(`wire ${wireIndex} ${formatPoint(segment[0])}-${formatPoint(segment[1])}: passes through the body of ${part.id} (${part.type})`);
  }

  // ---- nets (union-find over points) and ground reachability
  const parent = new Map();
  const find = (key) => { while (parent.get(key) !== key) { parent.set(key, parent.get(parent.get(key))); key = parent.get(key); } return key; };
  const add = (key) => { if (!parent.has(key)) parent.set(key, key); };
  const uni = (firstKey, secondKey) => { add(firstKey); add(secondKey); const firstRoot = find(firstKey), secondRoot = find(secondKey); if (firstRoot !== secondRoot) parent.set(firstRoot, secondRoot); };
  for (const key of pts.keys()) add(key);
  for (const { s: segment } of segs) uni(pointKey(segment[0]), pointKey(segment[1]));
  const byLabel = new Map();
  for (const label of labels) { if (!label || !Array.isArray(label.at)) continue; if (byLabel.has(label.name)) uni(byLabel.get(label.name), pointKey(label.at)); else byLabel.set(label.name, pointKey(label.at)); }
  add('GND');
  // a named ground is an isolated ground domain: it joins the net of that name, not GND (SYMBOLS.md rule 3a)
  const isoName = (part) => { const netName = String(part.p?.net ?? '').trim(); return !netName || netName === '0' || /^gnd$/i.test(netName) ? '' : netName; };
  for (const part of good) if (part.type === 'gnd') {
    const isolatedNetName = isoName(part), key = pointKey(part.pins[0]);
    if (!isolatedNetName) uni('GND', key);
    else if (byLabel.has(isolatedNetName)) uni(byLabel.get(isolatedNetName), key); else byLabel.set(isolatedNetName, key);
  }
  { // two different net labels on one connected set of wires = two nets shorted together
    const names = new Map();
    for (const label of labels) { if (!label || !Array.isArray(label.at)) continue; const rootKey = find(pointKey(label.at)); if (!names.has(rootKey)) names.set(rootKey, new Set()); names.get(rootKey).add(label.name); }
    for (const [rootKey, labelNames] of names) if (labelNames.size > 1) reportWarning(`labels ${[...labelNames].join(' and ')} sit on the same wire net near ${rootKey} (shorted together)`);
  }
  // component reachability: each part joins all its pins
  const componentParent = new Map(parent);
  const componentFind = (key) => { while (componentParent.get(key) !== key) key = componentParent.get(key); return key; };
  const componentUnion = (firstKey, secondKey) => { const firstRoot = componentFind(firstKey), secondRoot = componentFind(secondKey); if (firstRoot !== secondRoot) componentParent.set(firstRoot, secondRoot); };
  for (const part of good) {
    const pinKeys = part.pins.map(pointKey);
    for (const key of pinKeys.slice(1)) componentUnion(pinKeys[0], key);
    // an isolated ground reaches GND through its isolation barrier
    if (IMPLICIT_GND.has(part.type) || (part.type === 'opamp' && part.variant === '3pin') || (part.type === 'gnd' && isoName(part))) componentUnion(pinKeys[0], 'GND');
  }
  const componentGroundRoot = componentFind(find('GND'));
  for (const part of good) {
    if (part.type === 'gnd') continue;
    if (componentFind(find(pointKey(part.pins[0]))) !== componentGroundRoot) reportError(`part ${part.id}: not connected to ground through any path (isolated sub-circuit)`);
  }
  // DC path to ground (warning-level; the engine reports E_FLOATING_NET)
  const dcParent = new Map(parent);
  const dcFind = (key) => { while (dcParent.get(key) !== key) key = dcParent.get(key); return key; };
  const dcUnion = (firstKey, secondKey) => { const firstRoot = dcFind(firstKey), secondRoot = dcFind(secondKey); if (firstRoot !== secondRoot) dcParent.set(firstRoot, secondRoot); };
  for (const part of good) {
    const pinKeys = part.pins.map(pointKey);
    const names = pinNames(part);
    let conducting = pinKeys.map((_, pinIndex) => pinIndex);
    if (part.type === 'cap' || part.type === 'idc' || part.type === 'isin') conducting = [];
    else if (part.type === 'nmos' || part.type === 'pmos' || part.type === 'igbt') conducting = names.map((_, pinIndex) => pinIndex).filter(pinIndex => names[pinIndex] !== 'g');
    else if (part.type === 'opamp' || part.type === 'comparator') conducting = names.map((_, pinIndex) => pinIndex).filter(pinIndex => !names[pinIndex].startsWith('in'));
    else if (part.type === 'vcvs' || part.type === 'vccs' || part.type === 'vswitch') conducting = [0, 1];
    else if (part.type === 'ccvs' || part.type === 'cccs') { dcUnion(pinKeys[2], pinKeys[3]); conducting = [0, 1]; } // the sense port is a 0 V branch
    if (IMPLICIT_GND.has(part.type) || part.type === 'pwmgen') { // outputs referenced to ground, inputs high impedance
      const outputPins = names.map((_, pinIndex) => pinIndex).filter(pinIndex => names[pinIndex].startsWith('out') || names[pinIndex] === 'q' || names[pinIndex] === 'qn' || /^q\d$/.test(names[pinIndex]) || names[pinIndex] === 'gnd');
      for (const pinIndex of outputPins) dcUnion(pinKeys[pinIndex], 'GND');
      conducting = [];
    }
    if (part.type === 'ctrl') { for (const key of pinKeys) dcUnion(key, 'GND'); conducting = []; }
    if (part.type === 'opamp' && part.variant === '3pin') dcUnion(pinKeys[2], 'GND');
    if (part.type === 'xfmr') { dcUnion(pinKeys[0], pinKeys[1]); dcUnion(pinKeys[2], pinKeys[3]); conducting = []; }
    if (part.type === 'gnd' && isoName(part)) dcUnion(pinKeys[0], 'GND'); // the isolation resistance
    for (let conductingIndex = 1; conductingIndex < conducting.length; conductingIndex++) dcUnion(pinKeys[conducting[0]], pinKeys[conducting[conductingIndex]]);
  }
  const dcGroundRoot = dcFind(find('GND'));
  const warned = new Set();
  for (const part of good) {
    pinNames(part).forEach((pinName, pinIndex) => {
      const netRoot = dcFind(find(pointKey(part.pins[pinIndex])));
      // the asynchronous set / reset of jkff and tff read low when open (the engine lists them as optional)
      const optional = (part.type === 'jkff' || part.type === 'tff') && ['set', 'rst', 's', 'r'].includes(pinName);
      if (netRoot !== dcGroundRoot && !warned.has(netRoot) && !optional) {
        warned.add(netRoot);
        reportWarning(`net at ${formatPoint(part.pins[pinIndex])} (${part.id} pin ${pinName}): no DC path to ground (only capacitors, current sources or high-impedance inputs); the engine may report E_FLOATING_NET`);
      }
    });
  }

  // ---- probes
  for (const [probeIndex, probe] of (circuit.probes || []).entries()) {
    if (probe.kind === 'i') {
      const part = ids.get(probe.part);
      if (!part) reportError(`probe ${probeIndex} "${probe.label}": part "${probe.part}" does not exist`);
    } else {
      for (const key of ['at', 'ref']) {
        if (!probe[key]) continue;
        const entry = pts.get(pointKey(probe[key]));
        const onWire = segs.some(({ s: segment }) => onInterior(probe[key], segment));
        if (!onWire && (!entry || (!entry.pins.length && !entry.wireEnds.length))) reportError(`probe ${probeIndex} "${probe.label}": ${key} ${formatPoint(probe[key])} is not on a pin or wire`);
      }
    }
  }

  // ---- sim settings
  const sim = circuit.sim || {};
  if (!sim.dt || !sim.speed || !sim.vRange) reportWarning('sim: set dt, speed and vRange so the live view shows the circuit well');
  if (sim.dt && sim.speed && sim.dt > sim.speed / 10) reportWarning(`sim: dt ${sim.dt} is large compared with speed ${sim.speed}; fewer than 10 steps per wall second`);
  if (!(circuit.probes || []).length) reportWarning('probes: none; add probes for the key signals');
  if (!circuit.description) reportWarning('description: missing');
  return { errors, warnings };
}

function checkParamRanges(part, reportError) {
  const values = part.p || {};
  const pos = (paramName) => { if (paramName in values && !(values[paramName] > 0)) reportError(`part ${part.id} (${part.type}): ${paramName} = ${values[paramName]} must be greater than 0`); };
  const nonneg = (paramName) => { if (paramName in values && !(values[paramName] >= 0)) reportError(`part ${part.id} (${part.type}): ${paramName} = ${values[paramName]} must be 0 or more`); };
  switch (part.type) {
    case 'res': pos('r'); break;
    case 'cap': pos('c'); nonneg('esr'); break;
    case 'ind': pos('l'); nonneg('dcr'); break;
    case 'xfmr': pos('lp'); pos('ratio'); if ('k' in values && !(values.k > 0 && values.k <= 1)) reportError(`part ${part.id} (xfmr): k = ${values.k} must be in (0, 1]`); break;
    case 'pot': pos('r'); if ('pos' in values && !(values.pos >= 0 && values.pos <= 1)) reportError(`part ${part.id} (pot): pos = ${values.pos} must be in [0, 1]`); break;
    case 'vsin': pos('freq'); break;
    case 'vpulse': pos('period'); nonneg('width'); if (values.width > (values.period ?? 1e-5)) reportError(`part ${part.id} (vpulse): width ${values.width} is longer than period ${values.period ?? 1e-5}`); break;
    case 'diode': case 'led': pos('is'); pos('n'); nonneg('rs'); break;
    case 'npn': case 'pnp': pos('bf'); break;
    case 'nmos': case 'pmos': pos('kp'); break;
    case 'opamp': pos('gain'); pos('gbw'); pos('slew'); break;
    case 'reg': if ('eff' in values && !(values.eff > 0 && values.eff <= 1)) reportError(`part ${part.id} (reg): eff = ${values.eff} must be in (0, 1]`); pos('fsw'); break;
    case 'pwmgen': pos('freq'); if ('vramp_hi' in values && values.vramp_hi <= (values.vramp_lo ?? 0)) reportError(`part ${part.id} (pwmgen): vramp_hi must be above vramp_lo`); break;
    case 'ctrl': pos('fs'); if (!values.code) reportError(`part ${part.id} (ctrl): code is empty; write init(s) and step(s, t, ain)`);
      else if (!/fn\s+step\s*\(/.test(values.code)) reportError(`part ${part.id} (ctrl): code has no fn step(s, t, ain)`); break;
  }
}
