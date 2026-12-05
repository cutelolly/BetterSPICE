// The Full tour: eleven chapters, each a list of steps (see types.ts). Chapters start on their own: a step makes sure the
// practice circuit has what it needs (practice.ts ensure*), so a chapter can be opened from the list in any order.
// Every sentence here was done by hand in the running app; tools/qa/tutorial.mjs does every step again with real input.
import * as C from '@/state/circuit';
import * as S from '@/state/sim';
import { dialog, openMenu, scopeTab, viewMode } from '@/state/ui';
import { dockExtra } from '@/panels/dock-state';
import { analysisKind, analysisResult, runCurrentAnalysis } from '@/panels/analysis/state';
import { scopesShown, addScope } from '@/panels/scope/scopes';
import { openModelDialog, placementOf } from '@/panels/model/ModelDialog';
import { models, ensureAll } from '@/panels/library/catalog';
import { proposeModule } from '@/editor/modules';
import { mismatchOfModel } from '@/panels/library/datasheetMismatch';
import { planSpec } from '@/panels/modules/state';
import type { Chapter, Cue, Step } from './types';
import { ensureLoop, ensureLabels, ensureProbes, openPane, partOf, freshLoop, clearSearch } from './practice';

const canvas = { sel: 'main.canvas', pad: 0, live: true } as const;
/** a menu opened for reading; `items` names the entries the step is about (the rest of a big menu stays dimmed, so the card can sit over it) */
const menuStep = (menu: string, pre?: () => void, items?: string[]) => ({ allow: { menu }, enter: () => { pre?.(); openMenu.value = menu; }, leave: () => { if (openMenu.peek() === menu) openMenu.value = null; }, targets: [...(items ? [{ sel: `.mbtn[data-menu="${menu}"]`, pad: 2 }, ...items.map(t => ({ sel: `.drop[data-tour-menu="${menu}"], .drop[aria-label="${menu}"]`, text: t, pad: 2 }))] : [{ sel: `.drop[data-tour-menu="${menu}"], .drop[aria-label="${menu}"]`, pad: 4 }, { sel: `.mbtn[data-menu="${menu}"]`, pad: 2 }])], anchor: { sel: `.mbtn[data-menu="${menu}"]` }, side: 'b' as const });
const closeDialog = (id: string) => () => { if (dialog.peek() === id) dialog.value = null; };
const hasPart = (type: string) => C.doc.value.parts.some(p => p.type === type);
const spot = (grid: [number, number, number, number], label: string): Cue => ({ type: 'spot', grid, label });
const dialogOf = (aria: string) => ({ sel: `.dlg[aria-label="${aria}"], [role="dialog"][aria-label="${aria}"]`, pad: 0, live: true });

/** the selected part of a type (the tour selects it so the inspector shows it) */
const select = (id: string) => { C.selection.value = [id]; };
/** the dock on its Scope tab (a step about the scope must not meet the user's Console or Logic tab) */
const scopeView = () => { openPane('dock'); scopeTab.value = 'scope'; dockExtra.value = 'none'; };

/* ================================================================== 1 The window */
let z0 = 1, zT = 0;
const ch1: Step[] = [
  { id: 'w-menu', title: 'Menus and the view switch', enter: () => { freshLoop(); },
    body: 'Everything the app can do is in a menu, with its key beside it. At the right: the circuit\'s name with <b>saved</b>, <b>edited</b> or <b>not saved</b>, and the switch between <b>Schematic</b>, <b>Analysis</b> and <b>Split</b>.',
    targets: [{ sel: 'nav.menu', pad: 0 }], anchor: { sel: '.viewsw' }, side: 'b' },
  { id: 'w-tool', title: 'The toolbar',
    body: 'Undo and redo, the drawing tools (select, wire, probe), <b>Run</b> and <b>Pause</b>, step, reset to zero, the circuit time, the <b>Timebase</b> and the speed of the current dots. At the right, <b>Simulate</b> runs an accurate transient ({key:sim.simulate}).',
    targets: [{ sel: '.tool', pad: 0 }], side: 'b' },
  { id: 'w-lib', title: 'The library', enter: () => openPane('lib'),
    body: 'Parts and models live here. Click a tile to pick that part up, then click the sheet to place it. The key beside a category heading ({key:place.res} for resistors) picks up its main part. The chips filter by vendor or model format, and <b>My parts</b> holds your own.',
    targets: [{ sel: 'aside.lib', pad: 0 }], anchor: { sel: '#lib-search' }, side: 'r' },
  { id: 'w-canvas', title: 'Zoom the sheet', enter: () => { ensureLoop(); C.fitRequest.value++; z0 = 0; zT = performance.now(); }, leave: () => { C.fitRequest.value++; },
    body: 'The sheet is the schematic. While it runs, wire colour is voltage and moving dots are current. Hold the pointer over anything for its readings.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    tryIt: {
      wait: 'Turn the mouse wheel over the sheet to zoom at the pointer. Pan with the middle or right button. {key:view.fit} fits everything.',
      done: 'The sheet zooms where the pointer is. {key:view.fit} fits the whole circuit in the window again.',
      // the view settles after the fit (about half a second); the zoom the user starts from is the one after it
      check: () => { const z = C.view.value.zoom; if (performance.now() - zT < 700) { z0 = z; return false; } return Math.abs(z - z0) > 0.01; },
      doIt: () => { const v = C.view.peek(); C.view.value = { ...v, zoom: v.zoom * 1.25, animate: true }; },
    } },
  { id: 'w-side', title: 'Inspector and Measurements', enter: () => { openPane('side'); },
    body: 'The <b>Inspector</b> shows the part you select: its readings, its model and its parameters, each with a slider. <b>Measurements</b> below lists every part with its value, voltage, current and power, live.',
    targets: [{ sel: 'aside.side', pad: 0 }], anchor: { sel: '.insp-panel' }, side: 'l' },
  { id: 'w-dock', title: 'The dock', enter: () => { openPane('dock'); },
    body: 'The tabs along the bottom hold the <b>Scope</b>, <b>Bode</b>, <b>FFT</b>, <b>Logic</b>, <b>Console</b>, <b>Diagnostics</b>, <b>Activity</b> and <b>Modules</b>. {key:view.scope} to {key:view.modules} open them in that order.',
    targets: [{ sel: 'section.scope', pad: 0 }], anchor: { sel: '.stabs' }, side: 't' },
  { id: 'w-status', title: 'The status bar',
    body: 'It names the live engine and says whether it is running or paused, the time step, and how many problems the circuit has (the <b>Diagnostics</b> badge, {key:view.diagnostics}). While a tool is active it tells you what a click will do.',
    targets: [{ sel: 'footer.status', pad: 0 }], side: 't' },
  { id: 'w-palette', title: 'The command palette',
    body: 'Anything in any menu can be found by name, and so can parts and models.',
    allow: { dialog: 'palette', keys: true }, targets: [dialogOf('Command palette')], anchor: { sel: '.pal' }, side: 'l',
    leave: closeDialog('palette'),
    tryIt: {
      wait: 'Press {key:palette}.',
      done: 'Type a few letters, press <kbd>Enter</kbd> to run the top match, or <kbd>Esc</kbd> to close it. The tour closes it for you when you go on.',
      check: () => dialog.value === 'palette',
      doIt: () => { dialog.value = 'palette'; },
    } },
];

