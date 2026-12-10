// 555 timer, Advanced view: design from a target with the exact model, tolerance and drift, chip limits and output, and
// the placed check. Look and layout of the design mockup
import { useEffect, useMemo } from 'preact/hooks';
import type { AdvViewProps } from '../../types';
import type { Op } from '../../../editor/docops';
import { AdvShell, Card, Group, F2, F3, Sub, Pills, Tiles, Checks, StateWord, Spec, Warn, Note, Table, Legend, Plot, Acts, Btn, HeadPills, type Tile } from '../kit';
import { Budget, VerifyTable, binder, rows } from '../timing/parts';
import { eng, pct, sp, range, DIEL, stdVolt, fin } from '../timing/common';
import { histogram } from '../plot';
import { chipLoad, CHIPS, at555, m555, env555, simple555, solve555, wave555, type Solved555 } from './model';
import { place555, open555, tolOps555, tolOpen555 } from './place';
import { tr, trf } from '@/i18n/tr';

function Waves({ solved, full }: { solved: Solved555; full: boolean }) {
  const waveform = useMemo(() => wave555(solved), [solved]);
  const supplyVoltage = solved.s.sup.vnom, timingResult = solved.N;
  if (solved.mono) {
    const timeScale = waveform.span > 2 ? 1 : waveform.span > 2e-3 ? 1e3 : 1e6, timeUnit = timeScale === 1 ? 's' : timeScale === 1e3 ? 'ms' : 'µs';
    const scaleTime = (seriesPoints: [number, number][]) => seriesPoints.map(point => [point[0] * timeScale, point[1]] as [number, number]);
    return <><Legend items={[['#FF6B00', 'Output'], ['#3B82F6', 'Capacitor'], ['#888', 'Trigger', true]]} />
      <Plot fill={full} o={{ h: full ? 200 : 230, series: [{ pts: scaleTime(waveform.trg), c: '#888', dash: '4 3', w: 1.3 }, { pts: scaleTime(waveform.out), c: '#FF6B00' }, { pts: scaleTime(waveform.cap), c: '#3B82F6' }], xl: trf("time ({p0})", { p0: timeUnit }), yl: 'V', fx: value => String(+value.toPrecision(3)), fy: value => value.toFixed(1), yr: [-0.2, supplyVoltage * 1.12],
        hl: [{ y: timingResult.Vth, c: '#888', t: trf("2/3 Vcc {p0}", { p0: eng(timingResult.Vth, 'V') }) }], vl: [{ x: waveform.marks.pulse * timeScale, c: '#22C55E', t: trf("pulse {p0}", { p0: eng(timingResult.tw, 's') }) }] }} /></>;
  }
  const periodSeconds = timingResult.T, timeScale = periodSeconds > 2 ? 1 : periodSeconds > 2e-3 ? 1e3 : periodSeconds > 2e-6 ? 1e6 : 1e9, timeUnit = ({ 1: 's', 1e3: 'ms', 1e6: 'µs', 1e9: 'ns' } as Record<number, string>)[timeScale];
  const scaleTime = (seriesPoints: [number, number][]) => seriesPoints.map(point => [point[0] * timeScale, point[1]] as [number, number]);
  return <><Legend items={[['#FF6B00', 'Output'], ['#3B82F6', 'Capacitor'], ['#888', 'thresholds', true]]} />
    <Plot fill={full} o={{ h: full ? 200 : 230, series: [{ pts: scaleTime(waveform.out), c: '#FF6B00' }, { pts: scaleTime(waveform.cap), c: '#3B82F6' }], xl: trf("time ({p0})", { p0: timeUnit }), yl: 'V', fx: value => String(+value.toPrecision(3)), fy: value => value.toFixed(1), yr: [-0.2, supplyVoltage * 1.12],
      hl: [{ y: timingResult.Vth, c: '#888', t: eng(timingResult.Vth, 'V') }, { y: timingResult.Vtl, c: '#888', t: eng(timingResult.Vtl, 'V') }],
      vl: [{ x: timingResult.tH * timeScale, c: '#22C55E', t: trf("high {p0}", { p0: eng(timingResult.tH, 's') }) }, { x: periodSeconds * timeScale, c: '#22C55E', t: trf("low {p0}", { p0: eng(timingResult.tL, 's') }), dy: 14 }] }} /></>;
}
function Hist({ solved, full }: { solved: Solved555; full: boolean }) {
  const monteCarloResults = solved.mc as number[], lowerError = Math.min(monteCarloResults[0], solved.qmin / solved.N.q - 1), upperError = Math.max(monteCarloResults[monteCarloResults.length - 1], solved.qmax / solved.N.q - 1), accuracyPercent = solved.s.t.acc;
  const bins = useMemo(() => histogram(monteCarloResults, 31, lowerError, upperError), [monteCarloResults, lowerError, upperError]);
  const bars = bins.map(bin => ({ x0: bin.x0 * 100, x1: bin.x1 * 100, y: bin.y / monteCarloResults.length * 100, c: '#3B82F6' }));
  return <><Legend items={[['#3B82F6', `Monte Carlo, ${monteCarloResults.length} boards (nominal T, Vcc)`], ['#EF4444', 'worst case, all corners', true], ['#22C55E', `accuracy ±${accuracyPercent} %`]]} />
    <Plot fill={full} o={{ h: full ? 190 : 230, series: [{ pts: [[lowerError * 100, 0], [upperError * 100, 0]], c: 'transparent' }], bars, yr: [0, Math.max(...bars.map(bar => bar.y), 1e-9) * 1.15], xr: [Math.min(lowerError * 100, -accuracyPercent) * 1.08, Math.max(upperError * 100, accuracyPercent) * 1.08], y0fix: 0,
      xl: trf("{p0} error (%)", { p0: tr(solved.mono ? 'pulse width' : 'frequency') }), yl: '% of boards', fx: value => value.toFixed(1), fy: value => value.toFixed(1), bands: [{ x0: -accuracyPercent, x1: accuracyPercent, c: '#22C55E', op: 0.07 }],
      vl: [{ x: (solved.qmin / solved.N.q - 1) * 100, c: '#EF4444', t: sp(solved.qmin / solved.N.q - 1, 1) }, { x: (solved.qmax / solved.N.q - 1) * 100, c: '#EF4444', t: sp(solved.qmax / solved.N.q - 1, 1), dy: 14 }] }} /></>;
}
function VsSupply({ solved, full }: { solved: Solved555; full: boolean }) {
  const state = solved.s, chipSpec = solved.ch, nominalQuantity = solved.N.q;
  const seriesData = useMemo(() => {
    const supplyVoltages = range(chipSpec.vmin, chipSpec.vmax, 60), selected: [number, number][] = [], alternate: [number, number][] = [], lowerBand: [number, number][] = [], upperBand: [number, number][] = [];
    for (const supplyVoltage of supplyVoltages) {
      const modelResult = at555(state, solved.P, { vcc: supplyVoltage }); selected.push([supplyVoltage, modelResult.stuck ? NaN : (modelResult.q / nominalQuantity - 1) * 100]);
      if (!solved.mono) { const alternateParameters = { ...solved.P, diode: !solved.diode }, alternateResult = m555(alternateParameters, env555(state, { vcc: supplyVoltage })), nominalResult = m555(alternateParameters, env555(state)); alternate.push([supplyVoltage, alternateResult.stuck || nominalResult.stuck ? NaN : (alternateResult.f / nominalResult.f - 1) * 100]); }
      const supplyError = state.chip.sv * Math.abs(supplyVoltage - state.sup.vnom); lowerBand.push([supplyVoltage, -supplyError]); upperBand.push([supplyVoltage, supplyError]);
    }
    return { selected, alternate, lowerBand, upperBand };
  }, [solved]);
  return <><Legend items={[['#FF6B00', solved.mono ? 'selected' : solved.diode ? 'diode across RB (selected)' : 'RA + RB (selected)'], ...(solved.mono ? [] : [['#3B82F6', solved.diode ? 'RA + RB' : 'diode across RB', true] as [string, string, boolean]]), ['#888', `chip spec ±${state.chip.sv} %/V`]]} />
    <Plot fill={full} o={{ h: full ? 190 : 230, series: [{ pts: seriesData.selected, c: '#FF6B00' }, ...(solved.mono ? [] : [{ pts: seriesData.alternate, c: '#3B82F6', dash: '5 4', w: 1.5 }])], fills: [{ lo: seriesData.lowerBand, hi: seriesData.upperBand, c: '#888', op: 0.13 }], xl: 'supply (V)', yl: trf("{p0} change (%)", { p0: tr(solved.mono ? 'width' : 'f') }), fx: value => String(+value.toPrecision(3)), fy: value => value.toFixed(1), bands: [{ x0: state.sup.vmin, x1: state.sup.vmax, c: '#22C55E' }] }} /></>;
}
function VsTemp({ solved, full }: { solved: Solved555; full: boolean }) {
  const state = solved.s, nominalQuantity = solved.N.q;
  const seriesData = useMemo(() => {
    const selected: [number, number][] = [], lowerBand: [number, number][] = [], upperBand: [number, number][] = [];
    for (const temperature of range(-40, 125, 66)) { const modelResult = at555(state, solved.P, { T: temperature }), temperatureError = (modelResult.q / nominalQuantity - 1) * 100; selected.push([temperature, temperatureError]); const chipDeviation = state.chip.tc * 1e-4 * Math.abs(temperature - 25); lowerBand.push([temperature, temperatureError - chipDeviation]); upperBand.push([temperature, temperatureError + chipDeviation]); }
    return { selected, lowerBand, upperBand };
  }, [solved]);
  return <><Legend items={[['#FF6B00', `parts (${DIEL[state.p.diel].name}, R ${state.p.rtc} ppm/°C${solved.diode ? ', diode' : ''})`], ['#888', `plus chip ±${state.chip.tc} ppm/°C`]]} />
    <Plot fill={full} o={{ h: full ? 190 : 230, series: [{ pts: seriesData.selected, c: '#FF6B00' }], fills: [{ lo: seriesData.lowerBand, hi: seriesData.upperBand, c: '#888', op: 0.13 }], xl: 'temperature (°C)', yl: trf("{p0} change (%)", { p0: tr(solved.mono ? 'width' : 'f') }), fx: value => value.toFixed(0), fy: value => value.toFixed(1), bands: [{ x0: state.sup.tmin, x1: state.sup.tmax, c: '#22C55E' }] }} /></>;
}
function FormulaErr({ solved, full, wide }: { solved: Solved555; full: boolean; wide?: boolean }) {
  const state = solved.s;
  const points = useMemo(() => {
    const outputPoints: [number, number][] = [];
    for (const capacitance of range(10e-12, 100e-6, 70, true)) { const electricalParameters = { ...solved.P, c: capacitance }, modelResult = m555(electricalParameters, env555(state)); if (modelResult.stuck) continue; const simpleResult = simple555(electricalParameters, state.sup.vnom, state.p.vd); outputPoints.push([solved.mono ? modelResult.tw : modelResult.f, (simpleResult.q / modelResult.q - 1) * 100]); }
    return outputPoints;
  }, [solved]);
  if (!points.length) return <Note>{tr('Nothing to plot for these values.')}</Note>;
  const xValues = points.map(point => point[0]);
  return <><Legend items={[['#FF6B00', `${solved.mono ? '1.1 R C' : '0.693 R C'} against the model, RA and RB fixed, C swept`]]} />
    <Plot fill={full} o={{ w: wide ? 1000 : 520, h: full ? 190 : wide ? 260 : 230, logx: true, series: [{ pts: points, c: '#FF6B00' }], xr: [Math.min(...xValues), Math.max(...xValues)], yr: [Math.max(-30, Math.min(-2, ...points.map(point => point[1])) * 1.1), Math.min(30, Math.max(2, ...points.map(point => point[1])) * 1.1)],
      xl: solved.mono ? 'pulse width' : 'frequency', yl: 'formula error (%)', fx: value => eng(value, solved.mono ? 's' : 'Hz', 2), fy: value => value.toFixed(0), hbands: [{ y0: -1, y1: 1, c: '#22C55E' }],
      vl: [{ x: solved.N.q, c: '#22C55E', t: 'selected' }, ...(solved.mono ? [] : [{ x: state.chip.fmax, c: '#EF4444', t: trf("{p0} limit", { p0: solved.ch.name }), dy: 14 }])] }} /></>;
}

