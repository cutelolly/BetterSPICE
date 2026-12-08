// Logic analyzer panel: one row per digital trace (device channels group, probed nets group, user buses), buses as value
// segments (hex / dec / bin / ASCII), protocol decoders (UART, I2C, SPI) drawn over the waveforms and listed in a table,
// channel names and colours, timing measurements, cursors, time axis shared with the scope window, edge / pattern trigger.
// AG3 mounts it as the dock tab "Logic".
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal, effect, computed } from '@preact/signals';
import * as S from '../state/sim';
import { activeDoc, onChange } from '../state/circuit';
import { shownName } from '../engine/probeName';
import { showToast } from '../state/ui';
import { valueAt, forEachEdge, edgesOf, digital, type DigitalTrace } from './digital';
import { fmtBus } from './buses';
import { annText, asciiOf, measureChannel, parsePattern, patternMatches, BAUDS, CAN_RATES, CAN_DEFAULT, ONEWIRE_DEFAULT, PWM_DEFAULT, MANCHESTER_DEFAULT, type Ann } from './decoders';
import { DECODER_KINDS, KIND_NAME } from './saved';
import {
  chanPrefs, setChanPref, busDefs, addBus, removeBus, decoderCfgs, addDecoder, updateDecoder, removeDecoder, decoded, runDecoders, decodersBehind, allTraces,
  logicFmt, logicPanel, logicTable, measureChan, type DecoderCfg, type DecoderKind, type LogicFmt, type LogicPanel, type Decoded,
} from './setup';
import { eng, parseEng } from '../engine/format';
import { VirtualList } from '../panels/library/VirtualList';
import { ScrubTrack } from '../panels/analysis/ScrubTrack';
import { saveUserFile } from '../shell/files';
import { constrain, zoomAbout, panWindow, dragWindow, fitView, centreOn, defaultCursors, cursorNear, searchAnns, nextMatch, annsCsv, edgesCsv } from './view';
import { tr, trf } from '@/i18n/tr';

/** Time window shown: span (s) and end (s) or null = follow the live time. Shared so the scope can sync. */
export const logicView = signal<{ span: number | null; end: number | null }>({ span: null, end: null });
// another document tab: its run has its own times, so the window goes back to following it live
effect(() => { activeDoc.value; logicView.value = { span: null, end: null }; });
export type TrigMode = 'off' | 'normal' | 'single';
export const logicTrigger = signal<{ mode: TrigMode; trace: string; cond: string }>({ mode: 'off', trace: '', cond: 'rise' });
/** Cursors A and B (seconds) shared with the decoded table. */
export const logicCursors = signal<{ a: number | null; b: number | null }>({ a: null, b: null });
// another circuit (open, an example): its run has its own times, so the window follows it live and the cursors go
let viewRoot: unknown = null;
onChange(e => { if (e.kind === 'load' && e.root !== viewRoot) { viewRoot = e.root; logicView.value = { span: null, end: null }; logicCursors.value = { a: null, b: null }; } });
/** The window the last frame drew, for the measurement panel and the table. */
let lastView = { start: 0, end: 0, span: 0 };
/** How far the channel rows are scrolled up (px), when there are more than fit above the decoder lanes. */
export const logicScroll = signal(0);
effect(() => { activeDoc.value; logicScroll.value = 0; });
onChange(e => { if (e.kind === 'load') logicScroll.value = 0; });
/** Where the last frame put the channel area: bottom 0 when everything fit (nothing to scroll). */
let scrollGeom = { top: 0, bottom: 0, content: 0, max: 0, rowH: 20, NW: 0, W: 0 };
/** Scroll the channel rows by dy px (kept inside the content). */
const scrollBy = (dy: number) => { const g = scrollGeom; if (g.bottom <= 0) return false; const v = Math.max(0, Math.min(g.max, logicScroll.peek() + dy)); if (v !== logicScroll.peek()) logicScroll.value = v; return true; };

const SWATCH_VARS = ['', '--tr1', '--tr2', '--tr3', '--tr4', '--tr5', '--tr6'];
const fmtVal = (v: number, width: number, f: LogicFmt) => fmtBus(v, width, f);

function readTheme(el: Element) {
  const cs = getComputedStyle(el), g = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  return {
    bg: g('--scope-bg', '#0D0D0D'), rule: g('--rule', '#2A2A2A'), text: g('--text', '#FFF'), muted: g('--muted', '#888'),
    hi: g('--v-pos', '#22C55E'), lo: g('--v-zero', '#7A7A7A'), x: g('--danger', '#EF4444'), bus: g('--tr4', '#3B82F6'),
    cur: g('--accent', '#FF6B00'), cur2: g('--ai', '#8B5CF6'), font: g('--font-sans', 'Barlow, sans-serif'), surface: g('--surface', '#1A1A1A'),
    warn: g('--warn', '#F59E0B'), ok: g('--ok', '#22C55E'), sw: SWATCH_VARS.map(v => (v ? g(v, '#888') : '')),
  };
}
type Theme = ReturnType<typeof readTheme>;

const curSpan = () => logicView.peek().span ?? S.traces.peek().window ?? 0.06;
/** The window the view is at now, whether it is held or follows the live time. */
const curWin = () => { const span = curSpan(), end = logicView.peek().end ?? S.time.peek(); return { span, end }; };
const zoomBy = (f: number) => { const w = curWin(), lv = logicView.peek(); logicView.value = lv.end === null ? { span: w.span * f, end: null } : constrain({ span: w.span * f, end: w.end }, firstTime(), S.time.peek()); };
const panBy = (frac: number) => { logicView.value = constrain(panWindow(curWin(), frac, S.time.peek()), firstTime(), S.time.peek()); };
const toggleLive = () => { const lv = logicView.peek(); logicView.value = { span: lv.span, end: lv.end === null ? S.time.peek() : null }; };
const firstTime = () => { let f = Infinity; for (const t of allTraces()) if (t.first < f) f = t.first; return f; };
/** Dock header buttons (same look as the scope's): zoom in / out about the window centre, cursors on / off, Fit. */
export const logicZoomIn = () => zoomBy(0.5);
export const logicZoomOut = () => zoomBy(2);
export const logicFit = () => { logicView.value = fitView(S.running.peek(), firstTime(), S.time.peek()); };
export const logicToggleCursors = () => {
  const c = logicCursors.peek();
  if (c.a !== null || c.b !== null) { logicCursors.value = { a: null, b: null }; return; }
  const w = lastView.span > 0 ? lastView : { start: S.time.peek() - curSpan(), end: S.time.peek() };
  logicCursors.value = defaultCursors(w.start, w.end);
};
/** Scope dock tools need something to work on. */
const hasData = computed(() => digital.value.traces.length > 0);
export const logicHasData = () => hasData.value;
/** Text typed in the Find box and the frame it last jumped to. */
export const logicFind = signal('');
/** Hold the window so that [t0, t1] is in it (the table and the measurements jump here). */
function showSpan(t0: number, t1: number) {
  const span = Math.max(curSpan(), (t1 - t0) * 1.6), mid = (t0 + t1) / 2;
  logicView.value = centreOn(span, mid, firstTime(), S.time.peek());
}

/** What a data annotation reads as on the waveform and in the table: the format chosen, plus the character for UART bytes. */
function annLabel(a: Ann, f: LogicFmt, withChar: boolean): string {
  const t = annText(a, f);
  if (withChar && f === 'hex' && a.kind === 'data' && a.track.startsWith('UART') && a.value !== undefined && a.value >= 0x20 && a.value < 0x7f) return `${t} '${asciiOf(a.value)}'`;
  return t;
}

/** Value of a trace for the trigger: edge conditions or a value / pattern. */
function trigHit(cond: string, prev: number, v: number): boolean {
  if (cond === 'rise') return prev === 0 && v >= 1;
  if (cond === 'fall') return prev >= 1 && v === 0;
  if (cond === 'any') return true;
  const pat = parsePattern(cond.replace(/^=/, ''));
  return !!pat && patternMatches(pat, v) && !(prev === v);
}