/* ================================================================== 2 Drawing and editing */
let lAt = 0;
const ensureInductor = () => { ensureLoop(); if (!hasPart('ind')) C.applyOps({ op: 'add', part: { type: 'ind', at: [26, 16] } }, 'user', { history: false }); };
const L_BOX: [number, number, number, number] = [24, 14, 5, 4];
const ch2: Step[] = [
  { id: 'd-keys', title: 'Every part has a key',
    body: 'Press a letter to pick a part up: {key:place.res} resistor, {key:place.cap} capacitor, {key:place.ind} inductor, {key:place.diode} diode, {key:place.vdc} voltage source, {key:tool.gnd} ground. The <b>Place</b> menu lists every part with its key. <kbd>Esc</kbd> puts the part down.',
    ...menuStep('Place', freshLoop, ['Resistor', 'Capacitor', 'Inductor', 'Diode', 'DC voltage source', 'Ground']) },
  { id: 'd-place', title: 'Place an inductor',
    body: 'Parts snap to the grid. Pick one up with its key, then click.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureLoop(); C.tool.value = { kind: 'select' }; },
    tryIt: {
      wait: 'Press {key:place.ind}, then click the dashed spot below the resistor.',
      done: '<b>L1</b> is on the sheet. It is not wired to anything yet, so it does nothing. Placing stays on until <kbd>Esc</kbd>. The tour has put the tool away.',
      check: () => { const ok = hasPart('ind'); if (ok && C.tool.peek().kind === 'place') C.tool.value = { kind: 'select' }; return ok; },
      doIt: () => { C.applyOps({ op: 'add', part: { type: 'ind', at: [26, 16] } }, 'user', { summary: 'Placed an inductor (tour)' }); },
      cues: () => [spot(L_BOX, 'Click here')],
    } },
  { id: 'd-move', title: 'Move a part',
    body: 'Drag a part by its body and it moves on the grid. Release and it stays where it is.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureInductor(); lAt = partOf('ind')!.pins[0][0]; },
    tryIt: {
      wait: 'Drag <b>L1</b> to a new place.',
      done: 'L1 moved. Undo ({key:edit.undo}) takes any edit back, one at a time.',
      check: () => { const l = partOf('ind'); return !!l && (l.pins[0][0] !== lAt || l.pins[0][1] !== 16); },
      doIt: () => { const l = partOf('ind'); if (l) C.applyOps({ op: 'move', ids: [l.id], dx: 6, dy: 0 }, 'user', { summary: 'Moved L1 (tour)' }); },
      cues: () => { const l = partOf('ind'); return l ? [{ type: 'pin', at: [(l.pins[0][0] + l.pins[1][0]) / 2, l.pins[0][1]], label: 'Drag this part' }] : []; },
    } },
  { id: 'd-rotate', title: 'Rotate it',
    body: 'Click a part to select it, then rotate it. The same keys turn a part that is still on the pointer.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureInductor(); },
    tryIt: {
      wait: 'Click <b>L1</b>, then press {key:edit.rotate}.',
      done: 'L1 turned a quarter. {key:edit.mirror} mirrors a part.',
      check: () => { const l = partOf('ind'); return !!l && l.pins[0][0] === l.pins[1][0]; },
      doIt: () => { const l = partOf('ind'); if (l) C.applyOps({ op: 'rotate', ids: [l.id] }, 'user', { summary: 'Rotated L1 (tour)' }); },
      cues: () => { const l = partOf('ind'); return l ? [{ type: 'pin', at: [(l.pins[0][0] + l.pins[1][0]) / 2, (l.pins[0][1] + l.pins[1][1]) / 2], label: 'Select this part' }] : []; },
    } },
  { id: 'd-label', title: 'Name a net',
    body: 'A net is everything one wire joins. Naming it makes every reading use your name instead of a made-up one.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureLoop(); C.tool.value = { kind: 'select' }; },
    tryIt: {
      wait: 'Press {key:tool.label}, click the wire between <b>R1</b> and <b>C1</b>, type a name and press <kbd>Enter</kbd>.',
      done: 'The net has a name. <kbd>Esc</kbd> leaves the label tool. Labels with one name join their nets even without a wire.',
      check: () => { const ok = C.doc.value.labels.length > 0; if (ok && C.tool.peek().kind === 'label') C.tool.value = { kind: 'select' }; return ok; },
      doIt: () => { const r = partOf('res'); if (r) C.applyOps({ op: 'label', name: 'OUT', at: [(r.pins[1][0] + 34) >> 1, 8] }, 'user', { summary: 'Named a net (tour)' }); },
      cues: () => { const r = partOf('res'); return r ? [{ type: 'pin', at: [(r.pins[1][0] + 34) >> 1, 8], label: 'Click this wire' }] : []; },
    } },
  { id: 'd-undo', title: 'Undo is always there',
    body: 'Every edit is one step you can take back, in order, and put forward again.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureLoop(); },
    tryIt: {
      wait: 'Press {key:edit.undo}. {key:edit.redo} puts the step back.',
      done: 'The last edit is undone and waits under <b>Redo</b>. Each tab keeps its own undo history, so your own circuits are not mixed in.',
      check: () => C.canRedo.value,
      hint: () => (C.canUndo.value ? null : 'Nothing to undo yet. Press <b>Do it for me</b>, or go Back and make an edit first.'),
      doIt: () => { if (!C.canUndo.value) C.applyOps({ op: 'set', id: 'C1', key: 'c', value: 2.2e-7 }, 'user', { summary: 'Changed C1 (tour)' }); C.undo(); },
    } },
  { id: 'd-select', title: 'Select, copy, delete',
    body: 'Click a part, or drag a box around several. {key:edit.copy} and {key:edit.paste} copy and paste, {key:edit.duplicate} duplicates, {key:edit.delete} deletes, and the arrow keys nudge the selection one grid square (<kbd>Shift</kbd> five).',
    targets: [{ sel: 'main.canvas', pad: 0 }], anchor: { sel: 'main.canvas' }, side: 'r' },
];

