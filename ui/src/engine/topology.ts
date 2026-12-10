// Geometric netlist shared by the JS engine and the renderer.
// Rules (docs/ARCHITECTURE.md): pins and wire endpoints on the same grid point are one net;
// labels with the same name join nets; gnd parts join net 0, except named (isolated) grounds, which join their
// domain's net by name. Wires join only at endpoints.
import type { BscDoc, Pt } from './types';
import { pkey, sheetPinAt, isGroundPower, isBusName, gndDomain } from './types';
import { auxPinPoints, useDocSymbols } from '../editor/symbols/index';
import { bypassOf } from '../editor/bypass';

export interface TreeEdge { child: string; parent: string; wire: number; aIsParent: boolean }

export interface Topology {
  /** grid point key -> net id (0 = ground when a gnd part exists). */
  netOf: Map<string, number>;
  nNets: number;
  hasGround: boolean;
  /** per part, per pin: net id */
  pinNets: number[][];
  /** per wire: net id */
  wireNet: number[];
  /** points where 3 or more connections meet */
  junctions: Pt[];
  /** pins touching nothing else */
  openPins: { part: string; pin: number; at: Pt }[];
  /** connection count per point (wire ends + pins + labels) */
  degree: Map<string, number>;
  /** spanning-forest edges in leaves-first order for the tree current method */
  tree: TreeEdge[];
  /** net id -> human description "C1 pin 2, R3 pin 1" */
  netMembers: string[][];
  /** net id -> label names */
  netNames: Map<number, string>;
}

