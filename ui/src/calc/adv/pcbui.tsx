// Small pieces the four PCB Advanced views share: a drawing, the "Calculator vs simulation" table, state helpers.
import type { ComponentChildren } from 'preact';
import { Icon, Table, Note, type St, type CheckRow } from './kit';
import { tr, trf } from '@/i18n/tr';
import { themed } from '../Visuals';
import './pcb.css';
import { tame, noNaN } from '../Visuals';
import type { ChkRow } from './pcbphys';

/** a drawing from the SVG markup of the mockups (hex colours mapped to the theme) */
export function Pic({ svg, h }: { svg: string; h?: number }) {
  return <div class="adv-pcb-pic" style={h ? { height: `${h}px` } : undefined} dangerouslySetInnerHTML={{ __html: tame(noNaN(themed(svg))) }} />;
}
export const toCheck = (c: ChkRow): CheckRow => ({ label: c.label, value: c.value, limit: c.limit, st: c.st as St, margin: c.margin });
export const sumSt = (rows: { st: string }[]): 'ok' | 'warn' | 'bad' => (rows.some(x => x.st === 'bad') ? 'bad' : rows.some(x => x.st === 'warn') ? 'warn' : 'ok');
export const stOf = (rows: { st: string }[]) => (rows.length ? sumSt(rows) : '');

export interface VRow { check: string; calc: string; sim: string; st: St; how: string }
/** Calculator against simulation: full screen drops the Method column into a note under the table */
export function VerifyTable({ rows, full, how = 'Method', extra }: { rows: VRow[]; full: boolean; how?: string; extra?: ComponentChildren }) {
  const head: ComponentChildren[] = [tr('Check'), tr('Calculator'), tr('Simulation'), ''];
  if (!full) head.push(tr(how));
  const body = rows.map(r => {
    const base: ComponentChildren[] = [tr(r.check), tr(r.calc), tr(r.sim), <Icon st={r.st} />];
    if (!full) base.push(<span class="adv-pcb-how">{tr(r.how)}</span>);
    return base;
  });
  const notes = rows.filter(r => r.st !== 'ok');
  return (
    <>
      <Table head={head} rows={body} left={full ? [0] : [0, 4]} />
      {full && notes.length > 0 && <Note>{notes.map(r => trf('{check}: {how}.', { check: tr(r.check), how: tr(r.how) }).replace(/\.\.$/, '.')).join(' ')}</Note>}
      {extra}
    </>
  );
}
