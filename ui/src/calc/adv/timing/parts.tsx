// Pieces the five timing and resonance Advanced views share and the kit does not have: the budget bars, the
// "Verify in simulation" table, a state-bound number field, check-row conversion.
import type { ComponentChildren } from 'preact';
import { Num, Table, Icon, trc, type CheckRow } from '../kit';
import { getPath } from '../../state';
import { clamp, type Chk } from './common';
import { tr } from '@/i18n/tr';
import './timing.css';

/** a number field bound to a dotted path of the Advanced state; `scale` is the unit multiplier */
export function binder(a: any, set: (p: any) => void) {
  return (path: string, label: string, unit: string, scale = 1, o: { solved?: boolean; show?: number; min?: number; max?: number; title?: string } = {}) => (
    <Num key={path} label={label} unit={unit} scale={scale} value={o.show !== undefined ? o.show : getPath(a, path)} solved={o.solved} min={o.min} max={o.max} title={o.title}
      onChange={x => set({ [path]: x })} />
  );
}
/** mockup check rows to the kit's */
export const rows = (c: Chk[]): CheckRow[] => c.map(([label, value, limit, st, margin]) => ({ label, value, limit: limit || undefined, st, margin }));

/** budget bars: rows [label, fraction (signed), text, bold]; `scale` the full-width value */
export function Budget({ rows: rs, scale }: { rows: [ComponentChildren, number, string, boolean?][]; scale?: number }) {
  const mx = scale ?? Math.max(...rs.map(r => Math.abs(r[1]) || 0), 1e-12);
  return (
    <div class="adv-tm-bud">
      {rs.map(([a, v, t, b], i) => [
        <div key={i + 'a'} class={b ? 'b' : ''}>{trc(a)}</div>,
        <div key={i + 't'} class="m">{trc(t)}</div>,
        <div key={i + 'r'}><div class={'bar' + (b ? ' b' : '')} style={{ width: `${clamp(Math.abs(v) / mx * 100, 0.5, 100)}%` }} /></div>,
      ])}
    </div>
  );
}

/** the Verify table: what the calculator says and the range the placed run is checked against (pass range), as the
 *  measurements the app saves with the circuit. */
export function VerifyTable({ rows: rs }: { rows: { name: string; calc: ComponentChildren; range: ComponentChildren; st?: 'ok' | 'warn' | 'info' }[] }) {
  return <Table head={[tr('Check'), tr('Calculator'), tr('Pass range'), '']} left={[0]} rows={rs.map(r => [tr(r.name), trc(r.calc), trc(r.range), <Icon st={r.st ?? 'info'} />])} />;
}
