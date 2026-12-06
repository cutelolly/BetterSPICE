import { computed } from '@preact/signals';
import { badgeDiags, emptySheet } from './CanvasSlot';
import { dt, liveMeanDt, usPerStep, nodeCount, fps, engineName, halted, running } from './adapters';
import { statusStep } from './liveSpeed';
import { runCommand, hotkeyOf, hotkeyParen } from './commands';

/** a command key and what it does, as the user has the key now; nothing when the command has no key */
const keyed = (id: string, what: string) => { const k = hotkeyOf(id); return k ? `${k} ${what}` : ''; };
const joinHints = (parts: string[]) => parts.filter(Boolean).join(' · ');
import { tool, probeMeter } from '@/state/circuit';
import { CATALOG } from '@/editor/symbols/index';
import { isDesktop } from '@/agent/desktop';
import { appInfo, type PspiceInfo } from '@/agent/desktop-shell';
import { lastRunThreads, lastRunKind, threadsLabel, parallelLabel, threadsTip } from '@/state/threads';
import { modelDiags } from '@/state/modelDiags';
import { engineNative } from '@/state/sim';
import { noticeSummary } from '@/panels/library/noticeText';
import { t } from '@/i18n';
import { tr, trf } from '@/i18n/tr';

/** The accurate engine as the backend reports it (desktop: ngspice found or not, from app_info). */
const accurate = computed(() => {
  if (!isDesktop()) return { text: t('shell.builtInEngine'), ok: true, tip: trf('In the browser Simulate{hotkey} runs the built-in engine, ngspice comes with the desktop app', { hotkey: hotkeyParen('sim.simulate') }) };
  const i = appInfo.value as { mode?: string; ngspiceFound?: boolean; ngspice?: string; ngspiceFix?: string; pspice?: PspiceInfo };
  // PSpice: Cadence-encrypted vendor models only (under Wine on Linux); without it those parts use fitted models
  const ps = i.pspice;
  const psText = !ps ? '' : ps.found ? ` · ${t('shell.pspiceFound')}` : ` · ${t('shell.noPspice')}`;
  const psTip = !ps ? '' : ps.found
    ? trf(' PSpice found ({path}{wine}): parts with Cadence-encrypted vendor models run in PSpice.', { path: ps.path ?? 'pspice.exe', wine: ps.via === 'wine' ? trf(', run under Wine {version}', { version: ps.wine ?? '' }).trimEnd() : '' })
    : trf(' PSpice not found: parts with Cadence-encrypted vendor models (badge "Needs PSpice") use their fitted behavioural models (approximate). {steps}', { steps: ps.steps ?? '' }).trimEnd();
  if (i.mode !== 'desktop') return { text: t('shell.checking'), ok: true, tip: tr('Asking the desktop app whether ngspice is installed') };
  if (i.ngspiceFound === false) return { text: t('shell.ngspiceNotFound'), ok: false, tip: trf('{detail}. Circuits with vendor subcircuit models cannot run in Simulate without it. {fix}', { detail: i.ngspice ?? tr('ngspice not found'), fix: i.ngspiceFix ?? tr('Reinstall BetterSPICE, or set BSPICE_NGSPICE to the ngspice library or its folder.') }) };
  return { text: `${i.ngspice?.replace(/^ngspice-?/i, 'ngspice ') ?? 'ngspice'} ${t('shell.ngspiceReady')}${psText}`, ok: true, tip: trf('Simulate{hotkey} runs ngspice for circuits with vendor models.{pspice}', { hotkey: hotkeyParen('sim.simulate'), pspice: psTip }) };
});

/** What the active placing / drawing tool does and how to leave it (null for the select tool). */
const toolHint = computed<string | null>(() => {
  const t = tool.value;
  switch (t.kind) {
    case 'select': return null;
    case 'place': {
      const rotate = hotkeyOf('edit.rotate')
        ? trf('its key or {key} rotate', { key: hotkeyOf('edit.rotate') })
        : tr('its key rotates');
      const hints = joinHints([tr('click to drop'), rotate, keyed('edit.mirror', tr('mirror')), tr("another part's key switches"), tr('Esc stops')]);
      return trf('Placing {part}: {hints}', { part: tr(t.label || CATALOG[t.type]?.name || t.type), hints });
    }
    case 'wire': return tr('Wire: click to start, click to bend or end · double-click ends · Esc stops');
    case 'pick': return trf('{prompt} · Esc cancels', { prompt: tr(t.prompt) });
    case 'bus': return tr('Bus: click to start, click to bend or end · Esc stops');
    case 'busEntry': return tr('Bus entry: click a member wire end next to the bus · Esc stops');
    case 'probe': return probeMeter.value
      ? tr('Meter probe: click a net for its voltage, a two-pin part for its current. Its value shows on the schematic · Esc stops')
      : tr('Probe: click a net for its voltage, a two-pin part for its current · Esc stops');
    case 'label': return t.name
      ? trf('Net label {name}: click a point to place · Esc stops', { name: t.name })
      : tr('Net label: click a point, then type the name · Esc stops');
    case 'power': return trf('Power flag {net}: click a point to place · Esc stops', { net: t.net });
    case 'global': return tr('Global label: click a point, then type the name · Esc stops');
    case 'port': return tr('Sheet port: click a point, then type the name · Esc stops');
    case 'graphic': return t.g === 'text'
      ? tr('Text: click where the note goes, then type · Esc stops')
      : trf('{shape}: drag to draw · Esc stops', { shape: tr(t.g[0].toUpperCase() + t.g.slice(1)) });
    default: return null;
  }
});

