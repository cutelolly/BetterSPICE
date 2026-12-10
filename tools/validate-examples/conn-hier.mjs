#!/usr/bin/env node
// Connectivity proof for a hierarchical example against its flat original: the partition of every part pin into nets is
// computed from the .bsc itself (wire ends, pins at a point, labels of one name, ground parts, sheet pins joined to the
// child's ports by name) and compared; ids, types, values and probes' nets are compared too.
// Usage: node tools/validate-examples/conn-hier.mjs <file.bsc> [<other.bsc> | git:<rev>]   (default: HEAD's copy of the file)
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const pointKey = (point) => point[0] + ',' + point[1];
const isGround = (netName) => /^(0|gnd)$/i.test(String(netName));

export function partition(doc) {
  const parent = new Map();
  const find = (key) => { if (!parent.has(key)) parent.set(key, key); while (parent.get(key) !== key) { parent.set(key, parent.get(parent.get(key))); key = parent.get(key); } return key; };
  const union = (firstKey, secondKey) => { firstKey = find(firstKey); secondKey = find(secondKey); if (firstKey !== secondKey) parent.set(firstKey, secondKey); };
  const pinsOf = [];
  const walk = (sheetDoc, prefix, instanceId) => {
    const pointId = (point) => `${prefix}@${pointKey(point)}`;
    for (const wire of sheetDoc.wires || []) union(pointId([wire[0], wire[1]]), pointId([wire[2], wire[3]]));
    const byName = new Map();
    for (const label of sheetDoc.labels || []) { if (isGround(label.name)) union(pointId(label.at), 'GROUND'); else { const key = `L|${prefix}|${label.name}`; union(pointId(label.at), key); byName.set(label.name, key); } }
    for (const globalLabel of sheetDoc.globals || []) union(pointId(globalLabel.at), `G|${globalLabel.name}`);
    for (const part of sheetDoc.parts) {
      if (part.type === 'gnd') union(pointId(part.pins[0]), 'GROUND');
      if (part.type !== 'gnd') part.pins.forEach((pin, pinIndex) => pinsOf.push([`${prefix}${part.id}:${pinIndex}`, pointId(pin), part]));
    }
    if (instanceId) for (const port of sheetDoc.ports || []) union(pointId(port.at), `P|${instanceId}:${port.name}`);
    for (const sheet of sheetDoc.sheets || []) {
      const id = `${prefix}${sheet.id}`;
      for (const sheetPin of sheet.pins || []) {
        const [originX, originY] = sheet.at, [width, height] = sheet.size;
        const point = sheetPin.side === 'r' ? [originX + width, originY + sheetPin.offset] : sheetPin.side === 't' ? [originX + sheetPin.offset, originY] : sheetPin.side === 'b' ? [originX + sheetPin.offset, originY + height] : [originX, originY + sheetPin.offset];
        union(pointId(point), `P|${id}:${sheetPin.name}`);
      }
      if (sheet.doc) walk(sheet.doc, `${id}/`, id);
    }
  };
  walk(doc, '', '');
  const groups = new Map();
  for (const [name, key] of pinsOf) { const rootKey = find(key); if (!groups.has(rootKey)) groups.set(rootKey, []); groups.get(rootKey).push(name.replace(/^.*\//, '')); }
  const parts = new Map(); // id -> type + params
  const collect = (sheetDoc) => { for (const part of sheetDoc.parts) if (part.type !== 'gnd') parts.set(part.id, JSON.stringify([part.type, part.variant ?? null, part.p ?? part.params ?? null])); for (const sheet of sheetDoc.sheets || []) if (sheet.doc) collect(sheet.doc); };
  collect(doc);
  return { nets: new Set([...groups.values()].map(group => group.sort().join('|'))), parts };
}

export function compare(firstDoc, secondDoc) {
  const firstPartition = partition(firstDoc), secondPartition = partition(secondDoc), differences = [];
  for (const [id, serializedPart] of firstPartition.parts) if (!secondPartition.parts.has(id)) differences.push(`part ${id} missing in the second`); else if (secondPartition.parts.get(id) !== serializedPart) differences.push(`part ${id} differs: ${serializedPart} vs ${secondPartition.parts.get(id)}`);
  for (const id of secondPartition.parts.keys()) if (!firstPartition.parts.has(id)) differences.push(`part ${id} missing in the first`);
  for (const net of firstPartition.nets) if (!secondPartition.nets.has(net)) differences.push(`net only in the first: ${net}`);
  for (const net of secondPartition.nets) if (!firstPartition.nets.has(net)) differences.push(`net only in the second: ${net}`);
  return { out: differences, nets: firstPartition.nets.size, parts: firstPartition.parts.size };
}

if (process.argv[1] && process.argv[1].endsWith('conn-hier.mjs')) {
  const firstFile = resolve(process.argv[2]);
  const other = process.argv[3];
  const relativePath = relative(root, firstFile).split(String.fromCharCode(92)).join('/');
  const secondText = other && !other.startsWith('git:') ? readFileSync(other, 'utf8') : execFileSync('git', ['show', `${other ? other.slice(4) : 'HEAD'}:${relativePath}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  const result = compare(JSON.parse(readFileSync(firstFile, 'utf8')), JSON.parse(secondText));
  if (result.out.length) { console.log(`${relativePath}: ${result.out.length} differences`); result.out.slice(0, 20).forEach(line => console.log('  ' + line)); process.exit(1); }
  console.log(`${relativePath}: identical connectivity (${result.parts} parts, ${result.nets} nets)`);
}
