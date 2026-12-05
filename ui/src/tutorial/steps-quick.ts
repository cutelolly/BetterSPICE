// The Quick intro: eight steps, about two minutes. Place a part, wire it, probe it, run it, change it.
// Every Try-it step waits for the real change in the practice circuit (check) and offers "Do it for me".
import * as C from '@/state/circuit';
import * as S from '@/state/sim';
import { openMenu } from '@/state/ui';
import type { Step, Cue } from './types';
import { ensureResistor, ensureWireIn, ensureLoop, ensureProbes, R_AT, R_BOX, partOf, joined } from './practice';
import { openPane } from './practice';

const BASE_IDS = new Set(['V1', 'C1', 'GND1', 'GND2']);
const extraParts = () => C.doc.peek().parts.filter(p => !BASE_IDS.has(p.id));
const pinPath = (pa: string, a: number, pb: string, b: number, labels: [string, string], sides?: ['t' | 'b', 't' | 'b']): Cue[] => {
  const d = C.doc.peek();
  const x = d.parts.find(p => p.id === pa)?.pins[a], y = d.parts.find(p => p.id === pb)?.pins[b];
  return x && y ? [{ type: 'path', from: x, to: y, labels, sides }] : [];
};
const wrongWire = (before: number) => C.doc.peek().wires.length > before;

let wiresAtEnter = 0;