/* ================================================================== 3 Parts and the library */
const libText = () => document.querySelector<HTMLInputElement>('#lib-search')?.value ?? '';
const ch3: Step[] = [
  { id: 'p-search', title: 'Search the library', enter: () => { freshLoop(); openPane('lib'); clearSearch(); },
    body: 'One search box covers {models} models, parts and the examples.',
    targets: [{ sel: 'aside.lib', pad: 0, live: true }], anchor: { sel: '#lib-search' }, side: 'r', allow: { keys: true },
    tryIt: {
      wait: 'Press {key:tools.search} to jump to the search box, then type <b>op amp</b> or a part number.',
      done: 'The list below the box is the matches. Click one to pick it up. <kbd>Esc</kbd> leaves the box.',
      check: () => libText().trim().length >= 2,
      doIt: () => { const i = document.querySelector<HTMLInputElement>('#lib-search'); if (i) { i.value = 'op amp'; i.dispatchEvent(new Event('input', { bubbles: true })); } },
    } },
  { id: 'p-chips', title: 'Filter by vendor or format', enter: () => { openPane('lib'); },
    body: 'The chips under the search box narrow the list to one vendor or model format, for example <b>TI</b> or <b>LTspice</b>. <b>Verified only</b> keeps the models that ran in ngspice unchanged, or after conversion, with no known issue.',
    targets: [{ sel: '.chips', pad: 6 }], anchor: { sel: '.chips' }, side: 'r' },
  { id: 'p-mine', title: 'My parts and the Part Wizard', enter: () => { openPane('lib'); },
    body: '<b>My parts</b> holds the parts and symbols you made or added. {key:tools.wizard} opens the <b>Part Wizard</b>, which walks you through building a part from a datasheet, and {key:tools.symbolEditor} opens the symbol editor.',
    targets: [{ sel: 'aside.lib', pad: 0 }], anchor: { sel: '.lib-h' }, side: 'r' },
  { id: 'p-families', title: 'Keys that open a family',
    body: 'Some keys pick up the usual part of a whole family: {key:place.tax.gates} a logic gate, {key:place.tax.header} a header, {key:place.tax.crystal} a crystal, {key:place.tax.optocoupler} an optocoupler. The <b>Place</b> menu lists every family with its key. The library has the other variants.',
    ...menuStep('Place', undefined, ['Gates and inverters', 'Crystals', 'Headers, terminals', 'Optocouplers']) },
];

/* ================================================================== 4 Models */
const ch4Spot: [number, number, number, number] = [24, 14, 6, 4];
const bat = () => C.doc.value.parts.find(p => /bat54/i.test(String(p.p?.model ?? p.p?.modelId ?? '')));
/** the BAT54 as the library places it (its model, library file and live-view fit), put on the sheet by the tour */
async function placeBat(undoable: boolean) {
  if (bat()) return;
  try {
    await ensureAll();
    const all = models.peek().filter(x => /^bat54$/i.test(x.mpn)), m = all.find(x => mismatchOfModel(x)) ?? all[0];
    if (!m) return;
    const pl = await placementOf(m);
    C.applyOps({ op: 'add', part: { type: pl.type, variant: pl.variant, at: [26, 16], p: pl.params } }, 'user', undoable ? { summary: 'Placed a BAT54 (tour)' } : { history: false });
  } catch (e) { console.error('tutorial: BAT54 could not be placed', e); }
}
const markedRow = () => document.querySelector<HTMLElement>('.results .mrow:has([data-ds-mark])');
/** puts the search text in the library box, as the user typed it */
async function searchBat() {
  openPane('lib');
  const i = document.querySelector<HTMLInputElement>('#lib-search');
  if (i && !/bat54/i.test(i.value)) { i.value = 'bat54'; i.dispatchEvent(new Event('input', { bubbles: true })); }
}
/** The row carrying the mark is not always the first of its part number (the best-ranked source is, the others sit behind
 *  "+N other models"): open that list when the mark is not on screen yet, so the step always points at a marked model. */