export function buildTopology(doc: BscDoc): Topology {
  useDocSymbols(doc);
  const parentByPoint = new Map<string, string>();
  const ensurePoint = (pointKey: string) => { if (!parentByPoint.has(pointKey)) parentByPoint.set(pointKey, pointKey); };
  const findRoot = (pointKey: string): string => {
    let root = pointKey;
    while (parentByPoint.get(root) !== root) root = parentByPoint.get(root)!;
    let compressed = pointKey;
    while (parentByPoint.get(compressed) !== root) { const next = parentByPoint.get(compressed)!; parentByPoint.set(compressed, root); compressed = next; }
    return root;
  };
  const unionPoints = (first: string, second: string) => { ensurePoint(first); ensurePoint(second); const firstRoot = findRoot(first), secondRoot = findRoot(second); if (firstRoot !== secondRoot) parentByPoint.set(firstRoot, secondRoot); };
  const degree = new Map<string, number>();
  const incrementDegree = (pointKey: string) => degree.set(pointKey, (degree.get(pointKey) || 0) + 1);

  const wireEndpoints: [string, string][] = [];
  for (const wire of doc.wires) {
    const startKey = pkey(wire[0], wire[1]), endKey = pkey(wire[2], wire[3]);
    wireEndpoints.push([startKey, endKey]);
    unionPoints(startKey, endKey); incrementDegree(startKey); incrementDegree(endKey);
  }
  let groundKey: string | null = null;
  for (const part of doc.parts) {
    for (const pin of part.pins) { const pointKey = pkey(pin[0], pin[1]); ensurePoint(pointKey); incrementDegree(pointKey); }
    if (part.type === 'gnd' && part.pins.length && !gndDomain(part.p)) {
      const pointKey = pkey(part.pins[0][0], part.pins[0][1]);
      if (groundKey) unionPoints(groundKey, pointKey); else groundKey = pointKey;
    }
  }
  // a part bypassed as a short is a wire from its first pin to its second (editor/bypass.ts, the engine's take_bypassed):
  // one net, and an edge of the spanning forest so the wire currents on both sides add up through it
  const shortedPairs: [string, string][] = [];
  for (const part of doc.parts) {
    if (bypassOf(part) !== 'short' || part.pins.length !== 2 || part.type === 'gnd') continue;
    const firstKey = pkey(part.pins[0][0], part.pins[0][1]), secondKey = pkey(part.pins[1][0], part.pins[1][1]);
    unionPoints(firstKey, secondKey); shortedPairs.push([firstKey, secondKey]);
  }
  // custom symbols: extra package pins tied to a device pin (several GND pins, exposed pad) are the same net
  for (const part of doc.parts) {
    if (typeof (part as any).symbol !== 'string') continue;
    for (const [auxPoint, pinIndex] of auxPinPoints(part as any)) { const pointKey = pkey(auxPoint[0], auxPoint[1]); ensurePoint(pointKey); incrementDegree(pointKey); if (part.pins[pinIndex]) unionPoints(pointKey, pkey(part.pins[pinIndex][0], part.pins[pinIndex][1])); }
  }
  // names join nets: local labels, global labels, power flags and sheet ports share one namespace per sheet
  const pointByNetName = new Map<string, string>();
  const joinNamedNet = (name: string, at: Pt) => {
    const pointKey = pkey(at[0], at[1]); ensurePoint(pointKey); incrementDegree(pointKey);
    const previous = pointByNetName.get(name);
    if (previous) unionPoints(previous, pointKey); else pointByNetName.set(name, pointKey);
    // a label, global or port named 0 or GND (any case) is the main ground, as in the engine (hier.rs label_keys,
    // SPICE's node 0 / gnd): the WASM engine grounded such a net while this one left it floating
    if (/^(gnd|0)$/i.test(name.trim())) { if (groundKey) unionPoints(groundKey, pointKey); else groundKey = pointKey; }
    return pointKey;
  };
  // vector labels (D[0..7]) name buses, not nets
  for (const label of doc.labels) if (!isBusName(label.name)) joinNamedNet(label.name, label.at);
  for (const globalLabel of doc.globals || []) joinNamedNet(globalLabel.name, globalLabel.at);
  for (const port of doc.ports || []) joinNamedNet(port.name, port.at);
  for (const powerFlag of doc.power || []) {
    const pointKey = joinNamedNet(powerFlag.net, powerFlag.at);
    if (isGroundPower(powerFlag)) { if (groundKey) unionPoints(groundKey, pointKey); else groundKey = pointKey; }
  }
  // isolated grounds: a named ground symbol joins the net of that name (its pin is already counted, so no degree)
  for (const part of doc.parts) {
    const domainName = part.type === 'gnd' && part.pins.length ? gndDomain(part.p) : '';
    if (!domainName) continue;
    const pointKey = pkey(part.pins[0][0], part.pins[0][1]);
    const previous = pointByNetName.get(domainName);
    if (previous) unionPoints(previous, pointKey); else pointByNetName.set(domainName, pointKey);
  }
  // sheet pins are connection points of the parent sheet (the engine joins them to the child ports when flattening)
  for (const sheet of doc.sheets || []) for (const sheetPin of sheet.pins || []) { const at = sheetPinAt(sheet, sheetPin); const pointKey = pkey(at[0], at[1]); ensurePoint(pointKey); incrementDegree(pointKey); }

  const netIndexByRoot = new Map<string, number>();
  let netCount = 0;
  if (groundKey) netIndexByRoot.set(findRoot(groundKey), netCount++);
  const netOf = new Map<string, number>();
  for (const pointKey of parentByPoint.keys()) {
    const root = findRoot(pointKey);
    let netId = netIndexByRoot.get(root);
    if (netId === undefined) { netId = netCount++; netIndexByRoot.set(root, netId); }
    netOf.set(pointKey, netId);
  }
  if (!groundKey && netCount === 0) netCount = 1;

  const pinNets = doc.parts.map(part => part.pins.map(pin => netOf.get(pkey(pin[0], pin[1]))!));
  const wireNet = wireEndpoints.map(([startKey]) => netOf.get(startKey)!);
  const netMembers: string[][] = Array.from({ length: netCount }, () => []);
  doc.parts.forEach((part, partIndex) => part.pins.forEach((_, pinIndex) => {
    const netId = pinNets[partIndex][pinIndex];
    if (part.type !== 'gnd' && netMembers[netId].length < 6) netMembers[netId].push(part.pins.length > 1 ? `${part.id} pin ${pinIndex + 1}` : part.id);
  }));
  const netNames = new Map<number, string>();
  for (const label of doc.labels) if (!isBusName(label.name)) netNames.set(netOf.get(pkey(label.at[0], label.at[1]))!, label.name);
  for (const globalLabel of doc.globals || []) netNames.set(netOf.get(pkey(globalLabel.at[0], globalLabel.at[1]))!, globalLabel.name);
  for (const port of doc.ports || []) netNames.set(netOf.get(pkey(port.at[0], port.at[1]))!, port.name);
  for (const powerFlag of doc.power || []) netNames.set(netOf.get(pkey(powerFlag.at[0], powerFlag.at[1]))!, powerFlag.net);
  for (const part of doc.parts) { const domainName = part.type === 'gnd' && part.pins.length ? gndDomain(part.p) : ''; if (domainName) netNames.set(netOf.get(pkey(part.pins[0][0], part.pins[0][1]))!, domainName); }

  const junctions: Pt[] = [];
  for (const [pointKey, connectionCount] of degree) if (connectionCount >= 3) junctions.push(pointKey.split(',').map(Number) as Pt);

  const openPins: Topology['openPins'] = [];
  doc.parts.forEach(part => {
    if (part.type === 'gnd') return;
    part.pins.forEach((pin, pinIndex) => {
      if ((degree.get(pkey(pin[0], pin[1])) || 0) <= 1) openPins.push({ part: part.id, pin: pinIndex, at: [pin[0], pin[1]] });
    });
  });

  // spanning forest over wires (BFS), stored leaves first
  const adjacency = new Map<string, { w: number; o: string }[]>();
  const addAdjacency = (pointKey: string, wireIndex: number, otherKey: string) => { let edges = adjacency.get(pointKey); if (!edges) adjacency.set(pointKey, edges = []); edges.push({ w: wireIndex, o: otherKey }); };
  wireEndpoints.forEach(([startKey, endKey], wireIndex) => { if (startKey !== endKey) { addAdjacency(startKey, wireIndex, endKey); addAdjacency(endKey, wireIndex, startKey); } });
  // shorted parts: edges with no wire (-1), so the tree passes the current across them
  for (const [firstKey, secondKey] of shortedPairs) if (firstKey !== secondKey) { addAdjacency(firstKey, -1, secondKey); addAdjacency(secondKey, -1, firstKey); }
  const visited = new Set<string>();
  const treeEdges: TreeEdge[] = [];
  for (const startPoint of adjacency.keys()) {
    if (visited.has(startPoint)) continue;
    visited.add(startPoint);
    const queue = [startPoint];
    for (let queueIndex = 0; queueIndex < queue.length; queueIndex++) {
      const pointKey = queue[queueIndex];
      for (const edge of adjacency.get(pointKey)!) {
        if (visited.has(edge.o)) continue;
        visited.add(edge.o);
        treeEdges.push({ child: edge.o, parent: pointKey, wire: edge.w, aIsParent: edge.w >= 0 && wireEndpoints[edge.w][0] === pointKey });
        queue.push(edge.o);
      }
    }
  }
  treeEdges.reverse();

  return { netOf, nNets: netCount, hasGround: !!groundKey, pinNets, wireNet, junctions, openPins, degree, tree: treeEdges, netMembers, netNames };
}

