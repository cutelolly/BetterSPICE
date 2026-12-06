// The module's pin window: Inputs and Outputs in separate groups, each pin with its name, what it ties to inside (a net
// picked by name, or a click on a wire inside), what it connects to in the parent, and its live voltage and current.
// Add, remove, rename, change direction, side and order; changes show on the box at once. A second tab, Monitor, shows
// the inputs and outputs of every module on the sheet side by side with the gain between a chosen input and output.
// It lives in the dock (tab "Modules") and can pop out into its own window (panels/scope/popout.ts).
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import * as C from '@/state/circuit';
import { frameRead, readoutFrame, readoutOverride, scrubTime, running, modulePinLive, floored } from '@/state/sim';
import { eng } from '@/shell/format';
import { Icon } from '@/shell/icons';
import { showToast } from '@/state/ui';
import { pkey, sheetPinAt, type BscSheet, type PinDir, type Pt } from '@/engine/types';
import { pinRows, groupRows, innerNets, DIR_NOTE, type PinRow } from '@/editor/modules';
import { MAX_PIN_NAME, pinNameProblem, type PinSide } from '@/editor/docops';
import { popOut, dockBack, modulesOut } from '@/panels/scope/popout';
import { moduleTarget, modulesHere, modulePin, showModulePins, addPin, removePin, renamePin, setPinDir, setPinSide, movePin, tiePin, pickInside, watchModule, unwatchModule, watchedPins, probeOfPin, type ModuleTarget } from './state';
import { tr, trf } from '@/i18n/tr';

const tab = signal<'pins' | 'monitor'>('pins');
const note = signal<{ text: string; bad: boolean } | null>(null);
const say = (err: string, ok = '') => { note.value = err ? { text: err, bad: true } : ok ? { text: ok, bad: false } : null; };
/** the input and output chosen for the gain of each module (by module id of the sheet on screen) */
const gainPick = signal<Record<string, { i: string; o: string }>>({});