async function showMarkedRow() {
  for (let k = 0; k < 60 && !markedRow(); k++) {
    await new Promise(r => setTimeout(r, 100));
    const more = [...document.querySelectorAll<HTMLElement>('.results .mrow-more')].find(b => b.textContent?.startsWith('+') && /bat54/i.test(b.closest('.mrow')?.textContent ?? ''));
    if (more && !/loading catalog/.test(document.querySelector('.results')?.textContent ?? '')) { more.click(); await new Promise(r => setTimeout(r, 150)); }
  }
}
const ensureBat = async () => { ensureLoop(); await placeBat(false); const b = bat(); if (b) select(b.id); };
const ch4: Step[] = [
  { id: 'm-search', title: 'Find a part with a vendor model', enter: () => { freshLoop(); openPane('lib'); clearSearch(); },
    body: 'Most library entries are real parts from their makers, each with the maker\'s own SPICE model. Search for one by its number.',
    targets: [{ sel: 'aside.lib', pad: 0, live: true }], anchor: { sel: '#lib-search' }, side: 'r', allow: { keys: true },
    tryIt: {
      wait: 'Press {key:tools.search} and type <b>bat54</b>.',
      done: 'The matches are listed with their maker and format.',
      check: () => /bat54/i.test(libText()),
      doIt: () => { const i = document.querySelector<HTMLInputElement>('#lib-search'); if (i) { i.value = 'bat54'; i.dispatchEvent(new Event('input', { bubbles: true })); } },
    } },
  { id: 'm-mark', title: 'The ≠ datasheet note',
    body: 'A few vendor models carry <b>≠ datasheet</b>: the model is the maker\'s own, and it differs from the same maker\'s datasheet. Point at the mark to see which figure. It is a note, not a fault: the model still runs.',
    targets: [{ sel: '.results .mrow:has([data-ds-mark])', first: true, pad: 4, live: true }], anchor: { sel: '[data-ds-mark]', first: true }, side: 'r',
    enter: async () => { await searchBat(); await showMarkedRow(); } },
  { id: 'm-place', title: 'Place it',
    body: 'Click the BAT54 row with the <b>≠ datasheet</b> mark to pick the part up with its model, then click the sheet.',
    targets: [{ sel: 'aside.lib', pad: 0, live: true }, canvas], primary: 1, anchor: { sel: 'main.canvas' }, side: 'r', allow: { keys: true },
    enter: async () => { ensureLoop(); await searchBat(); await showMarkedRow(); },
    tryIt: {
      wait: 'Click the <b>BAT54</b> row with the mark in the library, then click the dashed spot.',
      done: 'The BAT54 is on the sheet as <b>X1</b>, with its maker\'s model.',
      check: () => { const ok = !!bat(); if (ok && C.tool.peek().kind === 'place') C.tool.value = { kind: 'select' }; return ok; },
      doIt: () => { void placeBat(true); },
      cues: () => [spot(ch4Spot, 'Click here')],
    } },
  { id: 'm-inspector', title: 'The model in the inspector',
    body: 'The inspector names the model, repeats the <b>≠ datasheet</b> note where there is one, and has the ways to change it: <b>Assign model…</b> picks another, and <b>Edit a copy of this model</b> changes the maker\'s own values in a copy kept in your circuit.',
    targets: [{ sel: '.insp-panel', pad: 0 }], anchor: { sel: '.insp-panel' }, side: 'l',
    enter: async () => { openPane('side'); await ensureBat(); } },
  { id: 'm-assign', title: 'Assign a model',
    body: 'The Assign model window lists the models that fit the selected part, with the vendor, the format and what the live view does with each.',
    allow: { dialog: 'model', keys: true }, targets: [{ sel: '.mdl [role="tablist"]', pad: 4 }], anchor: { sel: '.mdl [role="tablist"]' }, side: 'b',
    enter: async () => { await ensureBat(); }, leave: closeDialog('model'),
    tryIt: {
      wait: 'With the diode selected, press {key:part.assignModel}.',
      done: 'The tabs: <b>Library</b> lists the models that fit this part, <b>All parameters</b> shows every value, <b>Model text</b> shows the maker\'s own text, and for kinds such as diodes and transistors <b>Quick model</b> builds one from datasheet numbers.',
      check: () => dialog.value === 'model',
      doIt: () => { const b = bat(); if (b) openModelDialog(b.id, 'library'); else void ensureBat().then(() => { const x = bat(); if (x) openModelDialog(x.id, 'library'); }); },
    } },
  { id: 'm-copy', title: 'Edit a copy of a model',
    body: 'The <b>Model text</b> tab shows the maker\'s own model. <b>Edit a copy of this model</b> reads it into an editor. The copy is kept in your circuit, Simulate ({key:sim.simulate}) runs it, and the maker\'s file is never changed.',
    allow: { dialog: 'model', keys: true }, targets: [{ sel: '.mdl [role="tab"]', text: 'Model text', pad: 4 }, { sel: '.mdl .md-text-start button', pad: 4 }], anchor: { sel: '.mdl .md-text-start button' }, side: 'b', primary: 1,
    enter: async () => { await ensureBat(); const b = bat(); if (b) openModelDialog(b.id, 'text'); }, leave: closeDialog('model') },
  { id: 'm-quick', title: 'A model from the datasheet',
    body: 'No model, or one you do not trust? For a diode, a transistor, an op-amp and several other kinds, <b>Quick model</b> fits one from the numbers on the datasheet: type them and the fitted values appear as you go. Nothing changes on the part until you press <b>Apply</b>. {key:part.quickModel} opens it directly.',
    allow: { dialog: 'model', keys: true }, targets: [{ sel: '.mdl [role="tab"]', text: 'Quick model', pad: 4 }], anchor: { sel: '.mdl [role="tab"][aria-selected="true"]' }, side: 'b',
    enter: () => { ensureLoop(); if (!hasPart('diode')) C.applyOps({ op: 'add', part: { type: 'diode', at: [34, 16] } }, 'user', { history: false }); const d = partOf('diode'); if (d) openModelDialog(d.id, 'quick'); }, leave: closeDialog('model') },
];