/** Parts of the open sheet whose model is retired, or has no live-view fit (so the live view runs a generic device). */
const modelNote = computed(() => noticeSummary(modelDiags.value));

const errs = computed(() => badgeDiags.value.filter(d => d.severity === 'error').length);
const warns = computed(() => badgeDiags.value.filter(d => d.severity !== 'error').length);

export function StatusBar() {
  return (
    <footer class={'status' + (toolHint.value ? ' tooling' : '')}>
      <span title={tr('Live engine: real MNA, Newton, companion models')}>{t('shell.engine')} <b>{t('shell.liveMna')} · {emptySheet.value ? t('shell.idle') : engineName.value === 'wasm' ? (engineNative.value ? 'native' : 'WASM') : 'JS'}{emptySheet.value ? '' : halted.value ? ` · ${t('shell.halted')}` : running.value ? ` · ${t('shell.running')}` : ` · ${t('shell.paused')}`}</b></span>
      <span title={accurate.value.tip} class={accurate.value.ok ? undefined : 'warn'}>{t('shell.accurateEngine')} <b>{accurate.value.text}</b></span>
      {modelNote.value.generic.length > 0 && <span class="warn" title={trf('The live view has no fitted values for the vendor model of {parts}, so it runs a generic device there; {simulate}. Open Diagnostics for each part.', { parts: modelNote.value.generic.join(', '), simulate: isDesktop() ? tr('Simulate (F5) runs the vendor model') : tr('in the browser Simulate (F5) does too, the desktop app runs the vendor model') })}>{tr('Live view')} <b>{trf('generic model: {parts}', { parts: modelNote.value.generic.join(', ') })}</b></span>}
      {modelNote.value.retired.length > 0 && <span class="warn" title={trf('The catalog model of {parts} was retired because it does not run, so Simulate cannot load it. Open Diagnostics for the reason.', { parts: modelNote.value.retired.join(', ') })}>{tr('Retired model')} <b>{modelNote.value.retired.join(', ')}</b></span>}
      <span class="opt" title={tr(statusStep(dt.value, running.value ? liveMeanDt.value : 0).title)}>{t('shell.step')} <b>{statusStep(dt.value, running.value ? liveMeanDt.value : 0).text}</b></span><span class="opt">{t('shell.cost')} <b>{usPerStep.value && !emptySheet.value ? usPerStep.value.toFixed(1) + ` ${t('shell.threadUnit')}` : '–'}</b></span>
      <span class="opt">{t('shell.nodes')} <b>{nodeCount.value}</b></span>
      <span class="opt opt-wide" title={threadsTip()}>
        {lastRunThreads.value != null && <>{threadsLabel(lastRunThreads.value, lastRunKind.value).lead} <b>{threadsLabel(lastRunThreads.value, lastRunKind.value).count}</b> {threadsLabel(lastRunThreads.value, lastRunKind.value).note && `${threadsLabel(lastRunThreads.value, lastRunKind.value).note} `}· </>}
        {parallelLabel().lead} <b>{parallelLabel().count}</b></span>
      {/* paused, the canvas only redraws on demand: a frame count then reads as "2 fps", which looks broken; an empty
          sheet said "Engine … idle" beside "Render 66 fps" and the last circuit's step cost */}
      <span class="opt">{t('shell.render')} <b>{fps.value && running.value && !emptySheet.value ? `${fps.value} ${t('shell.fps')}` : '–'}</b></span>
      <button class="diag" title={t('shell.showDiagnostics')} onClick={() => runCommand('view.diagnostics')}>
        {t('shell.diagnostics')}
        {errs.value > 0 && <span class="count" aria-label={t('shell.errorsCount', { count: errs.value })}>{errs.value}</span>}
        {warns.value > 0 && <span class="count warn" aria-label={t('shell.warningsCount', { count: warns.value })}>{warns.value}</span>}
        {errs.value + warns.value === 0 && <b>{t('common.none')}</b>}
      </button>
      <span class="grow" />
      {toolHint.value ? <span class="hint-keys tool-on" role="status">{toolHint.value}</span>
        : <span class="hint-keys">{joinHints([keyed('sim.toggle', t('shell.run')), keyed('sim.step', t('shell.step')), ['place.res', 'place.cap', 'place.ind', 'place.diode'].map(i => hotkeyOf(i)).filter(Boolean).join(' ') + ` ${t('common.place')}`, keyed('palette', t('shell.everything')), keyed('examples.open', t('shell.examples'))])}</span>}
      <button class="f1-hint" title={t('shell.f1GuideTip')} onClick={() => runCommand('help.guide')}><kbd>F1</kbd> {t('shell.help')}</button>
    </footer>
  );
}