const SIDE: Record<PinSide, string> = { l: 'Left', r: 'Right', t: 'Top', b: 'Bottom' };
const same = (a: { id: string }[], b: { id: string }[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id);

/** Voltage of a pin: from the frame on screen when the module's box is on the sheet being viewed (the live frame, the
 *  scope's playhead while paused, or a Simulate run's playhead), else from the engine's latest frame. */
function pinVoltage(t: { parentPath: { id: string }[]; sheet: BscSheet }, at: Pt): number {
  const rf = readoutFrame.value;
  if (rf && same(t.parentPath, C.sheetPath.value)) {
    const n = rf.netOfPoint.get(pkey(at[0], at[1]));
    return n === undefined ? NaN : rf.nodeV[n];
  }
  return modulePinLive(t.parentPath, t.sheet.id, at)?.v ?? NaN;
}
/** Current into a pin: from the frame on screen when the box is on the sheet being viewed (so a paused playhead shows the
 *  current of its moment); else the engine's latest frame. Unknown ("—") for a Simulate run, which does not keep pin currents. */
function pinCurrent(t: { parentPath: { id: string }[]; sheet: BscSheet }, at: Pt): number {
  if (readoutOverride.value) return NaN;
  const rf = readoutFrame.value;
  if (rf && same(t.parentPath, C.sheetPath.value)) return rf.pinCur?.get(pkey(at[0], at[1])) ?? NaN;
  if (scrubTime.value !== null && !running.value) return NaN;
  return modulePinLive(t.parentPath, t.sheet.id, at)?.i ?? NaN;
}
const show = (x: number, unit: 'V' | 'A') => (Number.isFinite(x) ? eng(floored(x, unit), unit) : 'n/a');

export function ModulePins({ popout }: { popout?: number } = {}) {
  frameRead.value; // the live values follow the readout rate
  const t = moduleTarget.value;
  const out = modulesOut.value;
  // a note belongs to the module it was about
  const key = t ? t.path.map(r => r.id).join('/') + '|' + C.activeDoc.value : '';
  useEffect(() => { note.value = null; }, [key]);
  if (!popout && out) {
    return (
      <div class="modpins"><div class="mp-empty"><b>{tr('The module pins are in their own window.')}</b>
        <span><button class="linkbtn" onClick={() => out.win.focus()}>{tr('Show it')}</button> {tr('or')} <button class="linkbtn" onClick={() => dockBack(out.id)}>{tr('bring it back here')}</button>.</span></div></div>
    );
  }
  return (
    <div class="modpins" aria-label={tr('Module pins')}>
      <div class="mp-bar">
        <div class="mp-tabs" role="tablist" aria-label={tr('Module window')}>
          <button role="tab" aria-selected={tab.value === 'pins'} class={tab.value === 'pins' ? 'on' : ''} onClick={() => { tab.value = 'pins'; }}>{tr('Pins')}</button>
          <button role="tab" aria-selected={tab.value === 'monitor'} class={tab.value === 'monitor' ? 'on' : ''} onClick={() => { tab.value = 'monitor'; }}>{tr('Monitor')}</button>
        </div>
        <span class="mp-title">{t ? <><b>{t.sheet.id}</b> {t.sheet.name} <i>{t.how === 'selected' ? tr('selected') : t.how === 'open' ? tr('open now') : tr('pinned')}{t.parentPath.length ? trf(' · inside {path}', { path: t.parentPath.map(r => r.id).join(' / ') }) : ''}</i></> : tr('No module selected')}</span>
        <span class="mp-sp" />
        {t && <button class={'tb wide-tb' + (t.how === 'pinned' ? ' on' : '')} aria-pressed={t.how === 'pinned'} title={t.how === 'pinned' ? tr('The window shows this module even when the selection moves. Click to follow the selection again.') : tr('Keep showing this module when the selection moves')}
          onClick={() => { modulePin.value = t.how === 'pinned' ? null : t.path; }}>{t.how === 'pinned' ? tr('Pinned') : tr('Pin to this module')}</button>}
        {popout ? <button class="tb wide-tb" aria-label={tr('Dock back')} title={tr('Put the module pins back in the main window')} onClick={() => dockBack(popout)}><Icon name="dockin" size={14} />{tr('Dock back')}</button>
          : <button class="tb" aria-label={tr('Pop out the module pins')} title={tr('Open the module pins in their own window, to keep beside the schematic')} onClick={() => popOut('modules')}><Icon name="popout" size={14} /></button>}
      </div>
      {note.value && <div class={'mp-note' + (note.value.bad ? ' bad' : '')} role={note.value.bad ? 'alert' : 'status'}>{note.value.text}<button class="linkbtn" onClick={() => { note.value = null; }}>{tr('Dismiss')}</button></div>}
      <div class="mp-body">
        {tab.value === 'monitor' ? <Monitor /> : t ? <Pins t={t} /> : <Empty />}
      </div>
    </div>
  );
}

function Empty() {
  const mods = modulesHere.value;
  return (
    <div class="mp-empty">
      <b>{tr('Select a module on the sheet to see its pins here.')}</b>
      <span>{tr('A module is a box made with Ctrl+G (Create module from selection). Click its frame, or open it with a double-click and this window follows.')}</span>
      {mods.length > 0 && <div class="mp-list">{mods.map(m => <button key={m.id} class="btn2 sm" onClick={() => showModulePins(m.id)}>{m.id} · {m.name} · {trf(m.pins === 1 ? '{count} pin' : '{count} pins', { count: m.pins })}</button>)}</div>}
    </div>
  );
}

function Pins({ t }: { t: ModuleTarget }) {
  const rows = pinRows(t.sheet, t.parent);
  const g = groupRows(rows);
  const child = t.sheet.doc && typeof t.sheet.doc === 'object' ? t.sheet.doc : null;
  const nets = child ? innerNets(child) : [];
  const watched = watchedPins(t.parent, t.sheet.id).length;
  const [rm, setRm] = useState<string | null>(null);
  const run = (err: string, ok = '') => say(err, ok);
  const group = (title: string, list: PinRow[], dir: PinDir) => (
    <section class="mp-group" aria-label={tr(title)}>
      <h3>{tr(title)} <span>{list.length}</span></h3>
      {list.length === 0 ? <p class="mp-none">{dir === 'in' ? tr("No input yet. Add one below, or set a pin's direction to Input.") : dir === 'out' ? tr('No output yet.') : tr('No pin that is both.')}</p> : list.map(r => <PinLine key={r.name} t={t} r={r} nets={nets} rm={rm} setRm={setRm} run={run} />)}
    </section>
  );
  return (
    <>
      <div class="mp-actions">
        <button class="btn2 sm" title={tr('Show the inputs and outputs as traces, grouped and named like the module (S1 IN, S1 OUT)')} onClick={() => say('', watchModule(t))}>{tr('Put inputs and outputs on a scope')}</button>
        {watched > 0 && <button class="btn2 sm" onClick={() => say('', unwatchModule(t))}>{tr('Take them off the scope (')}{watched})</button>}
        {t.how !== 'open' && <button class="btn2 sm" title={tr("Open the module's circuit")} onClick={() => { void C.openSheet(t.sheet.id); }}>{tr('Open inside')}</button>}
      </div>
      {group('Inputs', g.in, 'in')}
      {group('Outputs', g.out, 'out')}
      {g.io.length > 0 && group('Both (no direction set, or bidirectional)', g.io, 'io')}
      <AddPin t={t} run={run} nets={nets} />
      <p class="mp-fine">{DIR_NOTE}</p>
    </>
  );
}