export function LogicAnalyzer(props: { class?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const [, force] = useState(0);
  const lastTrig = useRef<number>(-Infinity);
  /** trigger mode at the last redraw, and the sim time it was armed at (off -> normal / single): only edges after
   *  arming trigger, as on a scope (Single fired at once on an edge recorded long before) */
  const lastMode = useRef<TrigMode>('off');
  const armedAt = useRef(-Infinity);
  const lastNow = useRef(0);
  const nameW = useRef(140);

  useEffect(() => {
    const c = cv.current!, h = host.current!, pc = plot.current!;
    let th = readTheme(h);
    let dirty = true, raf = 0;
    const ro = new ResizeObserver(() => { dirty = true; });
    ro.observe(pc);
    const mo = new MutationObserver(() => { th = readTheme(h); dirty = true; });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ground', 'data-theme', 'data-vcolor', 'class', 'style'] });
    const un = effect(() => { S.digital.value; logicView.value; logicTrigger.value; S.time.value; chanPrefs.value; busDefs.value; decoderCfgs.value; decoded.value; logicFmt.value; logicCursors.value; logicFind.value; logicScroll.value; dirty = true; });
    const loop = () => {
      raf = requestAnimationFrame(loop);
      // (decoding skipped on the last redraw: draw again until it has caught up with the recording)
      if (!dirty && !decodersBehind()) return;
      dirty = false;
      draw();
    };
    const window_ = () => {
      const lv = logicView.peek();
      let span = lv.span ?? S.traces.peek().window ?? 0.06;
      const now = S.time.peek();
      let end = lv.end ?? now;
      // always show the recording: a held window that lies outside it (left over from a scope zoom, a Restart or a
      // long run) goes back to the live end, and the automatic span widens until the busiest trace shows a few edges
      const trs = S.digital.peek().traces;
      if (trs.length) {
        let first = Infinity, edgesIn = 0;
        const recent: number[] = [];
        for (const tr of trs) {
          if (isFinite(tr.first)) first = Math.min(first, tr.first);
          let n = 0;
          forEachEdge(tr, t => { if (t > end - span && t <= end) n++; });
          edgesIn += n;
        }
        if (lv.end !== null && (end < first || end - span > now)) { end = now; queueMicrotask(() => { logicView.value = { span: lv.span, end: null }; }); }
        if (lv.span === null && edgesIn === 0) {
          for (const tr of trs) { const ts: number[] = []; forEachEdge(tr, t => { if (t <= end) ts.push(t); }); if (ts.length > recent.length) recent.splice(0, recent.length, ...ts); }
          if (recent.length >= 2) span = Math.max(span, (end - recent[Math.max(0, recent.length - 8)]) * 1.15);
        }
        // following the run while it is shorter than the window: all there is, from the first sample, as the scope
        // shows it (the window reached back before t = 0 and squeezed a 75 ms run into the right quarter of the plot)
        if (lv.end === null && isFinite(first) && end > first && end - span < first) span = end - first;
      }
      // time went back (Restart, another circuit): the last trigger belongs to the old run
      if (now < lastNow.current) { lastTrig.current = -Infinity; armedAt.current = -Infinity; }
      lastNow.current = now;
      // trigger: latest matching edge with enough post-trigger data, newer than the last one
      const tg = logicTrigger.peek();
      if (tg.mode !== 'off' && lastMode.current === 'off') armedAt.current = now;
      lastMode.current = tg.mode;
      if (tg.mode !== 'off' && tg.trace) {
        const tr = allTraces().find(t => t.name === tg.trace);
        if (tr) {
          let found = -Infinity, prev = tr.base;
          forEachEdge(tr, (t, v) => {
            if (trigHit(tg.cond, prev, v) && t <= now - span / 2 && t > lastTrig.current && t > armedAt.current) found = t;
            prev = v;
          });
          if (found > -Infinity) {
            lastTrig.current = found;
            // single: pause and hold the window on the edge (the view stays there, not back at the live end)
            if (tg.mode === 'single') { S.pause(); lastMode.current = 'off'; logicTrigger.value = { ...tg, mode: 'off' }; logicView.value = { span: lv.span, end: found + span / 2 }; }
          }
          if (lastTrig.current > -Infinity) end = lastTrig.current + span / 2;
        }
      }
      return { span, end, start: end - span };
    };
    const draw = () => {
      const d = devicePixelRatio || 1, r = pc.getBoundingClientRect();
      const W = Math.max(1, r.width), H = Math.max(1, r.height);
      if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); c.style.width = W + 'px'; c.style.height = H + 'px'; }
      const ctx = c.getContext('2d')!;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      ctx.fillStyle = th.bg; ctx.fillRect(0, 0, W, H);
      const prefs = chanPrefs.peek(), fmt = logicFmt.peek();
      const traces = allTraces().filter(t => !prefs[t.name]?.hidden);
      const decs = runDecoders(S.time.peek());
      matchSet = new Set(logicFind.peek().trim() ? searchAnns(decs.flatMap(dd => dd.anns), logicFind.peek(), fmt) : []);
      // (a probed net's channel reads as its probe's own name, when it has one: engine/probeName.ts)
      const labelOf = (t: DigitalTrace) => prefs[t.name]?.label || (t.group === 'net' ? shownName(t.name, S.traces.peek().probes) : t.name);
      const colorOf = (t: DigitalTrace) => { const p = prefs[t.name]?.color; if (!p) return ''; const m = /^var\((--[\w-]+)\)$/.exec(p); return m ? th.sw[SWATCH_VARS.indexOf(m[1])] || '' : p; };
      ctx.font = `500 11px ${th.font}`;
      const NW = nameW.current = Math.min(Math.max(110, ...traces.map(t => ctx.measureText(labelOf(t)).width + 70), ...decs.flatMap(dd => dd.tracks.map(n => ctx.measureText(n).width + 24))), Math.max(110, W * 0.4));
      const AX = 22; // time axis height
      const { span, start, end } = window_();
      lastView = { start, end, span };
      const X = (t: number) => NW + ((t - start) / span) * (W - NW - 8);
      // grid + axis
      ctx.strokeStyle = th.rule; ctx.lineWidth = 1; ctx.beginPath();
      for (let k = 0; k <= 6; k++) { const x = Math.round(NW + (k / 6) * (W - NW - 8)) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, H - AX); }
      ctx.moveTo(NW + 0.5, 0); ctx.lineTo(NW + 0.5, H); ctx.stroke();
      ctx.fillStyle = th.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = `500 10px ${th.font}`;
      // enough digits that neighbouring ticks read differently (1.0601 s, 1.0602 s, not 1.06 s three times)
      let td = 3, ticks: string[] = [];
      for (; td <= 12; td++) { ticks = Array.from({ length: 7 }, (_, k) => eng(start + (k / 6) * span, 's', td)); if (new Set(ticks).size === 7) break; }
      for (let k = 0; k <= 6; k++) ctx.fillText(ticks[k], Math.min(W - 24, Math.max(NW + 20, NW + (k / 6) * (W - NW - 8))), H - AX / 2);
      if (!traces.length && !decs.length) {
        ctx.fillStyle = th.muted; ctx.textAlign = 'center'; ctx.font = `500 12px ${th.font}`;
        ctx.fillText('No digital signals: add logic parts, a ctrl block, or Add to logic analyzer on a net.', W / 2, (H - AX) / 2);
        return;
      }
      const decRows = decs.reduce((n, dd) => n + Math.max(1, dd.tracks.length), 0);
      const nRows = traces.length + decRows;
      const rowH = Math.max(18, Math.min(30, (H - AX - 16) / Math.max(1, nRows + 1)));
      // channels that do not fit above the decoder lanes and the time axis scroll (wheel over the names, or the bar at
      // the right): the decoder lanes and the axis keep their place
      const room = H - AX - (decRows ? 14 + decRows * rowH : 0);
      let content = 4, g0 = '';
      for (const tr of traces) { if (tr.group !== g0) { g0 = tr.group; content += 14; } content += rowH; }
      const over = content > room;
      const maxScroll = over ? content - room + 4 : 0;
      let scroll = Math.max(0, Math.min(maxScroll, logicScroll.peek()));
      if (scroll !== logicScroll.peek()) queueMicrotask(() => { logicScroll.value = scroll; });
      scrollGeom = { top: 0, bottom: over ? room : 0, content: content + 4, max: maxScroll, rowH, NW, W };
      let y = 4 - scroll, group = '';
      const ca = logicCursors.peek().a, cb = logicCursors.peek().b;
      const head = (txt: string) => { ctx.fillStyle = th.muted; ctx.textAlign = 'left'; ctx.font = `600 10px ${th.font}`; ctx.fillText(txt, 8, y + 7); y += 14; };
      if (over) { ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, room); ctx.clip(); }
      for (const tr of traces) {
        // (rows scrolled out of the area: only their place is kept)
        if (over && (y > room || y + rowH + 14 < 0)) { if (tr.group !== group) { group = tr.group; y += 14; } y += rowH; continue; }
        if (tr.group !== group) { group = tr.group; head(group === 'device' ? 'DEVICE OUTPUTS' : group === 'bus' ? 'BUSES' : 'PROBED NETS'); }
        const top = y + 3, bot = y + rowH - 3, mid = (top + bot) / 2;
        const own = colorOf(tr);
        ctx.fillStyle = own || th.text; ctx.font = `500 11px ${th.font}`; ctx.textAlign = 'left';
        ctx.fillText(labelOf(tr), 8, mid);
        ctx.fillStyle = th.muted; ctx.textAlign = 'right';
        const vcA = ca !== null ? valueAt(tr, ca) : valueAt(tr, end);
        ctx.fillText(cb !== null && ca !== null ? `${fmtVal(vcA, tr.width, fmt)} > ${fmtVal(valueAt(tr, cb), tr.width, fmt)}` : fmtVal(vcA, tr.width, fmt), NW - 8, mid);
        // waveform
        ctx.save(); ctx.beginPath(); ctx.rect(NW, y, W - NW - 8, rowH); ctx.clip();
        const segs: [number, number, number][] = []; // [t0, t1, v]
        let v = valueAt(tr, start), t0 = start;
        forEachEdge(tr, (t, nv) => { if (t <= start) return; if (t >= end) return; segs.push([t0, t, v]); t0 = t; v = nv; });
        segs.push([t0, Math.min(end, S.time.peek()), v]);
        for (const [a0, b, val] of segs) {
          const a = Math.max(a0, tr.first);
          if (b <= a) continue;
          const xa = X(a), xb = X(b);
          if (xb < NW) continue;
          if (!Number.isFinite(val)) { ctx.fillStyle = th.x; ctx.globalAlpha = 0.35; ctx.fillRect(xa, top, xb - xa, bot - top); ctx.globalAlpha = 1; continue; }
          if (tr.width === 1) {
            ctx.strokeStyle = own || (val ? th.hi : th.lo); ctx.lineWidth = 2; ctx.globalAlpha = own && !val ? 0.55 : 1;
            ctx.beginPath(); ctx.moveTo(xa, val ? top : bot); ctx.lineTo(xb, val ? top : bot); ctx.stroke(); ctx.globalAlpha = 1;
            ctx.beginPath(); ctx.moveTo(xb, top); ctx.lineTo(xb, bot); ctx.lineWidth = 1; ctx.strokeStyle = own || th.lo; ctx.stroke();
          } else {
            const e = Math.min(4, (xb - xa) / 2);
            ctx.strokeStyle = own || th.bus; ctx.lineWidth = 1.5; ctx.beginPath();
            ctx.moveTo(xa, mid); ctx.lineTo(xa + e, top); ctx.lineTo(xb - e, top); ctx.lineTo(xb, mid); ctx.lineTo(xb - e, bot); ctx.lineTo(xa + e, bot); ctx.closePath(); ctx.stroke();
            const label = fmtVal(val, tr.width, fmt);
            ctx.font = `600 10px ${th.font}`;
            const lw = ctx.measureText(label).width;
            if (lw + 10 < xb - xa) { ctx.fillStyle = th.text; ctx.textAlign = 'center'; ctx.fillText(label, (Math.max(xa, NW) + xb) / 2, mid); }
          }
        }
        ctx.restore();
        ctx.strokeStyle = th.rule; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, y + rowH + 0.5); ctx.lineTo(W, y + rowH + 0.5); ctx.stroke();
        y += rowH;
      }
      if (over) {
        ctx.restore();
        // the scroll bar: a track the height of the channel area, a thumb for the part shown
        const tx = W - 6, th0 = 2, thH = room - 4, k = room / (content + 4);
        const ty = th0 + (scroll / Math.max(1, maxScroll)) * thH * (1 - k), tl = Math.max(16, thH * k);
        ctx.fillStyle = th.rule; ctx.fillRect(tx, th0, 4, thH);
        ctx.fillStyle = th.muted; ctx.fillRect(tx, Math.min(th0 + thH - tl, ty), 4, tl);
        ctx.strokeStyle = th.rule; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, room + 0.5); ctx.lineTo(W, room + 0.5); ctx.stroke();
        y = room;
      }
      // decoder rows: the decoded frames over a lane of their own
      if (decs.length) {
        head('DECODERS');
        for (const dd of decs) {
          for (const trackName of dd.tracks.length ? dd.tracks : [dd.name]) {
            const top = y + 3, bot = y + rowH - 3, mid = (top + bot) / 2;
            ctx.fillStyle = th.text; ctx.font = `500 11px ${th.font}`; ctx.textAlign = 'left'; ctx.fillText(trackName, 8, mid);
            if (dd.problem) { ctx.fillStyle = th.muted; ctx.textAlign = 'left'; ctx.fillText(dd.problem, NW + 8, mid); }
            ctx.save(); ctx.beginPath(); ctx.rect(NW, y, W - NW - 8, rowH); ctx.clip();
            drawAnns(ctx, dd.anns.filter(a => a.track === trackName), top, bot, X, start, end, NW, W, th, fmt);
            ctx.restore();
            ctx.strokeStyle = th.rule; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, y + rowH + 0.5); ctx.lineTo(W, y + rowH + 0.5); ctx.stroke();
            y += rowH;
          }
        }
      }
      // cursors
      const cur = (t: number | null, col: string, tag: string) => {
        if (t === null || t < start || t > end) return;
        const x = Math.round(X(t)) + 0.5;
        ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H - AX); ctx.stroke();
        ctx.fillStyle = col; ctx.font = `700 10px ${th.font}`; ctx.textAlign = 'left'; ctx.fillText(tag, x + 3, H - AX - 8);
      };
      cur(ca, th.cur, 'A'); cur(cb, th.cur2, 'B');
      if (ca !== null && cb !== null) {
        const dtt = Math.abs(cb - ca);
        const txt = `Δt ${eng(dtt, 's', 4)} · ${eng(dtt > 0 ? 1 / dtt : NaN, 'Hz', 4)}`;
        ctx.font = `600 11px ${th.font}`;
        const tw = ctx.measureText(txt).width + 16;
        ctx.fillStyle = th.surface; ctx.fillRect(W - tw - 10, 4, tw, 20); ctx.strokeStyle = th.rule; ctx.strokeRect(W - tw - 10 + 0.5, 4.5, tw, 20);
        ctx.fillStyle = th.text; ctx.textAlign = 'left'; ctx.fillText(txt, W - tw - 2, 14.5);
      }
      // the trigger point: while armed, and on the window a Single trigger holds
      if ((logicTrigger.peek().mode !== 'off' || logicView.peek().end !== null) && lastTrig.current > -Infinity) {
        const x = Math.round(X(lastTrig.current)) + 0.5;
        ctx.fillStyle = th.cur; ctx.beginPath(); ctx.moveTo(x - 5, 0); ctx.lineTo(x + 5, 0); ctx.lineTo(x, 7); ctx.closePath(); ctx.fill();
      }
    };
    // mouse: click = cursor A, shift-click = B, wheel = zoom, drag = pan (back to the live end follows it again), drag a
    // cursor line to move it, double-click = Fit
    let drag: { x: number; span: number; end: number; moved: boolean; cur: 'a' | 'b' | null } | null = null;
    /** dragging the scroll bar's thumb: the pointer's y and the scroll at the start */
    let sbDrag: { y: number; scroll: number } | null = null;
    const inBar = (e: MouseEvent) => { const r = c.getBoundingClientRect(), g = scrollGeom, x = e.clientX - r.left, y = e.clientY - r.top; return g.bottom > 0 && x >= r.width - 10 && y < g.bottom; };
    const plotW = () => c.getBoundingClientRect().width - nameW.current - 8;
    const tAt = (x: number) => { const r = c.getBoundingClientRect(), { span, start } = window_(); return start + ((x - r.left - nameW.current) / (r.width - nameW.current - 8)) * span; };
    const down = (e: MouseEvent) => {
      if (inBar(e)) {
        // on the thumb: drag it; on the track: jump a page towards the pointer
        const r = c.getBoundingClientRect(), g = scrollGeom, y = e.clientY - r.top;
        const thH = g.bottom - 4, k = g.bottom / g.content, ty = 2 + (logicScroll.peek() / Math.max(1, g.max)) * thH * (1 - k), tl = Math.max(16, thH * k);
        if (y < ty) scrollBy(-g.bottom * 0.9); else if (y > ty + tl) scrollBy(g.bottom * 0.9);
        else sbDrag = { y: e.clientY, scroll: logicScroll.peek() };
        e.preventDefault();
        return;
      }
      const w = window_(), r = c.getBoundingClientRect();
      const cur = e.clientX - r.left > nameW.current ? cursorNear(logicCursors.peek(), tAt(e.clientX), (5 / Math.max(1, plotW())) * w.span) : null;
      drag = { x: e.clientX, span: w.span, end: w.end, moved: false, cur };
    };
    const move = (e: MouseEvent) => {
      if (sbDrag) {
        const g = scrollGeom, thH = g.bottom - 4, k = g.bottom / g.content, free = Math.max(1, thH * (1 - k));
        logicScroll.value = Math.max(0, Math.min(g.max, sbDrag.scroll + ((e.clientY - sbDrag.y) / free) * g.max));
        return;
      }
      if (!drag) {
        if (inBar(e)) { c.style.cursor = 'default'; return; } c.style.cursor = cursorNear(logicCursors.peek(), tAt(e.clientX), (5 / Math.max(1, plotW())) * window_().span) ? 'col-resize' : ''; return; }
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (!drag.moved) return;
      if (drag.cur) { logicCursors.value = { ...logicCursors.peek(), [drag.cur]: tAt(e.clientX) }; return; }
      logicView.value = constrain(dragWindow(drag, dx, plotW(), S.time.peek()), firstTime(), S.time.peek());
    };
    const up = (e: MouseEvent) => {
      if (sbDrag) { sbDrag = null; return; }
      if (drag && !drag.moved) {
        const r = c.getBoundingClientRect();
        if (e.clientX - r.left > nameW.current) { const t = tAt(e.clientX); logicCursors.value = e.shiftKey ? { ...logicCursors.peek(), b: t } : { ...logicCursors.peek(), a: t }; }
      }
      drag = null;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      // over the channel names or the scroll bar: scroll the channels (the plot itself zooms, as before)
      const r = c.getBoundingClientRect(), x = e.clientX - r.left, yy = e.clientY - r.top;
      if (scrollGeom.bottom > 0 && yy < scrollGeom.bottom && (x < nameW.current || x >= r.width - 10)) {
        scrollBy((e.deltaMode === 1 ? e.deltaY * scrollGeom.rowH : e.deltaMode === 2 ? e.deltaY * scrollGeom.bottom : e.deltaY));
        return;
      }
      const { span, end } = window_();
      logicView.value = constrain(zoomAbout({ span, end }, tAt(e.clientX), Math.exp(e.deltaY * 0.0015), S.time.peek(), logicView.peek().end === null), firstTime(), S.time.peek());
    };
    const dbl = () => { logicFit(); lastTrig.current = -Infinity; };
    c.addEventListener('mousedown', down); window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    c.addEventListener('wheel', wheel, { passive: false }); c.addEventListener('dblclick', dbl);
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); un();
      c.removeEventListener('mousedown', down); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      c.removeEventListener('wheel', wheel); c.removeEventListener('dblclick', dbl);
    };
  }, []);

  const d = S.digital.value;
  const tg = logicTrigger.value;
  const lv = logicView.value;
  const fmt = logicFmt.value, panel = logicPanel.value, table = logicTable.value;
  const traces = allTraces();
  const prefs = chanPrefs.value;
  const decs = decoded.value;
  void busDefs.value;
  const chip = (on: boolean, label: preact.ComponentChildren, click: () => void, title: string) =>
    <button class={'chip' + (on ? ' on' : '')} aria-pressed={on} title={tr(title)} onClick={click}>{typeof label === 'string' ? tr(label) : label}</button>;
  const pickPanel = (p: LogicPanel) => { logicPanel.value = logicPanel.peek() === p ? 'none' : p; };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key, eat = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === '+' || k === '=') { eat(); zoomBy(0.5); }
    else if (k === '-' || k === '_') { eat(); zoomBy(2); }
    else if (k === 'ArrowLeft') { eat(); panBy(-0.25); }
    else if (k === 'ArrowRight') { eat(); panBy(0.25); }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { if (scrollBy((k === 'ArrowUp' ? -1 : 1) * scrollGeom.rowH)) eat(); }
    else if (k === 'PageUp' || k === 'PageDown') { if (scrollBy((k === 'PageUp' ? -0.9 : 0.9) * scrollGeom.bottom)) eat(); }
    else if (k === 'l' || k === 'L') { eat(); toggleLive(); }
    else if (k === 'c' || k === 'C') { eat(); logicCursors.value = { a: null, b: null }; }
    else if (k === 't' || k === 'T') { eat(); logicTable.value = !logicTable.peek(); }
    else if (k === 'h' || k === 'H') { eat(); pickPanel('channels'); }
    else if (k === 'd' || k === 'D') { eat(); pickPanel('decoders'); }
    else if (k === 'm' || k === 'M') { eat(); pickPanel('measure'); }
    else if (k === 'f' || k === 'F') { eat(); const a = logicFmts[(logicFmts.indexOf(logicFmt.peek()) + 1) % logicFmts.length]; logicFmt.value = a; }
    else if (k === 'Escape') { if (logicPanel.peek() !== 'none') { eat(); logicPanel.value = 'none'; } }
  };
  const isPat = !/^(rise|fall|any)$/.test(tg.cond);
  return (
    <div ref={host} class={'bs-logic ' + (props.class || '')} tabIndex={0} onKeyDown={onKey} aria-label={tr('Logic analyzer')}>
      <div class="lg-bar" role="toolbar" aria-label={tr('Logic analyzer controls')}>
        <button class="chip" title={tr('Follow the live time (L). Double-click the plot too.')} aria-pressed={lv.end === null} onClick={toggleLive}>{lv.end === null ? 'Live' : 'Hold'}</button>
        <select class="input sm" aria-label={tr('Bus format')} title={tr('How buses and decoded values read (F)')} value={fmt} onChange={e => { logicFmt.value = (e.target as HTMLSelectElement).value as LogicFmt; }}>
          <option value="hex">{tr('Hex')}</option><option value="dec">{tr('Dec')}</option><option value="bin">{tr('Bin')}</option><option value="ascii">{tr('ASCII')}</option>
        </select>
        <span class="lg-sep" />
        <span class="lg-lbl">{tr('Trigger')}</span>
        <select class="input sm" aria-label={tr('Trigger mode')} value={tg.mode} onChange={e => { logicTrigger.value = { ...tg, mode: (e.target as HTMLSelectElement).value as TrigMode }; }}>
          <option value="off">{tr('Off')}</option><option value="normal">{tr('Normal')}</option><option value="single">{tr('Single')}</option>
        </select>
        <select class="input sm" aria-label={tr('Trigger signal')} value={tg.trace} onChange={e => { logicTrigger.value = { ...tg, trace: (e.target as HTMLSelectElement).value }; }}>
          <option value="">{tr('Signal')}</option>
          {traces.map(t => <option key={t.name} value={t.name}>{prefs[t.name]?.label || t.name}</option>)}
        </select>
        <select class="input sm" aria-label={tr('Trigger condition')} value={isPat ? '=' : tg.cond} onChange={e => { const v = (e.target as HTMLSelectElement).value; logicTrigger.value = { ...tg, cond: v === '=' ? '=0' : v }; }}>
          <option value="rise">{tr('Rising edge')}</option><option value="fall">{tr('Falling edge')}</option><option value="any">{tr('Any change')}</option><option value="=">{tr('Value / pattern')}</option>
        </select>
        {isPat && <input class={'input sm' + (parsePattern(tg.cond.slice(1)) ? '' : ' bad')} style="width:84px" aria-label={tr('Trigger value')} title={tr("A number (5), hex (0x1F) or a binary pattern with don't-care bits (b10x1)")} value={tg.cond.slice(1)} onInput={e => { logicTrigger.value = { ...tg, cond: '=' + (e.target as HTMLInputElement).value }; }} />}
        <span class="lg-sep" />
        {chip(panel === 'channels', 'Channels', () => pickPanel('channels'), 'Names, colours, visibility and buses (H)')}
        {chip(panel === 'decoders', <>{tr('Decoders')}{decoderCfgs.value.length ? <b>{decoderCfgs.value.length}</b> : null}</>, () => pickPanel('decoders'), 'UART, I2C, SPI, CAN, 1-Wire, PWM and Manchester decoders (D)')}
        {chip(panel === 'measure', 'Measure', () => pickPanel('measure'), 'Period, frequency, pulse widths and duty of one channel (M)')}
        {chip(table, 'Table', () => { logicTable.value = !table; }, 'List the decoded frames (T)')}
        {chip(false, 'Export', exportEdges, 'Save the channels as a CSV of their edges')}
        {decs.length > 0 && <FindBox decs={decs} fmt={fmt} />}
        <span class="lg-src">{d.source === 'engine' ? tr('engine channels') : d.source === 'threshold' ? tr('thresholded outputs') : ''}</span>
      </div>
      {panel === 'channels' && <ChannelsPanel traces={d.traces} />}
      {panel === 'decoders' && <DecodersPanel names={d.traces.filter(t => t.width === 1).map(t => t.name).concat(traces.filter(t => t.group === 'bus').map(t => t.name))} />}
      {panel === 'measure' && <MeasurePanel traces={traces} />}
      <div class="lg-body">
        <div ref={plot} class="lg-plot"><canvas ref={cv} aria-label={tr('Logic analyzer')} /></div>
        {table && <DecodedTable decs={decs} fmt={fmt} />}
      </div>
      <HistoryBar />
    </div>
  );
}
const logicFmts: LogicFmt[] = ['hex', 'dec', 'bin', 'ascii'];