export default function View(props: AdvViewProps) {
  const { a: state, set: updateState, full, ctx: context, place: placeCircuit, Head: HeadComponent } = props;
  const solved = useMemo(() => solve555(state), [JSON.stringify(state)]);
  const field = binder(state, updateState);
  const isMonostable = state.head.mode === 'mono', targetDesign = state.head.how === 'target', starredParameters = CHIPS[state.head.chip].star;
  const parameterStar = (parameterKey: string) => (starredParameters.includes(parameterKey) ? ' *' : '');
  // the capacitor the design picked is the shared C
  useEffect(() => { if (!solved.dead || true) { const selectedCapacitance = solved.cUsed; if (targetDesign && state.t.cm === 'auto' && isFinite(selectedCapacitance) && Math.abs(selectedCapacitance / state.p.c - 1) > 1e-9) updateState({ 'p.c': selectedCapacitance }); } }, [solved.cUsed, targetDesign, state.t.cm]);
  const chipPatch = (patch: any) => { const patchedState = { ...state, head: { ...state.head, ...patch.head }, chip: { ...state.chip }, p: { ...state.p, ...patch.p } }; chipLoad(patchedState); return { ...patch, chip: patchedState.chip, p: patchedState.p }; };
  const pickField = (path: string) => (value: string) => updateState({ [path]: value });

  const headRight = <HeadPills groups={[
    { label: 'Mode', value: state.head.mode, options: [['astable', 'Astable'], ['mono', 'Monostable']], onChange: value => updateState(chipPatch({ head: { mode: value }, ...(value === 'mono' ? { p: { c: 100e-9 } } : {}) })) },
    { label: 'Chip', value: state.head.chip, options: [['ne555', 'NE555'], ['tlc555', 'TLC555'], ['lmc555', 'LMC555'], ['icm7555', 'ICM7555']], onChange: value => updateState(chipPatch({ head: { chip: value } })) },
    ...(isMonostable ? [] : [{ label: 'Duty network', value: state.head.net, options: [['plain', 'RA + RB'], ['diode', 'Diode across RB']] as [string, string][], onChange: pickField('head.net') }]),
  ]} />;

  const groups = {
    tgt: <Group key="tgt" title={tr('Target')}>
      <Pills value={state.head.how} options={[['target', 'Design'], ['check', 'Check parts']]} onChange={pickField('head.how')} />
      <div class="adv-tm-pad" />
      {isMonostable ? <F2>{field('t.width', 'Pulse width', 'ms', 1e-3)}{field('t.acc', 'Accuracy', '±%')}</F2> : <F3>{field('t.f', 'Frequency', 'Hz')}{field('t.duty', 'Duty', '%')}{field('t.acc', 'Accuracy', '±%')}</F3>}
      {targetDesign && <><Sub>{tr('Timing capacitor')}</Sub><Pills small value={state.t.cm} options={[['auto', 'Auto (E6)'], ['fixed', 'Manual']]} onChange={pickField('t.cm')} /></>}
      {targetDesign && solved.des.ok !== false && <Note>{tr('Exact values:')} {isMonostable ? `R ${eng(solved.des.r, 'Ω')}` : trf("RA {p0}, RB {p1}", { p0: eng(solved.des.ra, 'Ω'), p1: eng(solved.des.rb, 'Ω') })}{tr('. Rounded to')} {state.p.ser}.</Note>}
    </Group>,
    parts: <Group key="parts" title={tr('Timing parts')}>
      <F3>
        {isMonostable ? field('p.r', 'R', 'kΩ', 1e3, targetDesign ? { solved: true, show: fin(solved.P.r) } : {}) : <>{field('p.ra', 'RA', 'kΩ', 1e3, targetDesign ? { solved: true, show: fin(solved.P.ra) } : {})}{field('p.rb', 'RB', 'kΩ', 1e3, targetDesign ? { solved: true, show: fin(solved.P.rb) } : {})}</>}
        {field('p.c', 'C', 'nF', 1e-9, targetDesign && state.t.cm === 'auto' ? { solved: true, show: fin(solved.P.c) } : {})}
      </F3>
      <div class="adv-tm-pad" /><F3>{field('p.rtol', 'R tol.', '±%')}{field('p.rtc', 'R tempco', 'ppm')}{field('p.ctol', 'C tol.', '±%')}</F3>
      <Sub>{tr('Resistor series')}</Sub><Pills small value={state.p.ser} options={[['E24', 'E24'], ['E96', 'E96']]} onChange={pickField('p.ser')} />
      <Sub>{tr('Capacitor')}</Sub>
      <Pills small value={state.p.diel} options={[['c0g', 'C0G'], ['film', 'Film'], ['x7r', 'X7R'], ['elec', 'Electrolytic']]} onChange={value => updateState(chipPatch({ p: { diel: value, ctol: value === 'elec' ? 20 : value === 'x7r' ? 10 : 5 } }))} />
      {state.p.diel === 'elec' && <><div class="adv-tm-pad" /><F2>{field('p.leak', 'Leakage (spec max)', 'µA')}</F2></>}
      {solved.diode && <><div class="adv-tm-pad" /><F2>{field('p.vd', 'Diode drop', 'V')}{field('p.vdtc', 'Drop tempco', 'mV/°C', 1e-3)}</F2></>}
    </Group>,
    sup: <Group key="sup" title={tr('Supply and temperature')}><F3>{field('sup.vmin', 'Vcc min', 'V')}{field('sup.vnom', 'Nominal', 'V')}{field('sup.vmax', 'Max', 'V')}{field('sup.tmin', 'T min', '°C')}{field('sup.tnom', 'Nominal', '°C')}{field('sup.tmax', 'T max', '°C')}</F3></Group>,
    chip: <Group key="chip" title={trf("Chip: {p0} ({p1})", { p0: solved.ch.name, p1: solved.ch.tech })}>
      <F2>{field('chip.ith', 'Threshold current max', 'nA', 1e-9)}{field('chip.ron', 'Discharge Ron' + parameterStar('ron'), 'Ω')}{field('chip.td', 'Propagation delay' + parameterStar('td'), 'ns', 1e-9)}{field('chip.err', `Timing error ${solved.ch.errKind}` + parameterStar('err'), '±%')}{field('chip.tc', 'Drift' + parameterStar('tc'), 'ppm/°C')}{field('chip.sv', 'Supply sens.' + parameterStar('sv'), '%/V')}{field('chip.fmax', 'Max frequency', 'kHz', 1e3)}{field('chip.theta', 'θJA', '°C/W')}</F2>
      <Note>{tr('Values from the')} {solved.ch.name} {tr('datasheet, editable. * Not in the datasheet: assumed value.')}</Note>
    </Group>,
    out: <Group key="out" title={tr('Output and load')}><F2>{field('out.iload', 'Load current (high)', 'mA', 1e-3)}{field('out.vohMin', 'VOH min', 'V')}{isMonostable && <>{field('out.trigW', 'Trigger pulse', 'µs', 1e-6)}{field('out.trigP', 'Trigger period', 'ms', 1e-3)}</>}{solved.ch.tech !== 'bipolar' && field('chip.roh', 'Output R (high)' + parameterStar('roh'), 'Ω')}</F2></Group>,
  };
  const order: Record<string, (keyof typeof groups)[]> = { design: ['tgt', 'parts'], accuracy: ['parts', 'sup'], chip: ['chip', 'out', 'sup'], verify: ['tgt', 'parts'] };
  const tab = (['design', 'accuracy', 'chip', 'verify'].includes(state.tab) ? state.tab : 'design') as string;
  const inputs = full ? <>{groups.tgt}{groups.parts}{groups.sup}{groups.chip}{groups.out}</> : <>{order[tab].map(groupKey => groups[groupKey])}</>;

  const dead = solved.dead;
  const timingResult = solved.N;
  const tiles = (): Tile[] => dead ? [] : solved.mono ? [
    { k: 'Pulse width', v: eng(timingResult.tw, 's'), s: 'exact, with the delay', accent: true }, { k: '1.1 R C', v: eng(solved.qS, 's'), s: trf("{p0} from exact", { p0: sp(solved.simpleErr, 2) }) },
    { k: 'Worst case', v: `${sp(solved.qmin / timingResult.q - 1, 1).replace(' %', '')} / ${sp(solved.qmax / timingResult.q - 1, 1)}`, s: trf("{p0} to {p1}", { p0: eng(solved.qmin, 's'), p1: eng(solved.qmax, 's') }) }, { k: 'Spread, 99.7 %', v: `±${(solved.mcSig * 300).toFixed(1)} %`, s: 'Monte Carlo, nominal T' },
    { k: 'Recovery', v: eng(solved.recovery, 's'), s: 'C discharged by the switch' }, { k: 'Max trigger rate', v: eng(1 / (timingResult.tw + solved.recovery), 'Hz'), s: 'one pulse each' },
    { k: 'Supply I', v: eng(solved.isup, 'A'), s: trf("{p0} + load", { p0: solved.ch.name }) }, { k: 'R max', v: eng(solved.rmax, 'Ω'), s: 'threshold current' },
  ] : [
    { k: 'Frequency', v: eng(timingResult.f, 'Hz'), s: 'exact: delays, Ron' + (solved.diode ? ', Vd' : ''), accent: true }, { k: 'Duty', v: pct(timingResult.duty), s: trf("high {p0}, low {p1}", { p0: eng(timingResult.tH, 's'), p1: eng(timingResult.tL, 's') }) },
    { k: '0.693 R C', v: eng(solved.qS, 'Hz'), s: trf("{p0} from exact", { p0: sp(solved.simpleErr, 2) }) }, { k: 'Worst case', v: `${sp(solved.qmin / timingResult.q - 1, 1).replace(' %', '')} / ${sp(solved.qmax / timingResult.q - 1, 1)}`, s: trf("{p0} to {p1}", { p0: eng(solved.qmin, 'Hz'), p1: eng(solved.qmax, 'Hz') }) },
    { k: 'Spread, 99.7 %', v: `±${(solved.mcSig * 300).toFixed(1)} %`, s: 'Monte Carlo, nominal T, Vcc' }, { k: 'Duty range', v: `${(solved.dmin * 100).toFixed(1)}–${pct(solved.dmax)}`, s: 'all corners' },
    { k: 'Supply I', v: eng(solved.isup, 'A'), s: trf("{p0}, RA, load", { p0: solved.ch.name }) }, { k: 'RA + RB max', v: eng(solved.rmax, 'Ω'), s: trf("threshold current {p0}", { p0: eng(state.chip.ith, 'A') }) },
  ];
  const Corners = () => {
    const temperatures = [state.sup.tmin, state.sup.tnom, state.sup.tmax], supplyVoltages = [state.sup.vmin, state.sup.vnom, state.sup.vmax];
    return <><Table head={[solved.mono ? 'Width, nominal parts' : 'f and duty, nominal parts', ...supplyVoltages.map(supplyVoltage => `Vcc ${eng(supplyVoltage, 'V')}`)]} left={[0]} hl={1}
      rows={temperatures.map(temperature => [`${temperature} °C`, ...supplyVoltages.map(supplyVoltage => { const cornerResult = at555(solved.s, solved.P, { T: temperature, vcc: supplyVoltage }); return cornerResult.stuck ? '–' : solved.mono ? eng(cornerResult.q, 's') : <>{eng(cornerResult.q, 'Hz')}<span class="adv-tm-mut">{(cornerResult.duty * 100).toFixed(1)} %</span></>; })])} />
      <Note>{tr('Nominal part values, typical chip timing. The part spread is in the error budget.')}</Note></>;
  };
  const Parts = () => {
    const electricalParameters = solved.P, resistorSeries = state.p.ser, isCmos = solved.ch.tech !== 'bipolar', capacitorVoltageRating = stdVolt(2 * state.sup.vmax);
    const technologyNote = !isCmos && (timingResult.f > 100e3 || solved.rsum > solved.rmax || state.sup.vmin < 4.5) ? <span class="warn adv-tm-gap">{tr('use a CMOS part')}</span> : <span class="adv-tm-gap">{isCmos ? '(pA pin currents, µA supply)' : '(strong output, 4.5 V up)'}</span>;
    const targetRows = solved.mono ? [['Pulse width', eng(state.t.width, 's'), eng(timingResult.tw, 's'), sp(timingResult.tw / state.t.width - 1, 2)]] : [['Frequency', eng(state.t.f, 'Hz'), eng(timingResult.f, 'Hz'), sp(timingResult.f / state.t.f - 1, 2)], ['Duty', `${state.t.duty} %`, pct(timingResult.duty), `${(timingResult.duty * 100 - state.t.duty).toFixed(2)} pt`]];
    return <>
      <Spec rows={[
        { k: 'Timer', v: <><b>{solved.ch.name}</b>{technologyNote}</> },
        ...(solved.mono ? [{ k: 'R', v: <><b>{eng(electricalParameters.r, 'Ω')}</b> {resistorSeries} ±{state.p.rtol} %, {state.p.rtc} {tr('ppm/°C')}</> }] : [
          { k: 'RA', v: <><b>{eng(electricalParameters.ra, 'Ω')}</b> {resistorSeries} ±{state.p.rtol} %, {state.p.rtc} {tr('ppm/°C')}</> },
          { k: 'Power while discharging', v: `${eng(state.sup.vmax ** 2 / electricalParameters.ra * (1 - timingResult.duty), 'W')} average`, sub: true },
          { k: 'RB', v: <><b>{eng(electricalParameters.rb, 'Ω')}</b> {resistorSeries} ±{state.p.rtol} %</> }]),
        { k: 'Timing C', v: <><b>{eng(electricalParameters.c, 'F')}</b> {state.p.diel === 'x7r' || state.p.diel === 'elec' ? <span class="warn">{DIEL[state.p.diel].name}</span> : electricalParameters.c <= 10e-9 ? 'C0G' : DIEL[state.p.diel].name} ±{state.p.ctol} %, ≥ <b>{capacitorVoltageRating} {tr('V')}</b></> },
        ...(solved.diode ? [{ k: 'Diode across RB', v: <><b>{tr('1N4148')}</b>{tr('-class, or a Schottky (smaller drop, less drift)')}</> }] : []),
        { k: 'CONT pin', v: <><b>{tr('10 nF')}</b> {tr('to ground')}</> },
        { k: 'Supply decoupling', v: <><b>{tr('100 nF')}</b> {tr('at the pins')}{isCmos ? '' : <> + <b>{tr('10 µF')}</b> {tr('(output edge current spikes)')}</>}</> },
      ]} />
      {state.head.how === 'target' && <div class="adv-tm-pad"><Table head={[`${resistorSeries} values`, 'Target', 'Result', 'Error']} left={[0]} rows={targetRows} /></div>}
    </>;
  };
  const apply = (): Op[] => {
    const selectedResistors = context.selection.filter(part => part.type === 'res').sort((left, right) => left.id.localeCompare(right.id)), selectedCapacitors = context.selection.filter(part => part.type === 'cap').sort((left, right) => left.id.localeCompare(right.id)), operations: Op[] = [];
    if (solved.mono) { if (selectedResistors[0]) operations.push({ op: 'set', id: selectedResistors[0].id, key: 'r', value: solved.P.r }); } else { if (selectedResistors[0]) operations.push({ op: 'set', id: selectedResistors[0].id, key: 'r', value: solved.P.ra }); if (selectedResistors[1]) operations.push({ op: 'set', id: selectedResistors[1].id, key: 'r', value: solved.P.rb }); }
    if (selectedCapacitors[0]) operations.push({ op: 'set', id: selectedCapacitors[0].id, key: 'c', value: solved.P.c });
    return operations;
  };
  const hasSelection = context.selection.some(part => part.type === 'res' || part.type === 'cap');
  const acts = <Acts>
      <Btn pri onClick={() => placeCircuit('Place circuit and run transient', placementContext => place555(solved, placementContext, false), open555(solved))}>{tr('Place circuit and run transient')}</Btn>
      <Btn onClick={() => placeCircuit('Place circuit and run tolerance analysis', placementContext => tolOps555(solved, placementContext), tolOpen555(solved))}>{tr('Run tolerance analysis')}</Btn>
      <Btn disabled={!hasSelection} onClick={() => placeCircuit('Apply to selected R and C', () => apply())}>{tr('Apply to selected R and C')}</Btn>
    </Acts>;
  const Verify = () => dead ? <Note>{tr('No timing to check: the circuit does not oscillate with these values.')}</Note> : <>
    <VerifyTable rows={[...(solved.mono
      ? [{ name: 'Output frequency', calc: eng(1 / (timingResult.tw * 5), 'Hz'), range: '±1 %' }, { name: 'Pulse width (duty of the 5 widths period)', calc: `${eng(timingResult.tw, 's')}, duty 20 %`, range: '19.7 to 20.3 %', st: 'info' as const }]
      : [{ name: 'Frequency', calc: eng(timingResult.f, 'Hz'), range: `${eng(timingResult.f * 0.985, 'Hz')} to ${eng(timingResult.f * 1.015, 'Hz')}` }, { name: 'Duty', calc: pct(timingResult.duty), range: `${(timingResult.duty * 100 - 1).toFixed(1)} to ${(timingResult.duty * 100 + 1).toFixed(1)} %` }, { name: 'Capacitor peak (overshoot)', calc: eng(timingResult.vH, 'V'), range: 'not measured' }, { name: 'Capacitor valley', calc: eng(timingResult.vL, 'V'), range: 'not measured' }]), { name: 'Spread, Monte Carlo 99.7 %', calc: `±${(solved.mcSig * 300).toFixed(1)} %`, range: `yield within ±${state.t.acc} %` }]} />
    {acts}
    <Note>{tr('The placed')} {solved.ch.name} {tr('carries ithr')} {eng(state.chip.ith * solved.ch.ithT / solved.ch.ith, 'A')}{tr(', rdis')} {eng(state.chip.ron, 'Ω')}{tr(", the output level and iq. The tolerance button places it with tol on R and C and runs 100 Monte Carlo boards of the output (the chip's own error is not a part and stays in the budget). The engine key tdelay carries the propagation delay (0.8.1 engine and newer), and the frequency limits are those of the model.")}</Note>
  </>;

  const checks = rows(solved.checks);
  const checksCard = <Card key="chk" title={tr('Checks')} right={dead ? undefined : <StateWord rows={checks} />} scroll><Checks rows={checks} /></Card>;
  const budgetRows = (): [string, number, string, boolean?][] => [...solved.bud.map(([budgetName, budGetValue]: [string, number]) => [budgetName, budGetValue, sp(budGetValue, 2)] as [string, number, string]), ['Sum (worst case, one at a time)', solved.sum, `±${(solved.sum * 100).toFixed(2)} %`, true], ['Root sum of squares', solved.rss, `±${(solved.rss * 100).toFixed(2)} %`, true]];
  const BudgetBody = () => <><Budget rows={budgetRows()} /><Note>{tr('Each line moves one item to its limit with the rest nominal. All corners at once:')} {sp(solved.qmin / timingResult.q - 1, 1)} / {sp(solved.qmax / timingResult.q - 1, 1)}.{solved.ch.star.includes('err') && <> <span class="adv-tm-star">*</span> {tr('Chip error not in the current datasheet: assumed value.')}</>}</Note></>;
  const Output = () => <>
    <Tiles cols={3} items={[{ k: 'Output high', v: eng(solved.voh, 'V'), s: trf("at {p0} out", { p0: eng(state.out.iload, 'A') }) }, { k: 'Chip power', v: eng(solved.pchip, 'W'), s: trf("θJA {p0} °C/W", { p0: state.chip.theta }) }, { k: 'Junction', v: `${solved.tj.toFixed(0)} °C`, s: trf("at {p0} °C ambient", { p0: state.sup.tmax }) }]} />
    <Note>{solved.ch.tech === 'bipolar' ? 'NE555 output high is about 1.7 V below the supply at 100 mA (TI SLFS022K). It sources and sinks up to 200 mA. Each output edge draws a supply current spike, so decouple at the pins.' : trf("CMOS 555 outputs are weak sources ({p0}: about {p1} high side, from VOH at IOH in the datasheet). Enough for logic and a MOSFET gate. A relay or LED string needs a transistor.", { p0: solved.ch.name, p1: eng(state.chip.roh, 'Ω') })}</Note>
  </>;

  const dots = (): Record<string, '' | 'ok' | 'warn' | 'bad'> => {
    if (dead) return { design: 'bad', accuracy: 'bad', chip: 'bad', verify: '' };
    const worstAccuracyCheck = solved.checks.find(check => check[0].startsWith('Worst')), chipChecks = solved.checks.filter(check => !check[0].startsWith('Worst') && !check[0].startsWith('Timing'));
    return { design: solved.W.length ? 'warn' : 'ok', accuracy: worstAccuracyCheck ? worstAccuracyCheck[3] : 'ok', chip: chipChecks.some(check => check[3] === 'bad') ? 'bad' : chipChecks.some(check => check[3] === 'warn') ? 'warn' : 'ok', verify: '' };
  };
  const statuses = dots();
  const tabs = [{ id: 'design', label: 'Design', status: statuses.design }, { id: 'accuracy', label: 'Tolerance and drift', status: statuses.accuracy }, { id: 'chip', label: 'Chip limits and output', status: statuses.chip }, { id: 'verify', label: 'Verify in simulation' }] as const;
  const spanOf = (columns: 2 | 3) => (full ? undefined : columns);
  const deadCard = <Card key="dead" title={tr('Result')} span={full ? undefined : 2}><Warn items={solved.W} /></Card>;

  let panels: any;
  if (dead) panels = deadCard;
  else if (full) panels = <>
    <Card title={tr('Result')} scroll><Tiles items={tiles()} /><div class="adv-tm-pad"><Warn items={solved.W} /><Corners /></div></Card>
    <Card title={solved.mono ? 'Trigger, V(C) and output' : 'V(C) and output, 2 periods'} fit><Waves solved={solved} full /></Card>
    <Card title={tr('Parts')} scroll><Parts />{acts}</Card>
    {checksCard}
    <Card title={solved.mono ? 'Pulse width spread' : 'Frequency spread'} fit><Hist solved={solved} full /></Card>
    <Card title={trf("{p0} vs supply", { p0: tr(solved.mono ? 'Width' : 'Frequency') })} fit><VsSupply solved={solved} full /></Card>
    <Card title={tr('Error budget')} scroll><BudgetBody /></Card>
    <Card title={trf("{p0} vs temperature", { p0: tr(solved.mono ? 'Width' : 'Frequency') })} fit><VsTemp solved={solved} full /></Card>
    <Card title={tr('Formula error')} fit><FormulaErr solved={solved} full /></Card>
  </>;
  else if (tab === 'design') panels = <>
    <Card title={tr('Result')} span={spanOf(2)}><Tiles items={tiles()} /><Warn items={solved.W} /><div class="adv-tm-pad"><Corners /></div></Card>
    <Card title={solved.mono ? 'Trigger, V(C) and output' : 'V(C) and output, 2 periods'}><Waves solved={solved} full={false} /></Card>
    <Card title={tr('Parts')}><Parts /></Card>
  </>;
  else if (tab === 'accuracy') panels = <>
    <Card title={tr('Error budget')}><BudgetBody /></Card>
    <Card title={solved.mono ? 'Pulse width spread' : 'Frequency spread'}><Hist solved={solved} full={false} /></Card>
    <Card title={trf("{p0} vs temperature", { p0: tr(solved.mono ? 'Width' : 'Frequency') })}><VsTemp solved={solved} full={false} /></Card>
    <Card title={trf("{p0} vs supply", { p0: tr(solved.mono ? 'Width' : 'Frequency') })}><VsSupply solved={solved} full={false} /></Card>
  </>;
  else if (tab === 'chip') panels = <>
    {checksCard}
    <Card title={tr('Output and chip power')}><Output /></Card>
    <Card title={tr('Formula error')} span={spanOf(2)}><FormulaErr solved={solved} full={false} wide /></Card>
  </>;
  else panels = <Card title={tr('Calculator vs simulation')} span={spanOf(2)}><Verify /></Card>;

  return <>
    <HeadComponent right={headRight} />
    <AdvShell full={full} tabs={tabs as any} tab={tab} setTab={activeTab => updateState({ tab: activeTab })} inputs={inputs} panels={panels} />
  </>;
}
