// Right-click menu of the Analysis plot: the live scope's menu (scope/ScopeMenu.tsx) for a finished run. Same look and
// classes; the entries that only mean something for a scrolling live picture (trigger, hold, faster / slower, clear
// history, scope management) are left out.
import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { SWATCHES } from '@/panels/scope/scope-options';
import type { AnScale } from './view-options';
import { ScaleLimits } from '@/panels/scope/ScaleLimits';
import type { Limits } from '@/panels/scope/scale-limits';
import { t as tr } from '@/i18n';

export interface MenuTrace { name: string; label: string; unit: string; hidden: boolean; colour: string; fft: boolean; /** why FFT is off for this trace */ fftWhy?: string;
  /** a probe of the circuit: whether its value shows on the schematic (undefined: a trace added to the plot only) */ onSchematic?: boolean;
  /** the pane (0-based) it is in, when the plot has panes to move traces between */ pane?: number }

export interface AnalysisMenuProps {
  at: { x: number; y: number }; doc: Document;
  traces: MenuTrace[];
  /** traces taken off the plot with Remove (Restore brings them back) */
  removed: number;
  scale: AnScale; fitY: boolean; limits: Limits; stacked: boolean; split: boolean; overlay: boolean; canOverlay: boolean; stats: boolean; cursors: boolean; zoomed: boolean;
  /** a plot is shown (zoom and export need one) */
  hasData: boolean;
  /** the menu of one trace (right-click on its name in the legend) instead of the plot's */
  only?: string;
  /** the transient plot's panes (n of them; `custom`: arranged by the user, else the automatic layout): adds the pane entries */
  panes?: { n: number; custom: boolean };
  actions: {
    toggleHidden(name: string): void; rename(name: string, to: string): void; setColour(name: string, c: string): void;
    remove(name: string): void; restore(): void; fft(name: string): void;
    setScale(m: AnScale): void; setFitY(on: boolean): void; setLimits(l: Limits): void; setStacked(on: boolean): void; setSplit(on: boolean): void; setOverlay(on: boolean): void; setStats(on: boolean): void; setCursors(on: boolean): void;
    zoom(dir: 1 | -1): void; resetZoom(): void; csv(): void; png(): void;
    toggleOnSchematic(name: string): void;
    /** with `panes` */
    addPane?(): void; autoPanes?(): void; removePane?(k: number): void; moveToPane?(name: string, k: number): void;
  };
  onClose: () => void;
}