/** Frames the Find box matches: drawn with a heavier outline. */
let matchSet = new Set<Ann>();

/** Draw decoded frames in one lane. */
function drawAnns(ctx: CanvasRenderingContext2D, anns: Ann[], top: number, bot: number, X: (t: number) => number, start: number, end: number, NW: number, W: number, th: Theme, fmt: LogicFmt) {
  const mid = (top + bot) / 2;
  ctx.font = `600 10px ${th.font}`; ctx.textBaseline = 'middle';
  for (const a of anns) {
    if (a.t1 < start || a.t0 > end) continue;
    if (a.kind === 'start' || a.kind === 'stop' || a.kind === 'cs') {
      const x = Math.round(X(a.t0)) + 0.5;
      ctx.strokeStyle = th.muted; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bot); ctx.stroke();
      ctx.fillStyle = th.muted; ctx.textAlign = 'left'; ctx.fillText(a.text, x + 3, mid);
      continue;
    }
    const xa = Math.max(NW + 1, X(a.t0)), xb = Math.min(W - 8, X(a.t1));
    const col = a.kind === 'error' ? th.x : a.kind === 'addr' ? th.cur : a.kind === 'nack' ? th.warn : a.kind === 'ack' ? th.ok : a.kind === 'field' ? th.muted : th.bus;
    if (xb - xa < 1.5) { ctx.fillStyle = matchSet.has(a) ? th.cur : col; ctx.fillRect(xa, top, 1.5, bot - top); continue; }
    ctx.fillStyle = a.kind === 'error' ? th.x : th.surface; ctx.globalAlpha = a.kind === 'error' ? 0.3 : 1;
    ctx.fillRect(xa, top, xb - xa, bot - top); ctx.globalAlpha = 1;
    const hit = matchSet.has(a);
    ctx.strokeStyle = hit ? th.cur : col; ctx.lineWidth = hit ? 2.5 : 1.25; ctx.strokeRect(xa + 0.5, top + 0.5, xb - xa - 1, bot - top - 1);
    const lw = xb - xa - 4;
    // the full label, without the character, and a bare number when the box is narrow
    for (const t of [annLabel(a, fmt, true), annLabel(a, fmt, false), annLabel(a, fmt, false).replace(/^0x/, ''), ...(a.short ? [a.short] : [])]) {
      if (ctx.measureText(t).width <= lw) { ctx.fillStyle = th.text; ctx.textAlign = 'center'; ctx.fillText(t, (xa + xb) / 2, mid); break; }
    }
  }
}