/** Wire currents (positive = flowing from wire end a to end b) from pin currents, tree method. */
/** Integer form of the tree method for one (doc, topology): built once per topology, so the per-frame pass
 *  allocates nothing and does no string / Map work (it runs every animation frame on the UI thread). */
interface WirePlan { doc: BscDoc; nPts: number; ptIndex: Map<string, number>; pinPt: Int32Array; partStart: Int32Array; child: Int32Array; parent: Int32Array; wire: Int32Array; sign: Float64Array; inj: Float64Array }
const plans = new WeakMap<Topology, WirePlan>();
function wirePlan(doc: BscDoc, topo: Topology): WirePlan {
  const cached = plans.get(topo);
  if (cached && cached.doc === doc) return cached;
  const ptIndex = new Map<string, number>();
  const pointIndex = (pointKey: string) => { let index = ptIndex.get(pointKey); if (index === undefined) { index = ptIndex.size; ptIndex.set(pointKey, index); } return index; };
  const partStart = new Int32Array(doc.parts.length + 1);
  for (let partIndex = 0; partIndex < doc.parts.length; partIndex++) partStart[partIndex + 1] = partStart[partIndex] + doc.parts[partIndex].pins.length;
  const pinPt = new Int32Array(partStart[doc.parts.length]);
  doc.parts.forEach((part, partIndex) => part.pins.forEach((pin, pinIndex) => { pinPt[partStart[partIndex] + pinIndex] = pointIndex(pkey(pin[0], pin[1])); }));
  const edgeCount = topo.tree.length;
  const child = new Int32Array(edgeCount), parent = new Int32Array(edgeCount), wire = new Int32Array(edgeCount), sign = new Float64Array(edgeCount);
  topo.tree.forEach((treeEdge, edgeIndex) => { child[edgeIndex] = pointIndex(treeEdge.child); parent[edgeIndex] = pointIndex(treeEdge.parent); wire[edgeIndex] = treeEdge.wire; sign[edgeIndex] = treeEdge.aIsParent ? -1 : 1; });
  const plan: WirePlan = { doc, nPts: ptIndex.size, ptIndex, pinPt, partStart, child, parent, wire, sign, inj: new Float64Array(ptIndex.size) };
  plans.set(topo, plan);
  return plan;
}