/* ================================================================== 5 Live simulation and the inspector */
const speedNear = (v: number) => Math.abs(Math.log(S.speed.value / v)) < 0.05;
let step0 = 0;
/** the timebase when the timebase step began: a timebase already at 10 or 100 ms/s finished the step before a key was pressed */
let speed0 = 0;
const ch5: Step[] = [
  { id: 'l-pause', title: 'Pause and run', enter: () => { freshLoop(); ensureProbes(); openPane('dock'); S.play(); },
    body: 'The circuit runs the moment it is complete and stays live while you edit it.',
    targets: [{ sel: 'button.run', up: 1, pad: 3, live: true }, { sel: 'main.canvas', pad: 0 }], anchor: { sel: 'button.run' }, side: 'b', allow: { keys: true },
    tryIt: { wait: 'Press {key:sim.toggle} to pause.', done: 'Paused: time stands still and the scope keeps what it drew. {key:sim.toggle} runs it again.', check: () => !S.running.value, doIt: () => S.pause() } },
  { id: 'l-step', title: 'Step by hand', enter: () => { ensureProbes(); S.pause(); step0 = S.time.peek(); },
    body: 'While it is paused you can move one time step at a time, and go back to zero.',
    targets: [{ sel: 'button.run', up: 1, pad: 3, live: true }], anchor: { sel: 'button.run' }, side: 'b', allow: { keys: true },
    tryIt: { wait: 'Press {key:sim.step} a few times. {key:sim.reset} goes back to t = 0.', done: 'Each press moved the circuit on by one step.', check: () => S.time.value > step0, doIt: () => { void S.step(50); } } },
  { id: 'l-timebase', title: 'Choose the timebase', enter: () => { ensureProbes(); scopeView(); S.play(); speed0 = S.speed.peek(); },
    body: 'The timebase is how much circuit time passes per real second. The scope always shows the last six real seconds, so a slower timebase shows a shorter stretch of circuit time.',
    targets: [{ sel: '.speedgrp[aria-label="Simulation speed"]', pad: 3, live: true }, { sel: 'section.scope', pad: 0 }], anchor: { sel: '.speedgrp[aria-label="Simulation speed"]' }, side: 'b', allow: { keys: true },
    tryIt: { wait: 'Press {key:sim.speed100} for 10 ms per second, then {key:sim.speed10} for 100 ms per second.', done: 'The scope now spans a different stretch of circuit time. {key:sim.speed1000} is 1 ms per second, {key:sim.speed1} is real time.', check: () => !speedNear(speed0) && (speedNear(0.01) || speedNear(0.1)), doIt: () => S.setSpeed(speed0 > 0 && speedNear(0.01) ? 0.1 : 0.01) } },
  { id: 'l-edit', title: 'Change a part while it runs', enter: () => { ensureProbes(); S.play(); openPane('side'); C.selection.value = []; },
    body: 'Click a part and its parameters are in the inspector, each with a slider. A change takes effect at once, with no restart, and is one step in the undo list.',
    targets: [canvas, { sel: '.insp-panel', pad: 0, live: true }], primary: 1, anchor: { sel: '.insp-panel' }, side: 'b',
    tryIt: { wait: 'Click <b>R1</b>, then type a new <b>Resistance</b> in the inspector or drag its slider.', done: 'R1 changed and the circuit kept running. Watch the scope: the output changes size and arrives later.', check: () => { const r = partOf('res'); return !!r && Math.abs((r.p?.r as number) - 1000) > 1; }, doIt: () => { const r = partOf('res'); if (r) C.applyOps({ op: 'set', id: r.id, key: 'r', value: 2200 }, 'user', { summary: 'Changed R1 (tour)' }); } } },
  { id: 'l-dots', title: 'Colours and current dots',
    body: 'On the sheet, wire colour is voltage (by default green above ground and red below) and the moving dots are current. {key:view.currentSlower} and {key:view.currentFaster} slow the dots down and speed them up. The speed is for display only and does not change the simulation. {key:view.vcolor} swaps to orange and blue.',
    targets: [{ sel: 'main.canvas', pad: 0 }, { sel: '.speedgrp[aria-label="Current dot speed"]', pad: 3 }], primary: 1, anchor: { sel: '.speedgrp[aria-label="Current dot speed"]' }, side: 'b',
    enter: () => { ensureProbes(); S.play(); } },
];

/* ================================================================== 6 Probes, scopes and the dock */
const ch6: Step[] = [
  { id: 's-probe', title: 'Put a probe on a wire', enter: () => { freshLoop(); ensureLabels(); C.tool.value = { kind: 'select' }; },
    body: 'A probe sends one wire\'s voltage to the scope. Click a part instead of a wire and you get its current.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    tryIt: {
      wait: 'Press {key:tool.probe}, then click the wire after <b>R1</b>.',
      done: 'The probe and its trace are there. A probe is saved with the circuit.',
      check: () => { const ok = C.doc.value.probes.length > 0; if (ok && C.tool.peek().kind === 'probe') C.tool.value = { kind: 'select' }; return ok; },
      doIt: () => { const r = partOf('res'); if (r) C.applyOps({ op: 'probe', probe: { label: 'V OUT', kind: 'v', at: [(r.pins[1][0] + 34) >> 1, 8] } }, 'user', { summary: 'Added a probe (tour)' }); },
      cues: () => { const r = partOf('res'); return r ? [{ type: 'pin', at: [(r.pins[1][0] + 34) >> 1, 8], label: 'Click this wire' }] : []; },
    } },
  { id: 's-scope', title: 'Read the scope', enter: () => { ensureProbes(); scopeView(); S.play(); },
    body: 'Each trace has a chip above the plot with its live value: click it to hide or show the trace, right-click it for more. The right-click menu on the plot sets the scale, the trigger, cursors and statistics.',
    targets: [{ sel: 'section.scope', pad: 0 }], anchor: { sel: '.sp-legend' }, side: 't' },
  { id: 's-add', title: 'Add a second scope', enter: () => { ensureProbes(); scopeView(); },
    body: 'Signals of very different size need their own plot. A second scope sits below the first, and traces can be dragged between the scopes.',
    targets: [{ sel: 'section.scope', pad: 0, live: true }], anchor: { sel: 'button[aria-label="Add scope"]' }, side: 't',
    tryIt: { wait: 'Click <b>+ Scope</b>.', done: 'A second plot appeared below the first.', check: () => scopesShown.value >= 2, doIt: () => { addScope(); } } },
  { id: 's-bode', title: 'Other views of the same signals', enter: () => { ensureProbes(); scopeView(); },
    body: 'The <b>Bode</b> tab shows the last AC sweep (gain and phase against frequency). The <b>FFT</b> tab shows the spectrum of one trace as it runs.',
    targets: [{ sel: 'section.scope', pad: 0, live: true }], anchor: { sel: '.stabs' }, side: 't', allow: { keys: true },
    tryIt: { wait: 'Press {key:view.fft} for the FFT, and {key:view.scope} to come back to the scope.', done: 'That is the spectrum of the first trace.', check: () => scopeTab.value === 'fft', doIt: () => { scopeTab.value = 'fft'; } } },
];