/* ------------------------------------------------------------ Channels panel */
function ChannelsPanel({ traces }: { traces: DigitalTrace[] }) {
  const prefs = chanPrefs.value, buses = busDefs.value;
  const [pick, setPick] = useState<string[]>([]);
  const [name, setName] = useState('BUS' + (buses.length + 1));
  const [msb, setMsb] = useState(false);
  const single = traces.filter(t => t.width === 1 && t.group !== 'bus');
  const toggle = (n: string) => setPick(p => (p.includes(n) ? p.filter(x => x !== n) : [...p, n]));
  const group = () => {
    const ordered = single.map(t => t.name).filter(n => pick.includes(n));
    if (ordered.length < 2) { showToast(tr('Tick at least two channels to group them as a bus.')); return; }
    addBus(name.trim() || 'BUS', msb ? ordered.reverse() : ordered);
    setPick([]); setName('BUS' + (buses.length + 2));
  };
  const cycle = (n: string) => { const sw = ['', 'var(--tr1)', 'var(--tr2)', 'var(--tr3)', 'var(--tr4)', 'var(--tr5)', 'var(--tr6)']; const cur = prefs[n]?.color ?? ''; setChanPref(n, { color: sw[(sw.indexOf(cur) + 1) % sw.length] }); };
  return (
    <div class="lg-panel" aria-label={tr('Channels')}>
      <div class="lg-chans">
        {traces.map(t => {
          const p = prefs[t.name] ?? {}, isBus = t.group === 'bus';
          return (
            <div class="lg-chan" key={t.name}>
              <input type="checkbox" aria-label={trf('Show {name}', { name: t.name })} title={tr('Show this channel')} checked={!p.hidden} onChange={e => setChanPref(t.name, { hidden: !(e.target as HTMLInputElement).checked })} />
              <input class="input sm" aria-label={trf('Name of {name}', { name: t.name })} placeholder={t.name} value={p.label ?? ''} spellcheck={false} onInput={e => setChanPref(t.name, { label: (e.target as HTMLInputElement).value })} />
              <button class="lg-sw" aria-label={trf('Colour of {name}', { name: t.name })} title={tr('Colour (click to change)')} style={`background:${p.color || 'transparent'}`} onClick={() => cycle(t.name)} />
              {!isBus && t.width === 1 && <label class="lg-tick" title={tr('Select for a bus')}><input type="checkbox" aria-label={trf('Group {name}', { name: t.name })} checked={pick.includes(t.name)} onChange={() => toggle(t.name)} />{tr('bus')}</label>}
              {isBus && <span class="lg-tag">{t.width} {tr('bits')}</span>}
            </div>
          );
        })}
        {!traces.length && <span class="lg-none">{tr('No channels yet.')}</span>}
      </div>
      <div class="lg-side">
        <div class="lg-h">{tr('Group ticked channels as a bus')}</div>
        <div class="lg-row">
          <input class="input sm" aria-label={tr('Bus name')} style="width:90px" value={name} onInput={e => setName((e.target as HTMLInputElement).value)} />
          <select class="input sm" aria-label={tr('Bit order')} value={msb ? 'msb' : 'lsb'} onChange={e => setMsb((e.target as HTMLSelectElement).value === 'msb')}>
            <option value="lsb">{tr('First ticked is bit 0')}</option><option value="msb">{tr('First ticked is the top bit')}</option>
          </select>
          <button class="btn2 sm" onClick={group}>{tr('Group')}</button>
        </div>
        {buses.map(b => <div class="lg-row" key={b.id}><b>{b.name}</b><span class="lg-none">{b.bits.slice().reverse().join(' ')}</span><button class="btn2 sm" aria-label={trf('Remove bus {name}', { name: b.name })} onClick={() => removeBus(b.id)}>{tr('Remove')}</button></div>)}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ Decoders panel */
const ROLES: Record<DecoderKind, { id: string; label: string; optional?: boolean }[]> = {
  uart: [{ id: 'line', label: 'Line' }],
  i2c: [{ id: 'scl', label: 'SCL' }, { id: 'sda', label: 'SDA' }],
  spi: [{ id: 'clk', label: 'Clock' }, { id: 'mosi', label: 'MOSI', optional: true }, { id: 'miso', label: 'MISO', optional: true }, { id: 'cs', label: 'CS', optional: true }],
  can: [{ id: 'line', label: 'Line (RX)' }],
  onewire: [{ id: 'line', label: 'Line' }],
  pwm: [{ id: 'line', label: 'Line' }],
  manchester: [{ id: 'line', label: 'Line' }],
};
function DecodersPanel({ names }: { names: string[] }) {
  const list = decoderCfgs.value;
  return (
    <div class="lg-panel col" aria-label={tr('Decoders')}>
      <div class="lg-row">
        <span class="lg-lbl">{tr('Add a decoder')}</span>
        {DECODER_KINDS.map(k => <button class="btn2 sm" key={k} onClick={() => addDecoder(k)}>{KIND_NAME[k]}</button>)}
        <span class="lg-none">{tr('Frames show over the waveforms and in the table. The decoders are saved with the circuit.')}</span>
      </div>
      {list.map(c => <DecoderRow key={c.id} c={c} names={names} />)}
    </div>
  );
}
/**
 * 渲染一个协议解码器的通道映射行。
 *
 * 背景：不同协议的角色数量和可选角色由 ROLES 定义；通用角色 Line 在 UART、CAN、
 * 单总线等语境中表示信号线，因此显示和无障碍名称使用独立的 Signal line 短语，
 * 避免与阻抗计算器的“传输线”共用同一中文译文。
 *
 * @param c 当前解码器配置，包含 id、kind 和各角色已选通道。
 * @param names 可选择的数字通道名称列表，顺序与示波器/逻辑分析仪通道一致。
 * @returns Preact 行元素；修改下拉框会调用 updateDecoder 更新配置。
 * @example
 * <DecoderRow c={uartCfg} names={['D0', 'D1']} />;
 */
function DecoderRow({ c, names }: { c: DecoderCfg; names: string[] }) {
  const setCh = (role: string, v: string) => updateDecoder(c.id, { ch: { ...c.ch, [role]: v } });
  const num = (v: string, d: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  return (
    <div class="lg-row dec" aria-label={trf('{kind} decoder', { kind: KIND_NAME[c.kind] })}>
      <b>{KIND_NAME[c.kind]}</b>
      {ROLES[c.kind].map(r => (
        <label class="lg-f" key={r.id}><span>{tr(r.label === 'Line' ? 'Signal line' : r.label)}</span>
          <select class="input sm" aria-label={trf('{kind} {role} channel', { kind: c.kind, role: tr(r.label === 'Line' ? 'Signal line' : r.label) })} value={c.ch[r.id] ?? ''} onChange={e => setCh(r.id, (e.target as HTMLSelectElement).value)}>
            <option value="">{r.optional ? tr('none') : tr('choose')}</option>
            {names.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      ))}
      {c.kind === 'uart' && <>
        <label class="lg-f"><span>{tr('Baud')}</span>
          <select class="input sm" aria-label={tr('UART baud rate')} value={String(c.uart.baud)} onChange={e => updateDecoder(c.id, { uart: { ...c.uart, baud: num((e.target as HTMLSelectElement).value, 0) } })}>
            <option value="0">{tr('Auto')}</option>{BAUDS.map(b => <option key={b} value={b}>{b}</option>)}
          </select></label>
        <label class="lg-f"><span>{tr('Bits')}</span>
          <select class="input sm" aria-label={tr('UART data bits')} value={String(c.uart.bits)} onChange={e => updateDecoder(c.id, { uart: { ...c.uart, bits: num((e.target as HTMLSelectElement).value, 8) } })}>
            {[5, 6, 7, 8, 9].map(b => <option key={b} value={b}>{b}</option>)}</select></label>
        <label class="lg-f"><span>{tr('Parity')}</span>
          <select class="input sm" aria-label={tr('UART parity')} value={c.uart.parity} onChange={e => updateDecoder(c.id, { uart: { ...c.uart, parity: (e.target as HTMLSelectElement).value as 'none' | 'even' | 'odd' } })}>
            <option value="none">{tr('None')}</option><option value="even">{tr('Even')}</option><option value="odd">{tr('Odd')}</option></select></label>
        <label class="lg-f"><span>{tr('Stop')}</span>
          <select class="input sm" aria-label={tr('UART stop bits')} value={String(c.uart.stop)} onChange={e => updateDecoder(c.id, { uart: { ...c.uart, stop: Number((e.target as HTMLSelectElement).value) === 2 ? 2 : 1 } })}>
            <option value="1">1</option><option value="2">2</option></select></label>
        <label class="lg-f"><span>{tr('Order')}</span>
          <select class="input sm" aria-label={tr('UART bit order')} value={c.uart.msbFirst ? 'msb' : 'lsb'} onChange={e => updateDecoder(c.id, { uart: { ...c.uart, msbFirst: (e.target as HTMLSelectElement).value === 'msb' } })}>
            <option value="lsb">{tr('LSB first')}</option><option value="msb">{tr('MSB first')}</option></select></label>
        <label class="lg-tick"><input type="checkbox" aria-label={tr('UART inverted line')} checked={c.uart.invert} onChange={e => updateDecoder(c.id, { uart: { ...c.uart, invert: (e.target as HTMLInputElement).checked } })} />{tr('inverted')}</label>
      </>}
      {c.kind === 'spi' && <>
        <label class="lg-f"><span>{tr('Mode')}</span>
          <select class="input sm" aria-label={tr('SPI mode')} value={`${c.spi.cpol}${c.spi.cpha}`} onChange={e => { const v = (e.target as HTMLSelectElement).value; updateDecoder(c.id, { spi: { ...c.spi, cpol: v[0] === '1' ? 1 : 0, cpha: v[1] === '1' ? 1 : 0 } }); }}>
            <option value="00">{tr('0 (CPOL 0, CPHA 0)')}</option><option value="01">{tr('1 (CPOL 0, CPHA 1)')}</option><option value="10">{tr('2 (CPOL 1, CPHA 0)')}</option><option value="11">{tr('3 (CPOL 1, CPHA 1)')}</option></select></label>
        <label class="lg-f"><span>{tr('Bits')}</span>
          <input class="input sm" style="width:46px" aria-label={tr('SPI bits per word')} value={String(c.spi.bits)} onChange={e => updateDecoder(c.id, { spi: { ...c.spi, bits: Math.max(2, Math.min(32, Math.round(num((e.target as HTMLInputElement).value, 8)))) } })} /></label>
        <label class="lg-f"><span>{tr('Order')}</span>
          <select class="input sm" aria-label={tr('SPI bit order')} value={c.spi.msbFirst ? 'msb' : 'lsb'} onChange={e => updateDecoder(c.id, { spi: { ...c.spi, msbFirst: (e.target as HTMLSelectElement).value === 'msb' } })}>
            <option value="msb">{tr('MSB first')}</option><option value="lsb">{tr('LSB first')}</option></select></label>
        <label class="lg-tick"><input type="checkbox" aria-label={tr('SPI CS active high')} checked={!c.spi.csActiveLow} onChange={e => updateDecoder(c.id, { spi: { ...c.spi, csActiveLow: !(e.target as HTMLInputElement).checked } })} />{tr('CS active high')}</label>
      </>}
      {c.kind === 'can' && (() => { const k = { ...CAN_DEFAULT, ...c.can }; return <>
        <label class="lg-f"><span>{tr('Bit rate')}</span>
          <select class="input sm" aria-label={tr('CAN bit rate')} value={String(k.rate)} onChange={e => updateDecoder(c.id, { can: { ...k, rate: num((e.target as HTMLSelectElement).value, 0) } })}>
            <option value="0">{tr('Auto')}</option>{CAN_RATES.map(b => <option key={b} value={b}>{eng(b, 'bit/s', 3)}</option>)}
          </select></label>
        <label class="lg-f"><span>{tr('Sample point')}</span>
          <select class="input sm" aria-label={tr('CAN sample point')} value={String(k.samplePoint)} onChange={e => updateDecoder(c.id, { can: { ...k, samplePoint: num((e.target as HTMLSelectElement).value, 0.7) } })}>
            {[0.5, 0.6, 0.7, 0.75, 0.8, 0.875].map(v => <option key={v} value={v}>{Math.round(v * 1000) / 10} %</option>)}
          </select></label>
      </>; })()}
      {c.kind === 'onewire' && <label class="lg-tick"><input type="checkbox" aria-label={tr('1-Wire overdrive')} checked={!!c.onewire?.overdrive} onChange={e => updateDecoder(c.id, { onewire: { ...ONEWIRE_DEFAULT, ...c.onewire, overdrive: (e.target as HTMLInputElement).checked } })} />{tr('overdrive')}</label>}
      {c.kind === 'pwm' && <label class="lg-tick"><input type="checkbox" aria-label={tr('PWM active low')} checked={!!c.pwm?.activeLow} onChange={e => updateDecoder(c.id, { pwm: { ...PWM_DEFAULT, ...c.pwm, activeLow: (e.target as HTMLInputElement).checked } })} />{tr('active low')}</label>}
      {c.kind === 'manchester' && (() => { const k = { ...MANCHESTER_DEFAULT, ...c.manchester }; return <>
        <label class="lg-f"><span>{tr('Bit rate')}</span>
          <input class="input sm" style="width:70px" aria-label={tr('Manchester bit rate')} placeholder={tr('Auto')} title={tr('Bits per second (10k, 1M). Empty: from the shortest pulse.')} value={k.rate > 0 ? eng(k.rate, '', 4).replace(/[\u2009\u2060\s]/g, '') : ''}
            onChange={e => { const v = parseEng((e.target as HTMLInputElement).value.trim()); updateDecoder(c.id, { manchester: { ...k, rate: Number.isFinite(v) && v > 0 ? v : 0 } }); }} /></label>
        <label class="lg-f"><span>{tr('A 1 is')}</span>
          <select class="input sm" aria-label={tr('Manchester convention')} value={k.convention} onChange={e => updateDecoder(c.id, { manchester: { ...k, convention: (e.target as HTMLSelectElement).value === 'thomas' ? 'thomas' : 'ieee' } })}>
            <option value="ieee">{tr('rising mid-bit (IEEE 802.3)')}</option><option value="thomas">{tr('falling mid-bit (G. E. Thomas)')}</option></select></label>
        <label class="lg-f"><span>{tr('Word')}</span>
          <input class="input sm" style="width:46px" aria-label={tr('Manchester bits per word')} value={String(k.bits)} onChange={e => updateDecoder(c.id, { manchester: { ...k, bits: Math.max(1, Math.min(32, Math.round(num((e.target as HTMLInputElement).value, 8)))) } })} /></label>
        <label class="lg-f"><span>{tr('Order')}</span>
          <select class="input sm" aria-label={tr('Manchester bit order')} value={k.msbFirst ? 'msb' : 'lsb'} onChange={e => updateDecoder(c.id, { manchester: { ...k, msbFirst: (e.target as HTMLSelectElement).value === 'msb' } })}>
            <option value="msb">{tr('MSB first')}</option><option value="lsb">{tr('LSB first')}</option></select></label>
      </>; })()}
      <button class="btn2 sm" aria-label={trf('Remove {kind} decoder', { kind: c.kind })} onClick={() => removeDecoder(c.id)}>{tr('Remove')}</button>
    </div>
  );
}

/* ------------------------------------------------------------ Measure panel */
function MeasurePanel({ traces }: { traces: DigitalTrace[] }) {
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick(n => n + 1), 300); return () => clearInterval(id); }, []);
  const one = traces.filter(t => t.width === 1);
  const sel = measureChan.value && one.some(t => t.name === measureChan.value) ? measureChan.value : one[0]?.name ?? '';
  const trace = one.find(t => t.name === sel);
  const cur = logicCursors.value;
  const inCur = cur.a !== null && cur.b !== null;
  const t0 = inCur ? Math.min(cur.a!, cur.b!) : lastView.start, t1 = inCur ? Math.max(cur.a!, cur.b!) : lastView.end;
  const m = trace ? measureChannel(edgesOf(trace), t0, t1) : null;
  const cell = (k: string, v: string) => <span class="fft-fig"><i>{tr(k)}</i><b>{v}</b></span>;
  const range = (a: number, b: number) => (Number.isFinite(a) && Number.isFinite(b) ? trf('{from} to {to}', { from: eng(a, 's', 3), to: eng(b, 's', 3) }) : '–');
  return (
    <div class="lg-panel col" aria-label={tr('Measurements')}>
      <div class="lg-row">
        <label class="lg-f"><span>{tr('Channel')}</span>
          <select class="input sm" aria-label={tr('Measure channel')} value={sel} onChange={e => { measureChan.value = (e.target as HTMLSelectElement).value; }}>
            {one.map(t => <option key={t.name} value={t.name}>{chanPrefs.value[t.name]?.label || t.name}</option>)}
          </select></label>
        <span class="lg-none">{inCur ? trf('between the cursors, {span}', { span: eng(t1 - t0, 's', 4) }) : tr('in the window shown. Click for cursor A, shift-click for B to measure between them.')}</span>
      </div>
      {!trace ? <div class="lg-none">{tr('No 1-bit channel to measure.')}</div> : !m
        ? <div class="lg-none">{tr('No edges on')} {sel} {tr('in this range.')}</div>
        : <div class="lg-row">
          {cell('Frequency', Number.isFinite(m.freq) ? eng(m.freq, 'Hz', 4) : '–')}
          {cell('Period', Number.isFinite(m.period) ? eng(m.period, 's', 4) : '–')}
          {cell('Period min / max', Number.isFinite(m.periodMin) ? range(m.periodMin, m.periodMax) : '–')}
          {cell('High time', Number.isFinite(m.high) ? eng(m.high, 's', 4) : '–')}
          {cell('Low time', Number.isFinite(m.low) ? eng(m.low, 's', 4) : '–')}
          {cell('Duty', Number.isFinite(m.duty) ? `${(m.duty * 100).toFixed(2)} %` : '–')}
          {cell('Edges', trf('{rises} rising, {falls} falling', { rises: m.rises, falls: m.falls }))}
        </div>}
    </div>
  );
}

/* ------------------------------------------------------------ decoded table */
interface TableRow { a: Ann; text: string }
function DecodedTable({ decs, fmt }: { decs: Decoded[]; fmt: LogicFmt }) {
  const rows: TableRow[] = useMemo(() => decs.flatMap(d => d.anns).sort((x, y) => x.t0 - y.t0 || x.t1 - y.t1).map(a => ({ a, text: annLabel(a, fmt, true) })), [decs, fmt]);
  const uartText = useMemo(() => decs.filter(d => d.cfg.kind === 'uart').map(d => ({ name: d.name, s: d.anns.filter(a => a.kind === 'data' && a.value !== undefined).map(a => (a.value! >= 0x20 && a.value! < 0x7f ? String.fromCharCode(a.value!) : a.value === 10 ? '\n' : a.value === 13 ? '' : '·')).join('') })).filter(u => u.s), [decs]);
  const copy = () => {
    const t = rows.map(r => [eng(r.a.t0, 's', 6), r.a.track, r.a.kind, r.text, r.a.err ?? ''].join('\t')).join('\n');
    navigator.clipboard?.writeText(t).then(() => showToast(trf(rows.length === 1 ? 'Copied {count} decoded row' : 'Copied {count} decoded rows', { count: rows.length })), () => showToast(tr('The clipboard is not available here'), 4000));
  };
  const go = (a: Ann) => { logicCursors.value = { a: a.t0, b: a.t1 > a.t0 ? a.t1 : null }; showSpan(a.t0, Math.max(a.t1, a.t0 + 1e-9)); };
  return (
    <div class="lg-table" aria-label={tr('Decoded frames')}>
      <div class="lg-thead">
        <b>{tr('Decoded')}</b><span class="lg-none">{rows.length} {tr('row')}{rows.length === 1 ? '' : 's'}{tr('. Click a row to move the cursors to it.')}</span>
        <button class="btn2 sm" style="margin-left:auto" disabled={!rows.length} onClick={copy}>{tr('Copy')}</button>
        <button class="btn2 sm" disabled={!rows.length} title={tr('Save the decoded frames as CSV')} onClick={() => saveCsvFile('logic-decoded.csv', annsCsv(rows.map(r => r.a), fmt))}>{tr('Save CSV')}</button>
      </div>
      {uartText.map(u => <div class="lg-text" key={u.name} title={trf('Text received on {name}', { name: u.name })}><i>{u.name}</i><code>{u.s}</code></div>)}
      <div class="lg-tlist">
        {rows.length === 0
          ? <div class="lg-none pad">{tr('Nothing decoded yet. Add a decoder in the Decoders tab and pick its channels.')}</div>
          : <VirtualList items={rows} rowHeight={20} class="lg-tv" label={tr('Decoded frames')} render={r => (
            <div class={'lg-trow' + (r.a.kind === 'error' ? ' err' : '')} onClick={() => go(r.a)}>
              <span class="t">{eng(r.a.t0, 's', 6)}</span><span class="n">{r.a.track}</span><span class="k">{r.a.kind}</span><span class="v">{r.text}</span><span class="e">{r.a.err ?? ''}</span>
            </div>
          )} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ history bar, find, export */
/** Scrub bar over the whole recording, as under the scope when paused, but also while running: drag the band or the dot to
 *  scroll back through the history (the view then holds), type a time to go there, drag to the right end to follow again. */
function HistoryBar() {
  S.time.value; S.digital.value;
  const lv = logicView.value, cur = logicCursors.value;
  const [text, setText] = useState<string | null>(null);
  const first = firstTime(), now = S.time.peek();
  if (!Number.isFinite(first) || !(now > first)) return null;
  const span = lv.span ?? (lastView.span || curSpan()), end = lv.end ?? now;
  const goTo = (t: number) => {
    if (!Number.isFinite(t)) return;
    const c = Math.max(first, Math.min(now, t));
    logicCursors.value = { ...logicCursors.peek(), a: c };
    logicView.value = centreOn(curSpan(), c, first, now);
  };
  return (
    <div class="wave-scrub scope-scrub lg-scrub">
      <label for="logic-goto">{tr('Go to')}</label>
      <input id="logic-goto" class="ws-t" spellcheck={false} placeholder={tr('time, e.g. 65.5m')} title={tr('Type a time and press Enter: the window centres there and cursor A goes there')}
        value={text ?? (cur.a !== null ? eng(cur.a, 's', 5).replace(/\u2060/g, '') : '')}
        onInput={e => setText((e.target as HTMLInputElement).value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { const v = parseEng((e.target as HTMLInputElement).value.replace(/[\u2060\u2009\s]/g, '')); if (Number.isFinite(v)) goTo(v); setText(null); }
          else if (e.key === 'Escape') setText(null);
        }}
        onBlur={() => setText(null)} />
      <span class="ws-end">{eng(first, 's', 4)}</span>
      <ScrubTrack lo={first} hi={now} value={cur.a} label={tr('Scroll through the logic recording')} onChange={goTo} win={[end - span, end]} span={span} />
      <span class="ws-end">{eng(now, 's', 4)}</span>
    </div>
  );
}

function FindBox({ decs, fmt }: { decs: Decoded[]; fmt: LogicFmt }) {
  const q = logicFind.value;
  const hits = searchAnns(decs.flatMap(d => d.anns), q, fmt);
  const go = (dir: 1 | -1) => {
    if (!hits.length) return;
    const ref = logicCursors.peek().a ?? lastView.start;
    const a = hits[nextMatch(hits.map(h => h.t0), ref, dir)];
    logicCursors.value = { a: a.t0, b: a.t1 > a.t0 ? a.t1 : null };
    showSpan(a.t0, Math.max(a.t1, a.t0 + 1e-9));
  };
  return (
    <span class="lg-find">
      <input class="input sm" style="width:110px" aria-label={tr('Find a decoded value')} placeholder={tr('Find 0x41, A, error')} title={tr('Find decoded frames by value (0x41, 65, b101), character or text. Enter: next, Shift+Enter: previous.')}
        value={q} onInput={e => { logicFind.value = (e.target as HTMLInputElement).value; }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { logicFind.value = ''; } }} />
      <button class="chip" aria-label={tr('Previous match')} title={tr('Previous match')} disabled={!hits.length} onClick={() => go(-1)}>‹</button>
      <button class="chip" aria-label={tr('Next match')} title={tr('Next match')} disabled={!hits.length} onClick={() => go(1)}>›</button>
      {q.trim() && <span class="lg-none">{hits.length} {tr('found')}</span>}
    </span>
  );
}

async function saveCsvFile(name: string, text: string) {
  try { const p = await saveUserFile(name, text, { name: 'CSV', extensions: ['csv'] }); if (p) showToast(trf('Saved {path}', { path: p })); }
  catch (e) { showToast(trf('Could not save {name}: {error}', { name, error: (e as Error).message || String(e) }), 6000); }
}
/** Every shown channel's edges (the whole recording) as CSV. */
function exportEdges() {
  const prefs = chanPrefs.peek();
  const chans = allTraces().filter(t => !prefs[t.name]?.hidden).map(t => ({ name: prefs[t.name]?.label || t.name, ...edgesOf(t) }));
  if (!chans.length) { showToast(tr('No channels to save yet')); return; }
  saveCsvFile('logic-channels.csv', edgesCsv(chans));
}

export type { DigitalTrace };