export function AnalysisMenu({ at, doc, traces, removed, scale, fitY, limits, stacked, split, overlay, canOverlay, stats, cursors, zoomed, hasData, only, panes, actions: a, onClose }: AnalysisMenuProps) {
  const view = doc.defaultView ?? window;
  const ref = useRef<HTMLDivElement>(null);
  // groups open one at a time, as in the scope's menu; Traces is open at first
  const [open, setOpen] = useState<string>('traces');
  const [renaming, setRenaming] = useState<string | null>(null);

  // close on outside click / Esc; keep the menu inside the window
  useEffect(() => {
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      // a trace's own menu: Delete takes it off the plot (not while renaming it)
      else if (only && e.key === 'Delete' && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); a.remove(only); onClose(); }
    };
    view.addEventListener('mousedown', down, true); view.addEventListener('keydown', key, true);
    return () => { view.removeEventListener('mousedown', down, true); view.removeEventListener('keydown', key, true); };
  }, []);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.right > view.innerWidth - 8) el.style.left = Math.max(8, view.innerWidth - 8 - r.width) + 'px';
    if (r.bottom > view.innerHeight - 8) el.style.top = Math.max(8, view.innerHeight - 8 - r.height) + 'px';
  });

  const act = (f: () => void) => () => { f(); onClose(); };
  const ck = (on: boolean) => <span class="ck">{on ? '✓' : ''}</span>;
  const group = (id: string, label: string, content: () => preact.ComponentChildren) => (
    <>
      <button class="ctx-group" aria-expanded={open === id} onClick={() => setOpen(open === id ? '' : id)}><span class="ck">{open === id ? '▾' : '▸'}</span>{label}<span /></button>
      {open === id && <div class="ctx-sub">{content()}</div>}
    </>
  );

  const one = only ? traces.find(t => t.name === only) : undefined;
  if (one) {
    const t = one;
    return createPortal(
      <div ref={ref} class="drop ctx-menu" role="menu" aria-label={tr('analysis.menu.traceOptions', { name: t.label })} style={{ left: at.x + 'px', top: at.y + 'px' }}>
        <div class="ctx-h">{t.label}</div>
        <button role="menuitem" title={tr('analysis.menu.removePlotTip')} onClick={act(() => a.remove(t.name))}><span />{tr('analysis.menu.removePlot')}<kbd>Del</kbd></button>
        <button role="menuitemcheckbox" aria-checked={t.hidden} onClick={act(() => a.toggleHidden(t.name))}>{ck(t.hidden)}{tr('analysis.menu.hideKeep')}<span /></button>
        {t.onSchematic !== undefined && <button role="menuitemcheckbox" aria-checked={t.onSchematic} onClick={act(() => a.toggleOnSchematic(t.name))}>{ck(t.onSchematic)}{tr('analysis.menu.showSchematic')}<span /></button>}
        {renaming === t.name
          ? <input class="input ctx-rename" aria-label={tr('analysis.menu.newName', { name: t.label })} value={t.label} ref={el => el?.focus()}
              onKeyDown={e => { if (e.key === 'Enter') { a.rename(t.name, (e.currentTarget as HTMLInputElement).value); onClose(); } else if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null); } }} />
          : <button onClick={() => setRenaming(t.name)}><span />{tr('analysis.menu.rename')}<span /></button>}
        <div class="ctx-trace"><span class="ctx-note">{tr('analysis.menu.colour')}</span><span class="ctx-swatches" role="group" aria-label={tr('analysis.menu.colourOf', { name: t.label })}>
          {SWATCHES.map(c => <button key={c} class={'sw' + (t.colour === c ? ' on' : '')} title={c ? tr('analysis.menu.colour') : tr('analysis.menu.defaultColour')} style={{ background: c || 'transparent' }} onClick={() => a.setColour(t.name, c)}>{c ? '' : '×'}</button>)}
        </span></div>
        {canOverlay && !stacked && <button onClick={act(() => a.setOverlay(!overlay))}>{ck(overlay)}{tr('analysis.menu.currentsRight')}<span /></button>}
        <hr />
        {panes && a.moveToPane && <>
          {Array.from({ length: panes.n }, (_, k) => k).filter(k => k !== t.pane).map(k => <button key={k} onClick={act(() => a.moveToPane!(t.name, k))}><span />{tr('analysis.menu.movePane', { n: k + 1 })}<span /></button>)}
          <button onClick={act(() => a.moveToPane!(t.name, panes.n))}><span />{tr('analysis.menu.moveNewPane')}<span /></button>
        </>}
        <button disabled={!t.fft} title={t.fft ? tr('analysis.menu.spectrumOf', { name: t.label }) : t.fftWhy ?? tr('analysis.menu.spectrumNeedsProbe')} onClick={act(() => a.fft(t.name))}><span />{tr('analysis.menu.spectrum')}<span /></button>
      </div>,
      doc.body,
    );
  }

  return createPortal(
    <div ref={ref} class="drop ctx-menu" role="menu" aria-label={tr('analysis.menu.plotOptions')} style={{ left: at.x + 'px', top: at.y + 'px' }}>
      <div class="ctx-h">{tr('analysis.menu.plot')}</div>
      {group('traces', tr('analysis.menu.traces', { count: traces.length }), () => <>
        {traces.length === 0 && <div class="ctx-note">{tr(removed ? 'analysis.menu.allRemoved' : 'analysis.menu.noTraces')}</div>}
        {traces.map(t => (
          <div class="ctx-trace" key={t.name}>
            {renaming === t.name
              ? <input class="input ctx-rename" aria-label={tr('analysis.menu.newName', { name: t.label })} value={t.label} ref={el => el?.focus()}
                  onKeyDown={e => { if (e.key === 'Enter') { a.rename(t.name, (e.currentTarget as HTMLInputElement).value); onClose(); } else if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null); } }} />
              : <button role="menuitemcheckbox" aria-checked={!t.hidden} title={tr(t.hidden ? 'analysis.menu.showTrace' : 'analysis.menu.hideTrace')} onClick={() => a.toggleHidden(t.name)}>{ck(!t.hidden)}<span>{t.label}</span><span /></button>}
            <button class="mini" title={tr('analysis.menu.renameTrace', { name: t.label })} onClick={() => setRenaming(t.name)}>{tr('analysis.menu.rename')}</button>
            <span class="ctx-swatches" role="group" aria-label={tr('analysis.menu.colourOf', { name: t.label })}>
              {SWATCHES.map(c => <button key={c} class={'sw' + (t.colour === c ? ' on' : '')} title={c ? tr('analysis.menu.colour') : tr('analysis.menu.defaultColour')} style={{ background: c || 'transparent' }} onClick={() => a.setColour(t.name, c)}>{c ? '' : '×'}</button>)}
            </span>
            <button class="mini" disabled={!t.fft} title={t.fft ? tr('analysis.menu.spectrumOf', { name: t.label }) : t.fftWhy ?? tr('analysis.menu.spectrumNeedsProbe')} onClick={act(() => a.fft(t.name))}>{tr('FFT')}</button>
            <button class="mini" title={tr('analysis.menu.removeTraceTip', { name: t.label })} onClick={() => a.remove(t.name)}>{tr('analysis.menu.remove')}</button>
          </div>
        ))}
        {removed > 0 && <button onClick={act(a.restore)}><span />{tr('analysis.menu.restoreRemoved', { count: removed })}<span /></button>}
      </>)}
      {group('scale', tr('analysis.menu.scale'), () => <>
        <button onClick={act(() => a.setScale('auto'))}>{ck(scale === 'auto')}{tr('analysis.menu.autoFit')}<span /></button>
        <button onClick={act(() => a.setFitY(!fitY))}>{ck(fitY)}{tr('analysis.menu.fitYZoom')}<span /></button>
        <button onClick={act(() => a.setScale('max'))}>{ck(scale === 'max')}{tr('analysis.menu.maxHold')}<span /></button>
        <button onClick={act(() => a.setScale('fixed'))}>{ck(scale === 'fixed')}{tr('analysis.menu.fixScale')}<span /></button>
        <button onClick={() => a.setScale('manual')}>{ck(scale === 'manual')}{tr('analysis.menu.manualScale')}<span /></button>
        <ScaleLimits units={[...new Set(traces.map(t => t.unit))]} value={limits} onChange={a.setLimits} />
      </>)}
      {group('display', tr('analysis.menu.display'), () => <>
        <button onClick={act(() => a.setStacked(!stacked))}>{ck(stacked)}{tr('analysis.menu.stack')}<span /></button>
        <button onClick={act(() => a.setSplit(!split))} disabled={stacked}>{ck(split)}{tr('analysis.menu.onePerUnit')}<span /></button>
        <button onClick={act(() => a.setOverlay(!overlay))} disabled={!canOverlay || stacked} title={canOverlay ? '' : tr('analysis.menu.needsVoltageCurrent')}>{ck(overlay && canOverlay)}{tr('analysis.menu.currentsRight')}<span /></button>
        <button onClick={act(() => a.setStats(!stats))}>{ck(stats)}{tr('analysis.menu.showStats')}<span /></button>
        <button onClick={act(() => a.setCursors(!cursors))}>{ck(cursors)}{tr('analysis.cursors')}<span /></button>
      </>)}
      {panes && a.addPane && group('panes', panes.custom ? tr('analysis.menu.panesCount', { count: panes.n }) : tr('analysis.menu.panes'), () => <>
        <button onClick={act(a.addPane!)}><span />{tr('analysis.menu.addPane')}<span /></button>
        <button onClick={act(a.autoPanes!)} disabled={!panes.custom}>{ck(!panes.custom)}{tr('analysis.menu.autoPanes')}<span /></button>
        {panes.custom && panes.n > 1 && Array.from({ length: panes.n }, (_, k) => <button key={k} onClick={act(() => a.removePane!(k))}><span />{tr('analysis.menu.removePane', { n: k + 1 })}<span /></button>)}
        <div class="ctx-note">{tr('analysis.menu.dragToPane')}</div>
      </>)}
      {group('zoom', tr('analysis.menu.zoom'), () => <>
        <button onClick={act(() => a.zoom(1))} disabled={!hasData}><span />{tr('analysis.zoomIn')}<span /></button>
        <button onClick={act(() => a.zoom(-1))} disabled={!hasData}><span />{tr('analysis.zoomOut')}<span /></button>
        <button onClick={act(a.resetZoom)} disabled={!hasData}><span />{tr('analysis.menu.resetZoom')}{zoomed ? '' : tr('analysis.menu.notZoomed')}<span /></button>
      </>)}
      <hr />
      <button onClick={act(a.csv)} disabled={!hasData}><span />{zoomed ? tr('analysis.menu.exportCsvZoomed') : tr('analysis.exportCsv')}<span /></button>
      <button onClick={act(a.png)} disabled={!hasData}><span />{tr('analysis.menu.savePng')}<span /></button>
    </div>,
    doc.body,
  );
}