/* ================================================================== 7 Simulate and analysis */
const ch7: Step[] = [
  { id: 'a-sim', title: 'Run an accurate transient', enter: () => { freshLoop(); ensureProbes(); viewMode.value = 'schematic'; },
    body: '<b>Simulate</b> runs the circuit from zero for the time in <b>Simulate for</b>, with the step you set, and shows the result in the Analysis view. Use it when you want measured numbers, not a live look.',
    targets: [{ sel: '.simgrp', pad: 3, live: true }], anchor: { sel: '.simbtn' }, side: 'b', allow: { keys: true },
    tryIt: { wait: 'Press {key:sim.simulate}.', done: 'The window split: the schematic on top and the Analysis view below, with the traces of your probes from 0 to the stop time.', check: () => analysisResult.value?.kind === 'tran', doIt: () => { analysisKind.value = 'tran'; void runCurrentAnalysis().then(() => { viewMode.value = 'split'; }); } } },
  { id: 'a-view', title: 'The Analysis view', enter: () => { ensureProbes(); if (viewMode.peek() === 'schematic') viewMode.value = 'split'; },
    body: 'Results show the same way for every analysis. <b>Split</b> keeps the schematic above, <b>Analysis</b> gives the result the whole window and <b>Schematic</b> hides it. {key:view.schematic}, {key:view.analysis} and {key:view.split} switch.',
    targets: [{ sel: '.split-an, .center-an', pad: 0 }, { sel: '.viewsw', pad: 2 }], primary: 0, anchor: { sel: '.split-an, .center-an' }, side: 't' },
  { id: 'a-ac', title: 'Sweep the frequency', enter: () => { ensureProbes(); },
    body: '{key:analysis.ac} sweeps the circuit across frequency and draws a Bode plot: gain on top, phase below. The first time, the setup window opens and its <b>Run</b> button saves the setup, so from then on {key:analysis.ac} runs at once.',
    targets: [{ sel: '.tool', pad: 0, live: true }, { sel: '.setup .btn2.pri', pad: 6, live: true }], anchor: { sel: '.simbtn' }, side: 'b', allow: { keys: true, dialog: 'simsetup' },
    leave: closeDialog('simsetup'),
    tryIt: { wait: 'Press {key:analysis.ac}. If the setup window opens, press its <b>Run</b> button.', done: 'That is the frequency response: flat, then falling as the capacitor takes over. {key:sim.setup} reopens the setup.', check: () => analysisResult.value?.kind === 'ac', doIt: () => { analysisKind.value = 'ac'; void runCurrentAnalysis().then(() => { viewMode.value = 'split'; }); } } },
  { id: 'a-keys', title: 'The other analyses',
    body: 'Each has a key.',
    points: ['{key:analysis.op} operating point: every DC voltage and current, at once.', '{key:analysis.dc} DC sweep: sweep a source and plot the response.', '{key:analysis.step} parameter step: run again for a list of values of one part.', '{key:analysis.fft} FFT: the spectrum of a transient run.', '{key:sim.setup} opens the setup of the current analysis, and {key:analysis.rerun} runs the last one again.'],
    targets: [{ sel: '.tool', pad: 0 }], anchor: { sel: '.simbtn' }, side: 'b' },
  { id: 'a-back', title: 'Back to the schematic',
    body: 'Switch the view when you are done reading the result.',
    targets: [{ sel: '.viewsw', pad: 3, live: true }], anchor: { sel: '.viewsw' }, side: 'b', allow: { keys: true },
    tryIt: { wait: 'Press {key:view.schematic}, or click <b>Schematic</b>.', done: 'Back on the schematic. The results stay in the Analysis view until you run again.', check: () => viewMode.value === 'schematic', doIt: () => { viewMode.value = 'schematic'; } } },
];

