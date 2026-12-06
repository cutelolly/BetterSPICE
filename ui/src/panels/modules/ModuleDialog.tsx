// Ctrl+G: the dialog that replaces the bare name prompt. The module's name, and the nets crossing the selection as
// proposed pins, each with a name (the net label when it has one), a direction (guessed from what drives the net inside,
// with the reason, and editable) and a side. Nets wholly inside the selection can be added as pins. A crossing net can
// not be left out: it would be cut and the circuit would change. Enter creates, Esc cancels and changes nothing.
import { useMemo, useState } from 'preact/hooks';
import * as C from '@/state/circuit';
import { closeDialog, showToast } from '@/state/ui';
import { pinNameProblem, isGroundName, groundPinProblem, MAX_PIN_NAME, type PinSide } from '@/editor/docops';
import { DIR_NOTE, type PlanRow } from '@/editor/modules';
import type { PinDir } from '@/engine/types';
import { buildTopology } from '@/engine/topology';
import { pkey } from '@/engine/types';
import { moduleDraft, planSpec } from './state';
import { tr, trf } from '@/i18n/tr';

interface Row extends PlanRow { key: number; edited: boolean }

/**
 * 将创建模块时生成的方向判断依据本地化。
 *
 * 背景/约束：PlanRow.why 的英文前缀还被 guessOf() 用于恢复初始方向，不能直接改写数据源。
 * 本函数只在渲染时识别 proposeModule/guessDir 生成的固定句式，保留 R1、C3 等器件编号列表；
 * 未匹配的第三方或未来新增原因回退英文，避免丢失信息。
 *
 * @param why 原始英文判断依据。
 * @returns 中文界面下的说明；英文界面或未知句式返回原文。
 * @example
 * localizeWhy('driven inside by V1'); // '由选区内部驱动：V1'
 */
function localizeWhy(why: string): string {
  const patterns: [RegExp, (detail: string) => string][] = [
    [/^driven inside by (.+)$/, d => trf('driven inside by {parts}', { parts: d })],
    [/^driven from outside by (.+)$/, d => trf('driven from outside by {parts}', { parts: d })],
    [/^only read inside, by (.+)$/, d => trf('only read inside, by {parts}', { parts: d })],
    [/^only passive parts inside \((.+)\): nothing says which way it goes$/, d => trf('only passive parts inside ({parts}): nothing says which way it goes', { parts: d })],
    [/^nothing inside says which way it goes$/, () => tr('nothing inside says which way it goes')],
    [/^nothing inside or outside drives it, so it is guessed from where its wiring runs \(from the left: input\)$/, () => tr('nothing inside or outside drives it, so it is guessed from where its wiring runs (from the left: input)')],
    [/^nothing inside or outside drives it, so it is guessed from where its wiring runs \(to the right: output\)$/, () => tr('nothing inside or outside drives it, so it is guessed from where its wiring runs (to the right: output)')],
    [/^ground$/, () => tr('ground')],
  ];
  for (const [re, make] of patterns) {
    const match = re.exec(why);
    if (match) return make(match[1] ?? '');
  }
  return why;
}