export function wireCurrents(doc: BscDoc, topo: Topology, pinI: ArrayLike<number>[], out?: Float64Array, extra?: Map<string, number>): Float64Array {
  const wireCurrentValues = out && out.length === doc.wires.length ? out : new Float64Array(doc.wires.length);
  wireCurrentValues.fill(0);
  const plan = wirePlan(doc, topo);
  const injected = plan.inj;
  injected.fill(0);
  const simulatedPartCount = Math.min(doc.parts.length, pinI.length);
  for (let partIndex = 0; partIndex < simulatedPartCount; partIndex++) {
    const pinCurrents = pinI[partIndex];
    if (!pinCurrents) continue;
    const firstPin = plan.partStart[partIndex], pinCount = plan.partStart[partIndex + 1] - firstPin;
    for (let pinIndex = 0; pinIndex < pinCount; pinIndex++) { const pinCurrent = pinCurrents[pinIndex]; if (pinCurrent) injected[plan.pinPt[firstPin + pinIndex]] -= pinCurrent; }
  }
  // extra: current INTO something else at a point (sheet pins), like a pin current
  if (extra) for (const [pointKey, current] of extra) { const pointIndex = plan.ptIndex.get(pointKey); if (pointIndex !== undefined) injected[pointIndex] -= current; }
  const edgeCount = plan.child.length;
  for (let edgeIndex = 0; edgeIndex < edgeCount; edgeIndex++) {
    const currentAtChild = injected[plan.child[edgeIndex]];
    if (plan.wire[edgeIndex] >= 0) wireCurrentValues[plan.wire[edgeIndex]] = plan.sign[edgeIndex] * currentAtChild;
    injected[plan.parent[edgeIndex]] += currentAtChild;
  }
  return wireCurrentValues;
}

export function describeNet(topo: Topology, net: number): string {
  const name = topo.netNames.get(net);
  const members = topo.netMembers[net] || [];
  return `Net ${name ? name : 'N' + net}${members.length ? ' (' + members.join(', ') + ')' : ''}`;
}
