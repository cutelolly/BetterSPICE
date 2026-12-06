// Small view pieces the four analog Advanced views share (op-amp, filter, divider, pads), on top of the kit: a drawing
// in the theme colours, the mockup's labelled bar list, check rows from the models' plain rows, and a verify table.
import type { ComponentChildren } from 'preact';
import { themed } from '../Visuals';
import { Checks, trc, type CheckRow, type St } from './kit';
import type { Row } from './analog-lib';
import './analog-ui.css';

/** an inline drawing (SVG inner markup on a viewBox), the mockup hex colours mapped to the theme */
export function Svg({ w, h, svg, max }: { w: number; h: number; svg: string; max?: number }) {
  return <div class="adv-an-svg" style={max ? { maxWidth: `${max}px` } : undefined} dangerouslySetInnerHTML={{ __html: themed(`<svg viewBox="0 0 ${w} ${h}">${svg}</svg>`) }} />;
}
/** the plain check rows of a model as kit check rows */
export const RowChecks = ({ rows }: { rows: Row[] }) => <Checks rows={rows.map((r): CheckRow => ({ label: r.label, value: r.value, limit: r.limit || undefined, st: r.st as St, margin: r.margin }))} />;
/** labelled horizontal bars: name, bar (share of the largest or of `max`), value text */
export function Bars({ items, max }: { items: { k: ComponentChildren; v: number; c: string; t: ComponentChildren }[]; max?: number }) {
  const m = max || Math.max(...items.map(x => Math.abs(x.v)), 1e-30);
  return (
    <div class="adv-an-bars">
      {items.map((x, i) => [
        <div key={i + 'k'} class="k">{trc(x.k)}</div>,
        <div key={i + 'b'} class="bb"><i style={{ width: `${Math.min(100, (Math.abs(x.v) / m) * 100)}%`, background: c2t(x.c) }} /></div>,
        <div key={i + 'v'} class="v">{trc(x.t)}</div>,
      ])}
    </div>
  );
}
const C2T: Record<string, string> = { '#ff6b00': 'var(--accent)', '#ff8800': 'var(--accent-hi)', '#f59e0b': 'var(--warn)', '#ffe14d': 'var(--tr1)', '#a783e3': 'var(--ai)', '#3b82f6': 'var(--info)', '#22c55e': 'var(--ok)', '#888': 'var(--muted)', '#ef4444': 'var(--danger)', '#fff': 'var(--text)' };
export const c2t = (c: string) => C2T[c.toLowerCase()] ?? c;
/** a coloured square for a table cell (noise sources) */
export const Sq = ({ c }: { c: string }) => <span style={{ color: c2t(c) }}>■</span>;