export function ModuleDialog() {
  const draft = moduleDraft.value;
  const [name, setName] = useState('Module');
  const [rows, setRows] = useState<Row[]>(() => (draft?.proposal?.rows ?? []).map((r, i) => ({ ...r, key: i, edited: false })));
  const [extraKey, setExtraKey] = useState(1000);
  const [err, setErr] = useState('');
  const doc = C.doc.value;
  const cand = (draft?.proposal?.candidates ?? []).filter(c => !rows.some(r => r.net === c.net));

  /** Names that would join another net inside the selection: a net label, power flag or global label of that name. */
  const insideNets = useMemo(() => new Set([...(draft?.proposal?.rows ?? []), ...(draft?.proposal?.candidates ?? [])].map(r => r.net)), [draft]);
  const clash = useMemo(() => {
    const t = buildTopology(doc), byName = new Map<string, Set<number>>();
    const note = (n: string, at: [number, number]) => { const net = t.netOf.get(pkey(at[0], at[1])); if (net === undefined) return; let s = byName.get(n.trim()); if (!s) byName.set(n.trim(), s = new Set()); s.add(net); };
    for (const l of doc.labels) note(l.name, l.at);
    for (const g of doc.globals || []) note(g.name, g.at);
    for (const p of doc.power || []) note(p.net, p.at);
    return byName;
  }, [doc]);
  const hasGround = useMemo(() => buildTopology(doc).hasGround, [doc]);
  const problem = (r: Row): string => {
    const n = r.name.trim(), bad = pinNameProblem(n);
    if (bad) return bad;
    if (isGroundName(n) && !(r.net === 0 && hasGround)) return groundPinProblem(n);
    if (rows.some(o => o !== r && o.name.trim() === n)) return trf('Another pin is already called "{name}": the two nets would join.', { name: n });
    const nets = clash.get(n);
    if (nets && [...nets].some(x => x !== r.net && insideNets.has(x)) && !/^(gnd|0)$/i.test(n)) return trf('A net label or flag called "{name}" names another net inside the selection: pick another name.', { name: n });
    return '';
  };
  const problems = rows.map(problem);
  const nameBad = !name.trim() ? tr('Give the module a name.') : name.trim().length > 60 ? tr('At most 60 characters.') : '';
  const ok = !!draft?.proposal && !nameBad && problems.every(p => !p);

  const patch = (key: number, p: Partial<Row>) => setRows(cur => cur.map(r => (r.key === key ? { ...r, ...p, edited: true } : r)));
  const create = () => {
    if (!draft?.proposal || !ok) return;
    C.clearDocDiags('E_OP');
    const id = C.createSubcircuitFromSelection(name.trim(), 'user', planSpec(rows));
    if (id) {
      const sh = C.doc.peek().sheets?.find(s => s.id === id);
      closeDialog();
      showToast(trf((sh?.pins.length ?? 0) === 1 ? 'Created module {id} ({name}) with {count} pin. Right-click it for Module pins, or double-click a pin.' : 'Created module {id} ({name}) with {count} pins. Right-click it for Module pins, or double-click a pin.', { id, name: name.trim(), count: sh?.pins.length ?? 0 }), 5000);
    } else {
      const l = C.docDiags.peek().filter(d => d.code === 'E_OP');
      setErr(l.length ? l[l.length - 1].message.replace(/^Edit rejected \(\w+\): /, '') : tr('The module could not be made.'));
      C.clearDocDiags('E_OP'); // (said here and in the toast; not a lasting badge on a circuit that is fine)
    }
  };
  const sideName: Record<PinSide, string> = { l: 'Left', r: 'Right', t: 'Top', b: 'Bottom' };

  return (
    <div class="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div class="dlg moddlg" role="dialog" aria-label={tr('Create module')} onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'SELECT' && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); create(); } }}>
        <div class="dlg-h"><h2>{tr('Create module')}</h2><span class="x">{tr('Enter to create · Esc to cancel')}</span></div>
        {!draft?.proposal ? (
          <div class="mod-b"><p class="badtxt" role="alert">{draft?.error || tr('Nothing to make a module of.')}</p></div>
        ) : (
          <div class="mod-b">
            <label class="mod-name"><span>{tr('Name')}</span>
              <input class="input" value={name} maxLength={60} aria-label={tr('Module name')} aria-invalid={!!nameBad} onInput={e => setName((e.currentTarget as HTMLInputElement).value)} onFocus={e => (e.currentTarget as HTMLInputElement).select()} />
              {nameBad && <span class="badtxt" role="alert">{nameBad}</span>}
            </label>
            <p class="mod-lead">{rows.length ? trf(rows.length === 1 ? '{count} net crosses the selection. Each becomes a pin, or the circuit would change.' : '{count} nets cross the selection. Each becomes a pin, or the circuit would change.', { count: rows.length }) : tr('No net crosses the selection: the module has no pins yet. Add one below, or in the pin window later.')}</p>
            <div class="mod-head" aria-hidden="true"><span>{tr('Pin name')}</span><span>{tr('Direction')}</span><span>{tr('Side')}</span><span>{tr('Ties to inside, and why this direction')}</span><span /></div>
            <div class="mod-rows" role="list">
              {rows.map((r, i) => (
                <div class="mod-row" role="listitem" key={r.key}>
                  <div class="mod-cell">
                    <input class="input" value={r.name} maxLength={MAX_PIN_NAME + 1} aria-label={trf('Pin {number} name', { number: i + 1 })} aria-invalid={!!problems[i]} onInput={e => patch(r.key, { name: (e.currentTarget as HTMLInputElement).value })} />
                    {problems[i] && <span class="badtxt" role="alert">{problems[i]}</span>}
                  </div>
                  <select class="input" aria-label={trf('Pin {number} direction', { number: i + 1 })} value={r.dir} onChange={e => patch(r.key, { dir: (e.currentTarget as HTMLSelectElement).value as PinDir })}>
                    <option value="in">{tr('Input')}</option><option value="out">{tr('Output')}</option><option value="io">{tr('Both')}</option>
                  </select>
                  <select class="input" aria-label={trf('Pin {number} side', { number: i + 1 })} value={r.side} onChange={e => patch(r.key, { side: (e.currentTarget as HTMLSelectElement).value as PinSide })}>
                    {(['l', 'r', 't', 'b'] as PinSide[]).map(s => <option value={s}>{sideName[s]}</option>)}
                  </select>
                  <div class="mod-why"><b>{r.where || tr('a net of the selection')}</b><span>{r.edited && r.dir !== guessOf(r) ? tr('direction set by you') : `${tr('guess')}: ${localizeWhy(r.why)}`}{r.crossing ? '' : tr(' · inside only')}</span></div>
                  {r.crossing
                    ? <span class="mod-lock" title={tr('This net touches something outside the selection, so it has to be a pin')} aria-label={tr('Required: the net crosses the selection')}>{tr('required')}</span>
                    : <button class="btn2 sm" aria-label={trf('Remove pin {name}', { name: r.name })} onClick={() => setRows(cur => cur.filter(o => o.key !== r.key))}>{tr('Remove')}</button>}
                </div>
              ))}
            </div>
            {cand.length > 0 && (
              <label class="mod-add"><span>{tr('Add a pin for a net inside')}</span>
                <select class="input" aria-label={tr('Add a pin for a net inside the selection')} value="" onChange={e => {
                  const c = cand.find(x => String(x.net) === (e.currentTarget as HTMLSelectElement).value);
                  if (c) { const k = extraKey; setRows(cur => [...cur, { ...c, key: k, edited: false }]); setExtraKey(k + 1); }
                }}>
                  <option value="">{tr('Choose a net…')}</option>
                  {cand.map(c => <option value={String(c.net)}>{c.label || c.where || `net ${c.net}`}{c.label && c.where ? ` (${c.where})` : ''}</option>)}
                </select>
              </label>
            )}
            {draft.proposal.groundNote && <p class="muted mod-note">{draft.proposal.groundNote}</p>}
            <p class="muted mod-note">{DIR_NOTE}</p>
            {err && <p class="badtxt" role="alert">{err}</p>}
          </div>
        )}
        <div class="dlg-f"><span class="grow" /><button class="btn2" onClick={closeDialog}>{tr('Cancel')}</button>{draft?.proposal && <button class="btn2 pri" data-primary disabled={!ok} onClick={create}>{tr('Create module')}</button>}</div>
      </div>
    </div>
  );
}

/** The guessed direction of a proposed row, kept on the row as the text "why" starts with it; the row's own `dir` after an edit differs. */
function guessOf(r: Row): PinDir {
  // proposeModule sets side from the guess: left = input, right = output; the stored guess is recoverable from `why`
  return /^driven inside/.test(r.why) ? 'out' : /^(only read|driven from outside)/.test(r.why) ? 'in' : /^nothing inside or outside.*input\)/.test(r.why) ? 'in' : /^nothing inside or outside.*output\)/.test(r.why) ? 'out' : 'io';
}