function PinLine({ t, r, nets, rm, setRm, run }: { t: ModuleTarget; r: PinRow; nets: ReturnType<typeof innerNets>; rm: string | null; setRm: (n: string | null) => void; run: (e: string, ok?: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? r.name;
  const bad = draft !== null && draft.trim() !== r.name ? pinNameProblem(draft) : null;
  // (Enter commits and then blurs the field, which commits again: the draft is taken once, here, so a refused name is said once)
  const latest = useRef<string | null>(null);
  latest.current = draft;
  const commit = () => {
    const d = latest.current;
    if (d === null) return;
    latest.current = null;
    const v = d.trim();
    setDraft(null);
    if (v && v !== r.name) run(renamePin(t, r.name, v));
  };
  const v = pinVoltage(t, r.at), i = pinCurrent(t, r.at);
  const tiedText = r.tie === 'open' ? tr('Not tied inside') : r.tie === 'port' ? tr('Tied by a port') : r.tie === 'label' ? tr('Tied by a net label') : tr('Tied by a port and a net label');
  const removing = rm === r.name;
  return (
    <div class={'mp-pin' + (removing ? ' rm' : '')} role="group" aria-label={trf('Pin {name}', { name: r.name })}>
      <div class="mp-r1">
        <input class="input mp-name" value={name} maxLength={MAX_PIN_NAME + 1} aria-label={trf('Name of pin {name}', { name: r.name })} aria-invalid={!!bad}
          onInput={e => setDraft((e.currentTarget as HTMLInputElement).value)} onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); (e.currentTarget as HTMLInputElement).blur(); } else if (e.key === 'Escape' && draft !== null) { e.stopPropagation(); setDraft(null); } }} />
        <select class="input" aria-label={trf('Direction of pin {name}', { name: r.name })} value={r.dir} onChange={e => run(setPinDir(t, r.name, (e.currentTarget as HTMLSelectElement).value as PinDir))}>
          <option value="in">{tr('Input')}</option><option value="out">{tr('Output')}</option><option value="io">{tr('Both')}</option>
        </select>
        <select class="input" aria-label={trf('Side of pin {name}', { name: r.name })} value={r.side} onChange={e => run(setPinSide(t, r.name, (e.currentTarget as HTMLSelectElement).value as PinSide))}>
          {(['l', 'r', 't', 'b'] as PinSide[]).map(s => <option value={s}>{tr(SIDE[s])}</option>)}
        </select>
        <button class="tb" aria-label={trf('Move {name} up', { name: r.name })} title={tr('Move up on its side')} onClick={() => run(movePin(t, r.name, -1))}>↑</button>
        <button class="tb" aria-label={trf('Move {name} down', { name: r.name })} title={tr('Move down on its side')} onClick={() => run(movePin(t, r.name, 1))}>↓</button>
        <span class="mp-live" title={tr('Voltage at the pin, and the current that flows into the module through it')}><b>{show(v, 'V')}</b><i>{show(i, 'A')}</i></span>
        <button class="tb" aria-label={trf('Remove pin {name}', { name: r.name })} title={tr('Remove this pin')} onClick={() => setRm(removing ? null : r.name)}><Icon name="close" size={14} /></button>
      </div>
      {bad && <div class="mp-bad" role="alert">{bad}</div>}
      <div class="mp-r2">
        <span class={'mp-tie' + (r.tie === 'open' ? ' open' : '')} title={tr("A port on a wire inside, or a net label inside with the pin's name, joins the pin to that net")}>{tiedText}{r.inside ? ` → ${r.inside}` : ''}</span>
        <select class="input mp-net" aria-label={trf('Net inside for pin {name}', { name: r.name })} value="" onChange={e => { const n = nets.find(x => String(x.net) === (e.currentTarget as HTMLSelectElement).value); if (n) run(tiePin(t, r.name, n.at), trf('Tied {pin} to {net}', { pin: r.name, net: n.name })); }}>
          <option value="">{tr('Tie to a net inside…')}</option>
          {nets.map(n => <option value={String(n.net)} selected={r.innerNet === n.net}>{n.name}</option>)}
        </select>
        <button class="btn2 sm" title={tr('Open the module and click a wire inside to tie this pin to its net')} onClick={() => { void pickInside(t, r.name, e => run(e)); }}>{tr('Pick on the sheet')}</button>
        <span class="mp-out" title={tr('What the pin joins on the sheet outside the module')}>{tr('Outside:')} {r.outsideOpen ? <i>{tr('nothing yet')}</i> : r.outside}</span>
        {r.shared.length > 0 && <span class="mp-shared">{tr('same net inside as')} {r.shared.join(', ')}</span>}
      </div>
      {removing && (
        <div class="mp-rm" role="alert">
          {tr('Removing')} <b>{r.name}</b> {tr('cuts')} {r.outsideOpen ? tr('nothing outside') : r.outside} {tr('from')} {r.inside ?? tr('nothing inside')}{tr('. The wires outside stay, open at the old pin. Ctrl+Z puts it back.')}
          <button class="btn2 sm" onClick={() => { setRm(null); run(removePin(t, r.name), trf('Removed {name}', { name: r.name })); }}>{tr('Remove pin')}</button>
          <button class="btn2 sm" onClick={() => setRm(null)}>{tr('Keep it')}</button>
        </div>
      )}
    </div>
  );
}