export const QUICK: Step[] = [
  {
    id: 'q-library', title: 'Find parts in the library',
    body: 'Every part starts here. Open a category and click a tile, or type in the search box to look through <b>{models}</b> models. Press {key:tools.search} to jump to the search from anywhere.',
    targets: [{ sel: 'aside.lib', pad: 0 }], anchor: { sel: '#lib-search' }, side: 'r',
    enter: () => openPane('lib'),
  },
  {
    id: 'q-place', title: 'Place a resistor',
    body: 'Every part has a one-letter key. The resistor is {key:place.res}. Pick it up, then click where it should go.',
    targets: [{ sel: 'main.canvas', pad: 0, live: true }], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { C.tool.value = { kind: 'select' }; },
    tryIt: {
      wait: 'Press {key:place.res}, then click the dashed spot on the sheet.',
      done: '<b>R1</b> is on the sheet, 1 k&#937; by default. Placing stays on until you press <kbd>Esc</kbd>. The tour has put the tool away for you.',
      check: () => { const ok = !!partOf('res'); if (ok && C.tool.peek().kind === 'place') C.tool.value = { kind: 'select' }; return ok; },
      doIt: () => { C.applyOps({ op: 'add', part: { type: 'res', at: R_AT } }, 'user', { summary: 'Placed a resistor (tour)' }); },
      cues: () => [{ type: 'spot', grid: R_BOX, label: 'Click here' }],
      hint: () => { const x = extraParts().find(p => p.type !== 'res'); return x ? `That is a ${x.type}, not a resistor. Press {key:edit.undo} to take it back, then press {key:place.res}.` : null; },
    },
  },
  {
    id: 'q-wire-in', title: 'Wire two pins',
    body: 'Drag from a pin to another pin and a wire snaps in between. {key:tool.wire} picks the wire tool if you prefer clicking.',
    targets: [{ sel: 'main.canvas', pad: 0, live: true }], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureResistor(); wiresAtEnter = C.doc.peek().wires.length; },
    tryIt: {
      wait: 'Drag from the top pin of <b>V1</b> to the left pin of <b>R1</b>.',
      done: 'V1 and R1 are joined. The wire is a net now: everything on it shares one voltage.',
      check: () => { const r = partOf('res'); return !!r && joined('V1', 0, r.id, 0); },
      doIt: () => { const r = partOf('res'); if (r) C.applyOps({ op: 'wire', a: [12, 8], b: r.pins[0], via: 'hv' }, 'user', { summary: 'Wired V1 to R1 (tour)' }); },
      cues: () => { const r = partOf('res'); return r ? pinPath('V1', 0, r.id, 0, ['Start on this pin', 'Drop on this pin']) : []; },
      hint: () => (wrongWire(wiresAtEnter) ? 'That wire does not join V1\'s top pin to R1\'s left pin. Press {key:edit.undo} and drag from one pin to the other.' : null),
    },
  },
  {
    id: 'q-wire-out', title: 'Close the loop',
    body: 'One more wire, from the resistor to the capacitor. Once the loop is closed the wires take colour and dots start to move: the circuit was running all along and now has something to run.',
    targets: [{ sel: 'main.canvas', pad: 0, live: true }], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureWireIn(); wiresAtEnter = C.doc.peek().wires.length; },
    tryIt: {
      wait: 'Drag from the right pin of <b>R1</b> to the top pin of <b>C1</b>.',
      done: 'The loop is closed: the source charges C1 through R1.',
      check: () => { const r = partOf('res'); return !!r && joined(r.id, 1, 'C1', 0); },
      doIt: () => { const r = partOf('res'); if (r) C.applyOps({ op: 'wire', a: r.pins[1], b: [34, 8], via: 'hv' }, 'user', { summary: 'Wired R1 to C1 (tour)' }); },
      cues: () => { const r = partOf('res'); return r ? pinPath(r.id, 1, 'C1', 0, ['Start on this pin', 'Drop on this pin'], ['b', 'b']) : []; },
      hint: () => (wrongWire(wiresAtEnter) ? 'That wire does not join R1\'s right pin to C1\'s top pin. Press {key:edit.undo} and drag from one pin to the other.' : null),
    },
  },
  {
    id: 'q-probe', title: 'Add a probe',
    body: 'A probe sends the voltage of one wire to the scope. Press {key:tool.probe}, then click a wire.',
    targets: [{ sel: 'main.canvas', pad: 0, live: true }], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureLoop(); C.tool.value = { kind: 'select' }; },
    tryIt: {
      wait: 'Press {key:tool.probe}, then click the wire between <b>V1</b> and <b>R1</b>.',
      done: 'The probe is on the sheet and its trace is on the scope.',
      check: () => { const ok = C.doc.peek().probes.length > 0; if (ok && C.tool.peek().kind === 'probe') C.tool.value = { kind: 'select' }; return ok; },
      doIt: () => { const r = partOf('res'); if (r) C.applyOps({ op: 'probe', probe: { label: 'V IN', kind: 'v', at: [(12 + r.pins[0][0]) >> 1, 8] } }, 'user', { summary: 'Added a probe (tour)' }); },
      cues: () => { const r = partOf('res'); return r ? [{ type: 'pin', at: [(12 + r.pins[0][0]) >> 1, 8], label: 'Click this wire' }] : []; },
    },
  },
  {
    id: 'q-run', title: 'Run it and read the scope',
    body: '<b>Run</b> starts and pauses the live simulation ({key:sim.toggle}). <b>Timebase</b> sets how fast simulated time passes, and {key:sim.speed1000} to {key:sim.speed1} pick a speed. The scope draws what your probes see, as it happens.',
    targets: [{ sel: 'button.run', up: 1, pad: 3, live: true }, { sel: '.speedgrp[aria-label="Simulation speed"]', pad: 3, live: true }, { sel: '.dock-body', up: 1, pad: 0 }], side: 'b', anchor: { sel: 'button.run' },
    enter: () => { ensureProbes(); openPane('dock'); S.pause(); },
    tryIt: {
      wait: 'Press <b>Run</b> in the toolbar, or {key:sim.toggle}.',
      done: 'It is running. Press {key:sim.speed10} to make circuit time pass faster or {key:sim.speed1000} to make it slower, and watch the scope change.',
      check: () => S.running.value,
      doIt: () => S.play(),
    },
  },
  {
    id: 'q-change', title: 'Change a value while it runs',
    body: 'Click <b>C1</b>, then change its capacitance in the Inspector: type a new value and press <kbd>Enter</kbd>, or drag the slider. The scope reacts at once, with no restart.',
    targets: [{ sel: 'main.canvas', pad: 0, live: true }, { sel: '.insp-panel', pad: 0, live: true }], primary: 1, anchor: { sel: '.insp-panel' }, side: 'b',
    enter: () => { ensureProbes(); S.play(); openPane('side'); C.selection.value = []; },
    tryIt: {
      wait: 'Click <b>C1</b>, then give <b>Capacitance</b> a new value in the Inspector.',
      done: 'C1 is changed and the circuit kept running. {key:edit.undo} puts it back.',
      check: () => { const c = C.doc.value.parts.find(p => p.id === 'C1'); return !!c && Math.abs((c.p?.c as number) - 1e-7) > 1e-12; },
      doIt: () => { C.applyOps({ op: 'set', id: 'C1', key: 'c', value: 4.7e-8 }, 'user', { summary: 'Changed C1 (tour)' }); },
    },
  },
  {
    id: 'q-help', title: 'Come back any time',
    body: 'Both tours live under <b>Help</b>. <b>Quick intro</b> is this two-minute one. <b>Full tour</b> goes through every part of the app and remembers the chapter you reached. The command palette finds them too: {key:palette}, then type <b>tour</b>.',
    targets: [{ sel: '.drop[data-tour-menu="Help"], .drop[aria-label="Help"]', pad: 4 }, { sel: '.mbtn[data-menu="Help"]', pad: 2 }], side: 'b', anchor: { sel: '.mbtn[data-menu="Help"]' },
    allow: { menu: 'Help' },
    enter: () => { openMenu.value = 'Help'; },
    leave: () => { if (openMenu.peek() === 'Help') openMenu.value = null; },
    next: 'Finish',
  },
];