/* ================================================================== 8 Sheets, subcircuits and modules */
const sheets = () => C.root.value.sheets?.length ?? 0;
/** the module the tour makes for the user who skips the dialog: the pins the dialog proposes, plus the node between R1 and C1 as an output */
const makeModule = () => {
  const r = partOf('res'); if (!r) return;
  const ids = [r.id, 'C1'];
  C.selection.value = ids;
  const prop = proposeModule(C.doc.peek(), ids, C.enclosingPins());
  const out = prop.candidates.find(c => c.where.includes(`${r.id} pin 2`));
  C.createSubcircuitFromSelection('RC', 'user', planSpec([...prop.rows, ...(out ? [{ ...out, name: 'OUT', dir: 'out' as const, side: 'r' as const }] : [])]));
};
/** the module has an output pin (the Monitor reads the gain from an input to an output) */
const hasOutPin = () => (C.root.value.sheets ?? []).some(s => (s.pins ?? []).some(p => p.dir === 'out'));
const ensureModule = () => { if (!sheets()) { freshLoop(); makeModule(); } };
const ch8: Step[] = [
  { id: 'u-select', title: 'Select what belongs together', enter: () => { freshLoop(); viewMode.value = 'schematic'; C.selection.value = []; },
    body: 'A module is part of a circuit packed into one box with a pin for every net that leaves it. It keeps a big schematic readable, and the box simulates exactly as the circuit inside would.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    tryIt: { wait: 'Drag a box around <b>R1</b> and <b>C1</b> on an empty part of the sheet.', done: 'Both are selected.', check: () => { const s = C.selection.value; const r = partOf('res'); return !!r && s.includes(r.id) && s.includes('C1'); }, doIt: () => { const r = partOf('res'); if (r) C.selection.value = [r.id, 'C1']; } } },
  { id: 'u-create', title: 'Make a module',
    body: 'The window lists a pin for every net that crosses the edge of your selection, with a name, a direction and a side. The node between R1 and C1 is inside the box, so it is not listed: add it with <b>Add a pin for a net inside</b> and set its direction to <b>Output</b>, so the Monitor can read it later. Then name the module and press Create.',
    allow: { dialog: 'module', keys: true }, targets: [{ sel: '.moddlg input[aria-label="Module name"]', pad: 6, live: true }, { sel: '.moddlg .btn2.pri', pad: 6, live: true }], anchor: { sel: '.moddlg .btn2.pri' }, side: 'l',
    enter: () => { const r = partOf('res'); if (r && !C.selection.peek().includes(r.id)) C.selection.value = [r.id, 'C1']; }, leave: closeDialog('module'),
    tryIt: { wait: 'Press {key:edit.subcircuit}, add the pin for the node between R1 and C1 and set it to <b>Output</b>, then press <b>Create module</b>.', done: 'R1 and C1 are now one box with an input and an output. The change is one undo step.', check: () => sheets() > 0 && hasOutPin(), doIt: () => { makeModule(); } } },
  { id: 'u-open', title: 'Open the box',
    body: 'Double-click a module to see inside it: the same circuit, with a port for every pin of the box. The tab strip gets a tab for it.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    enter: () => { ensureModule(); C.selection.value = []; },
    tryIt: { wait: 'Double-click the module box.', done: 'You are inside the module. <kbd>Backspace</kbd> with nothing selected goes back up.', check: () => C.sheetPath.value.length > 0, doIt: () => { const sh = C.root.peek().sheets?.[0]; if (sh) void C.openSheet(sh.id); } } },
  { id: 'u-pins', title: 'The pin window',
    body: 'The <b>Modules</b> tab lists the pins of the module you have open or selected: name, direction, side, the net each is tied to inside, and its live voltage and current. Changes show on the box at once.',
    targets: [{ sel: 'section.scope', pad: 0, live: true }], anchor: { sel: '.stabs' }, side: 't', allow: { keys: true },
    enter: () => { ensureModule(); openPane('dock'); },
    tryIt: { wait: 'Press {key:view.modules}.', done: 'The pins of the module. Double-clicking a pin on the box opens the same window.', check: () => dockExtra.value === 'modules', doIt: () => { dockExtra.value = 'modules'; } } },
  { id: 'u-monitor', title: 'Monitor the inputs and outputs',
    body: 'The <b>Monitor</b> tab inside the Modules window lists every module on the sheet with its input and output voltages, live, and the gain from a chosen input to a chosen output in V/V and dB.',
    targets: [{ sel: 'section.scope [role="tab"]', text: 'Monitor', pad: 4 }, { sel: 'section.scope', pad: 0 }], anchor: { sel: 'section.scope [role="tab"]', text: 'Monitor' }, side: 't',
    enter: async () => { ensureModule(); if (C.sheetPath.peek().length) C.closeSheet(); /* the Monitor lists the modules of the sheet you are on: step out of the open one */ openPane('dock'); dockExtra.value = 'modules'; await new Promise(r => setTimeout(r, 350)); [...document.querySelectorAll<HTMLElement>('section.scope [role="tab"]')].find(b => /^(Monitor|监视器)$/.test(b.textContent?.trim() ?? ''))?.click(); },
    leave: () => { [...document.querySelectorAll<HTMLElement>('section.scope [role="tab"]')].find(b => /^(Pins|引脚)$/.test(b.textContent?.trim() ?? ''))?.click(); } },
  { id: 'u-up', title: 'Go back up',
    body: 'The module is part of the circuit, so editing inside it edits the circuit. When you are done, go back to the top level.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r', allow: { keys: true },
    enter: () => { ensureModule(); if (!C.sheetPath.peek().length) { const sh = C.root.peek().sheets?.[0]; if (sh) void C.openSheet(sh.id); } },
    tryIt: { wait: 'Press <kbd>Backspace</kbd> with nothing selected, or click the circuit\'s tab.', done: 'Back at the top level.', check: () => C.sheetPath.value.length === 0, doIt: () => { C.closeSheet(); } } },
];

/* ================================================================== 9 Digital, control and MCU */
const ch9: Step[] = [
  { id: 'g-gates', title: 'Logic gates', enter: () => { freshLoop(); C.tool.value = { kind: 'select' }; },
    body: 'Gates, flip-flops, counters and whole 74xx and 4000 packages are parts like any other: pick one up, place it and wire it. {key:place.tax.packages} picks up a classic package.',
    targets: [canvas], anchor: { sel: 'main.canvas' }, side: 'r',
    tryIt: { wait: 'Press {key:place.tax.gates} to pick up a gate, then click an empty place.', done: 'A gate is on the sheet. <kbd>Esc</kbd> puts the tool away.', check: () => { const ok = hasPart('gate'); if (ok && C.tool.peek().kind === 'place') C.tool.value = { kind: 'select' }; return ok; }, doIt: () => { C.applyOps({ op: 'add', part: { type: 'gate', variant: 'nand2', at: [26, 17] } }, 'user', { summary: 'Placed a gate (tour)' }); }, cues: () => [spot([24, 15, 5, 4], 'Click here')] } },
  { id: 'g-logic', title: 'The logic analyzer', enter: () => { ensureLoop(); scopeView(); },
    body: 'The <b>Logic</b> tab is a digital waveform viewer. It shares its time axis with the first scope and has a trigger and edge measurements.',
    targets: [{ sel: 'section.scope', pad: 0, live: true }], anchor: { sel: '.stabs' }, side: 't', allow: { keys: true },
    tryIt: { wait: 'Press {key:view.logic}.', done: 'The Logic tab. {key:view.scope} returns to the scope.', check: () => dockExtra.value === 'logic', doIt: () => { dockExtra.value = 'logic'; } } },
  { id: 'g-console', title: 'The Console',
    body: 'Control blocks and microcontroller parts run code you write in the part\'s <b>Code</b> tab. What the code prints with <b>log</b> and its errors, with line and column, appear in the <b>Console</b> tab.',
    targets: [{ sel: 'section.scope', pad: 0, live: true }], anchor: { sel: '.stabs' }, side: 't', allow: { keys: true },
    enter: () => { openPane('dock'); },
    tryIt: { wait: 'Press {key:view.console}.', done: 'The Console tab. It stays empty until a code part prints something.', check: () => dockExtra.value === 'console', doIt: () => { dockExtra.value = 'console'; } } },
  { id: 'g-place', title: 'Controllers and MCUs', enter: () => { openPane('lib'); const b = [...document.querySelectorAll<HTMLElement>('aside.lib button.cat')].find(x => /Microcontrollers and programmable/.test(x.textContent ?? '')); if (b) { if (b.getAttribute('aria-expanded') !== 'true') b.click(); b.scrollIntoView({ block: 'start' }); } },
    body: 'The library category <b>Microcontrollers and programmable</b> holds the <b>Controller (code)</b> block and chips such as the ATmega328P. You wire them like any part and write their program on the <b>Code</b> tab in the inspector.',
    targets: [{ sel: 'aside.lib button.cat', text: 'Microcontrollers and programmable', pad: 2 }], anchor: { sel: 'aside.lib button.cat', text: 'Microcontrollers and programmable' }, side: 'r' },
];

/* ================================================================== 10 Reports, export and import */
const ch10: Step[] = [
  { id: 'e-file', title: 'Save, report and export',
    body: 'The <b>File</b> menu saves the circuit, writes a one-file HTML <b>report</b> ({key:file.report}), exports the schematic as an image ({key:file.exportPng}) and the circuit as a SPICE netlist ({key:file.exportNetlist}).',
    ...menuStep('File', freshLoop) },
  { id: 'e-image', title: 'Export an image', enter: () => { ensureLoop(); },
    body: 'The schematic goes out as SVG for documents or PNG for slides, in dark or light print colours.',
    allow: { dialog: 'export', keys: true }, targets: [{ sel: '.expimg .dlg-h', pad: 2 }], anchor: { sel: '.expimg .dlg-h' }, side: 'b', leave: closeDialog('export'),
    tryIt: { wait: 'Press {key:file.exportPng}.', done: 'The export window. Nothing is written until you press its button. The tour closes it when you go on.', check: () => dialog.value === 'export', doIt: () => { dialog.value = 'export'; } } },
  { id: 'e-import', title: 'Bring in a design',
    body: '{key:file.import} imports a KiCad schematic or project, or an EasyEDA Pro file. Dropping the file on the window does the same. It opens in a new tab with an <b>Import report</b> that says what was matched to a model and what was not.',
    ...menuStep('File') },
];

/* ================================================================== 11 Examples, AI agents and help */
const ch11: Step[] = [
  { id: 'x-examples', title: 'Examples', enter: () => { freshLoop(); },
    body: '{examples} ready-made circuits, from an RC filter to power supplies, amplifiers and controllers. Each opens in its own tab, marked <b>example</b>, ready to run and change. <b>Save as</b> keeps a copy.',
    allow: { dialog: 'examples', keys: true }, targets: [{ sel: '.ex input[aria-label="Search examples"]', pad: 6 }], anchor: { sel: '.ex input[aria-label="Search examples"]' }, side: 'b', leave: closeDialog('examples'),
    tryIt: { wait: 'Press {key:examples.open}.', done: 'Pick a category, search, and open one. The tour closes this window when you go on.', check: () => dialog.value === 'examples', doIt: () => { dialog.value = 'examples'; } } },
  { id: 'x-agent', title: 'Working with an AI agent',
    body: 'An AI agent, such as Claude Code, can work in the same circuit you see. You watch its edits happen on the sheet, and every one is logged under <b>Activity</b> ({key:view.activity}) with its name. <b>Follow AI</b> ({key:view.followAI}) makes your view follow what it touches, and <kbd>Esc</kbd> takes over.',
    targets: [{ sel: 'section.scope', pad: 0 }], anchor: { sel: '.stabs' }, side: 't', enter: () => { openPane('dock'); } },
  { id: 'x-keys', title: 'Every shortcut in one list',
    body: 'The shortcuts window lists every key, grouped by menu, with a filter box.',
    allow: { dialog: 'shortcuts', keys: true }, targets: [{ sel: '.keys .dlg-h', pad: 2 }], anchor: { sel: '.keys .dlg-h' }, side: 'b', leave: closeDialog('shortcuts'),
    tryIt: { wait: 'Press {key:help.shortcuts}.', done: 'Type in its box to find a key. <kbd>Esc</kbd> closes it.', check: () => dialog.value === 'shortcuts', doIt: () => { dialog.value = 'shortcuts'; } } },
  { id: 'x-help', title: 'Help',
    body: 'The <b>Help</b> menu starts the <b>Quick intro</b> and the <b>Full tour</b> again and opens the keyboard shortcuts, the <b>User guide</b> and About. Hover over anything and press {key:help.guide}: the User guide opens at the section that explains it.',
    ...menuStep('Help'), next: 'Finish chapter' },
];

export const CHAPTERS: Chapter[] = [
  { id: 'window', title: 'The window', short: 'The window', sub: 'Menus, toolbar, library, sheet, inspector, dock, the command palette', min: '2 min', steps: ch1 },
  { id: 'drawing', title: 'Drawing and editing', short: 'Drawing', sub: 'Place, move, rotate, name nets, undo, copy', min: '2 min', steps: ch2 },
  { id: 'parts', title: 'Parts and the library', short: 'Parts', sub: 'Search, vendor filters, My parts, the Part Wizard', min: '1 min', steps: ch3 },
  { id: 'models', title: 'Models', short: 'Models', sub: 'Vendor models, the ≠ datasheet note, Assign model, Edit a copy, Quick model', min: '2 min', steps: ch4 },
  { id: 'live', title: 'Live simulation and the inspector', short: 'Live simulation', sub: 'Run, step, timebase, change a part while it runs, current dots', min: '2 min', steps: ch5 },
  { id: 'scopes', title: 'Probes, scopes and the dock', short: 'Scopes', sub: 'Probes, traces, a second scope, Bode and FFT', min: '2 min', steps: ch6 },
  { id: 'analysis', title: 'Simulate and analysis', short: 'Analysis', sub: 'Simulate (transient), AC sweep, the other analyses, the Analysis view', min: '2 min', steps: ch7 },
  { id: 'modules', title: 'Sheets, subcircuits and modules', short: 'Modules', sub: 'Create a module, open it, the pin window, the Monitor', min: '2 min', steps: ch8 },
  { id: 'digital', title: 'Digital, control and MCU', short: 'Digital', sub: 'Gates, the logic analyzer, the Console, controllers', min: '1 min', steps: ch9 },
  { id: 'export', title: 'Reports, export and import', short: 'Export', sub: 'Report, image, netlist, KiCad and EasyEDA Pro', min: '1 min', steps: ch10 },
  { id: 'help', title: 'Examples, AI agents and help', short: 'Help', sub: 'Examples, working with an AI agent, shortcuts, Help', min: '1 min', steps: ch11 },
];