function AddPin({ t, nets, run }: { t: ModuleTarget; nets: ReturnType<typeof innerNets>; run: (e: string, ok?: string) => void }) {
  const [name, setName] = useState('');
  const [dir, setDir] = useState<PinDir>('in');
  const [side, setSide] = useState<PinSide>('l');
  const [net, setNet] = useState('');
  const bad = name.trim() ? pinNameProblem(name) : null;
  const add = () => {
    const nm = name.trim();
    if (!nm || bad) return;
    const n = nets.find(x => String(x.net) === net);
    const err = addPin(t, nm, dir, side, n ? n.at : null);
    if (!err) { setName(''); setNet(''); }
    run(err, err ? '' : `Added pin ${nm}`);
  };
  const choose = (d: PinDir) => { setDir(d); setSide(d === 'out' ? 'r' : d === 'in' ? 'l' : side); };
  return (
    <section class="mp-add" aria-label={tr('Add a pin')}>
      <h3>{tr('Add a pin')}</h3>
      <div class="mp-r1">
        <input class="input mp-name" placeholder={tr('Pin name')} value={name} maxLength={MAX_PIN_NAME + 1} aria-label={tr('New pin name')} aria-invalid={!!bad}
          onInput={e => setName((e.currentTarget as HTMLInputElement).value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <select class="input" aria-label={tr('New pin direction')} value={dir} onChange={e => choose((e.currentTarget as HTMLSelectElement).value as PinDir)}><option value="in">{tr('Input')}</option><option value="out">{tr('Output')}</option><option value="io">{tr('Both')}</option></select>
        <select class="input" aria-label={tr('New pin side')} value={side} onChange={e => setSide((e.currentTarget as HTMLSelectElement).value as PinSide)}>{(['l', 'r', 't', 'b'] as PinSide[]).map(s => <option value={s}>{SIDE[s]}</option>)}</select>
        <select class="input mp-net" aria-label={tr('Net inside the new pin ties to')} value={net} onChange={e => setNet((e.currentTarget as HTMLSelectElement).value)}>
          <option value="">{tr('Tie to a net inside (optional)…')}</option>
          {nets.map(n => <option value={String(n.net)}>{n.name}</option>)}
        </select>
        <button class="btn2 sm pri" disabled={!name.trim() || !!bad} onClick={add}>{tr('Add pin')}</button>
      </div>
      {bad && <div class="mp-bad" role="alert">{bad}</div>}
    </section>
  );
}

/* ------------------------------------------------------------ monitor */
function Monitor() {
  const view = C.doc.value, path = C.sheetPath.value;
  const mods = view.sheets || [];
  if (!mods.length) return <div class="mp-empty"><b>{tr('No module on this sheet.')}</b><span>{tr("Make one with Ctrl+G, or open a sheet that holds modules. Each module's inputs and outputs are listed here, live, with the gain between a chosen pair.")}</span></div>;
  return (
    <div class="mp-mon">
      {mods.map(sh => {
        const t: ModuleTarget = { path: [...path, { id: sh.id, name: sh.name }], parentPath: path, sheet: sh, parent: view, how: 'selected' };
        const pins = (sh.pins || []);
        const ins = pins.filter(p => p.dir === 'in'), outs = pins.filter(p => p.dir === 'out');
        const pick = gainPick.value[sh.id] ?? { i: ins[0]?.name ?? '', o: outs[0]?.name ?? '' };
        const val = (n: string) => { const p = pins.find(x => x.name === n); return p ? pinVoltage(t, sheetPinAt(sh, p)) : NaN; };
        const vi = val(pick.i), vo = val(pick.o), gain = Math.abs(vi) > 1e-12 ? vo / vi : NaN;
        const set = (patch: Partial<{ i: string; o: string }>) => { gainPick.value = { ...gainPick.value, [sh.id]: { ...pick, ...patch } }; };
        const on = watchedPins(view, sh.id).length;
        const missing = pins.filter(p => (p.dir === 'in' || p.dir === 'out') && !probeOfPin(view, sh.id, p.name)).length;
        return (
          <section class="mp-card" key={sh.id} aria-label={`Monitor ${sh.id}`}>
            <h3><button class="linkbtn" title={tr("Show this module's pins")} onClick={() => showModulePins(sh.id)}>{sh.id} · {sh.name}</button>
              <button class="btn2 sm" onClick={() => say('', watchModule(t))}>{!on ? 'Put on a scope' : missing ? 'Add missing pins to the scope' : 'All pins on the scope'}</button></h3>
            {!ins.length && !outs.length ? <p class="mp-none">{tr('No pin is marked input or output. Mark them in the Pins tab. Direction is only a label.')}</p> : (
              <div class="mp-cols">
                <div><h4>{tr('Inputs')}</h4>{ins.length ? ins.map(p => <div class="mp-v" key={p.name}><span>{p.name}</span><b>{show(val(p.name), 'V')}</b></div>) : <p class="mp-none">{tr('none')}</p>}</div>
                <div><h4>{tr('Outputs')}</h4>{outs.length ? outs.map(p => <div class="mp-v" key={p.name}><span>{p.name}</span><b>{show(val(p.name), 'V')}</b></div>) : <p class="mp-none">{tr('none')}</p>}</div>
              </div>
            )}
            {ins.length > 0 && outs.length > 0 && (
              <div class="mp-gain">
                <label>{tr('Gain from')} <select class="input" aria-label={`Input of the gain of ${sh.id}`} value={pick.i} onChange={e => set({ i: (e.currentTarget as HTMLSelectElement).value })}>{ins.map(p => <option>{p.name}</option>)}</select></label>
                <label>{tr('to')} <select class="input" aria-label={`Output of the gain of ${sh.id}`} value={pick.o} onChange={e => set({ o: (e.currentTarget as HTMLSelectElement).value })}>{outs.map(p => <option>{p.name}</option>)}</select></label>
                <b class="mp-ratio" aria-label={`Gain of ${sh.id}`}>{Number.isFinite(gain) ? `${+gain.toPrecision(4)} V/V` : 'n/a'}{Number.isFinite(gain) && gain !== 0 ? ` · ${(20 * Math.log10(Math.abs(gain))).toFixed(2)} dB` : ''}</b>
              </div>
            )}
          </section>
        );
      })}
      <p class="mp-fine">{tr("Voltages follow what the sheet shows: the live run, the scope's playhead while paused, or the playhead of a Simulate run.")} {DIR_NOTE}</p>
    </div>
  );
}
