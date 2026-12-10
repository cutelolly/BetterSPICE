// The buck / boost Advanced view (0.8.1): the approved mockup the design mockup built from the kit.
// Window: the section tabs (Design, Inductor, Capacitors, Losses and heat, Power stage response, Frequency, Verify in
// simulation), each with the inputs it needs. Full screen: every input group on the left and the 3 × 3 grid of the
// mockup. The inductor and regulator pickers cover the body (pickers.tsx). Math in model.ts.
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AdvViewProps, CalcContext } from '../../types';
import type { Op as EditOp } from '../../../editor/docops';
import { AdvShell, HeadPills, Card, Group, F2, F3, Sub, Num, Pills, Tiles, Checks, StateWord, Spec, Warn, Note, Table, Legend, Plot, StackBar, Btn, Acts, Icon, type St as KSt } from '../kit';
import { placeStage, STAGE_DEFAULTS } from '../../defs/buck';
import * as M from './model';
import type { Design, Result, Ind } from './model';
import { loadLibs, libsNow, type Libs } from './lib';
import { designOf, placeSpec, cornersSpec } from './place';
import { IndPicker, RegPicker } from './pickers';
import './view.css';
import { tr, trf } from '@/i18n/tr';

const { eng, pct } = M;
const COLS3 = ['#3B82F6', '#FF6B00', '#FFE14D'];
const CORNER = ['Vin min', 'Vin nom', 'Vin max'];

export default function View(P: AdvViewProps) {
  const { a, set, full, Head } = P;
  const d = designOf(a);
  const key = JSON.stringify([a.stage, a.rect, a.ctl, a.p, a.ind, a.cout, a.cin, a.sw]);
  const r = useMemo(() => M.solve(d), [key]);
  const chk = useMemo(() => M.indCheck(d, r), [r]);
  const W = useMemo(() => M.warnings(d, r), [r]);
  const [libs, setLibs] = useState<Libs | null>(libsNow());
  const needLib = full || a.tab === 'inductor' || !!a.picker;
  useEffect(() => { if (needLib && !libs) loadLibs().then(setLibs); }, [needLib]);
  const B = r.B, p = d.p, sync = d.rect === 'sync';
  const reg: M.Reg | null = a.reg && a.reg.topo === d.stage ? a.reg : null;

  /* ---------- state helpers */
  const setStage = (st: string) => {
    if (st === a.stage) return;
    const df = JSON.parse(JSON.stringify(STAGE_DEFAULTS[st as 'buck' | 'boost']));
    set({ stage: st, reg: null, p: df.p, ind: df.ind, cout: df.cout, cin: df.cin, pick: { ...a.pick, auto: true, sel: null }, rp: { ...a.rp, sel: null } });
  };
  const F = (obj: 'p' | 'ind' | 'cout' | 'cin' | 'sw', k: string, label: string, unit: string, scale = 1, opt: { part?: boolean; digits?: number } = {}) => {
    let part = opt.part;
    if (obj === 'ind' && d.ind.src === 'lib' && ['l', 'tol', 'isat', 'irms', 'dcr'].includes(k)) part = true;
    if (obj === 'p' && reg && ((k === 'switchingFrequency' && (reg.fs.length === 1 || reg.fsSel)) || (k === 'currentLimit' && reg.ilim) || (k === 'minimumOnTime' && reg.ton) || (k === 'minimumOffTime' && reg.toff))) part = true;
    const v = obj === 'p' && (k === 'inputVoltageMin' || k === 'inputVoltageMax') ? (k === 'inputVoltageMin' ? r.vins[0] : r.vins[2]) : (a as any)[obj][k];
    return <Num key={obj + k} label={label} value={v} unit={unit} scale={scale} part={part} digits={opt.digits} onChange={x => set({ [`${obj}.${k}`]: x })} />;
  };
  const pills = <T extends string | number>(obj: string, k: string, opts: [T, string][]) => <Pills small value={String((a as any)[obj][k]) as any} options={opts.map(([v, t]) => [String(v), t]) as any} onChange={(v: string) => set({ [`${obj}.${k}`]: typeof opts[0][0] === 'number' ? +v : v })} />;
  const openPick = (kind: 'ind' | 'reg') => set({ picker: kind });
  const setSrc = (v: string) => {
    if (v === 'lib') { if (!a.ind.part) set({ picker: 'ind' }); else set({ 'ind.src': 'lib' }); return; }
    set({ ind: { ...a.ind, src: v, curve: null, part: null, mpn: undefined } });
  };

  /* ---------- inputs */
  const indSt = chk.st;
  const grpOp = <Group key="op" title={tr('Operating range')}>
    <Sub>{tr('Input voltage')}</Sub><F3>{F('p', 'inputVoltageMin', 'Min', 'V')}{F('p', 'inputVoltageNominal', 'Nominal', 'V')}{F('p', 'inputVoltageMax', 'Max', 'V')}</F3>
    <Sub>{tr('Output')}</Sub><F3>{F('p', 'outputVoltage', 'Voltage', 'V')}{F('p', 'outputCurrentMax', 'Load max', 'A')}{F('p', 'outputCurrentMin', 'Load min', 'A')}</F3>
    <F3>{F('p', 'switchingFrequency', 'Switching', 'kHz', 1e3)}{F('p', 'ripplePercent', 'Ripple target', '%')}{F('p', 'ambientTemperature', 'Ambient', '°C')}</F3>
  </Group>;
  const ctlBad = r.tonMin < p.minimumOnTime || r.toffMin < p.minimumOffTime;
  const grpCtl = <Group key="ctl" title={tr('Controller limits')} badge={ctlBad ? '1 problem' : 'OK'} badgeState={ctlBad ? 'bad' : 'ok'}>
    {reg ? <RegChip q={reg} onChange={() => openPick('reg')} onClear={() => set({ reg: null })} /> : <div class="adv-buck-mb"><Btn small onClick={() => openPick('reg')}>{tr('Regulator from library')}</Btn></div>}
    <F2>{F('p', 'currentLimit', 'Current limit (peak)', 'A')}{F('p', 'driverDelay', 'Limit delay', 'ns', 1e-9)}{F('p', 'minimumOnTime', 'Min on-time', 'ns', 1e-9)}{F('p', 'minimumOffTime', 'Min off-time', 'ns', 1e-9)}{F('p', 'softStartDuration', 'Soft-start', 'ms', 1e-3)}{d.ctl === 'pcm' ? F('p', 'slopeCompensation', 'Slope comp.', 'A/µs', 1e6) : null}</F2>
  </Group>;
  const grpInd = <Group key="ind" title={tr('Inductor')} badge={{ ok: 'Passes', warn: 'Marginal', bad: 'Fails' }[indSt]} badgeState={indSt}>
    <div class="adv-buck-mb"><Pills small value={d.ind.src} options={[['spec', 'Spec only'], ['part', 'Check a part'], ['lib', 'From library']]} onChange={setSrc} /></div>
    {d.ind.src === 'lib' && d.ind.mpn ? <IndChip ind={d.ind} onChange={() => openPick('ind')} onClear={() => setSrc('part')} /> : null}
    <F2>{F('ind', 'l', 'Inductance', 'µH', 1e-6)}{F('ind', 'tol', 'Tolerance', '±%')}{F('ind', 'isat', 'Isat (datasheet)', 'A')}{F('ind', 'irms', 'Irms (ΔT 40 °C)', 'A')}{F('ind', 'dcr', 'DCR (max)', 'mΩ', 1e-3)}{F('ind', 'coreK', 'Core loss scale', '×')}</F2>
    {d.ind.src === 'lib' ? null : <>
      <Sub>{tr('Isat drop')}</Sub>{pills('ind', 'satDef', [[10, '10 %'], [20, '20 %'], [30, '30 %']])}
      <Sub>{tr('Isat temperature')}</Sub>{pills('ind', 'satT', [[25, '25 °C'], [100, '100 °C']])}
      <Sub>{tr('Core material')}</Sub>{pills('ind', 'mat', [['ferrite', 'Ferrite'], ['powder', 'Powder'], ['comp', 'Composite']])}
    </>}
    <Note>{tr('Target')} {eng(r.lReq, 'H')} {tr('for')} {p.ripplePercent} {tr('% ripple at the worst corner.')}</Note>
  </Group>;
  const grpCo = <Group key="co" title={tr('Output capacitors')}>
    <F3>{F('cout', 'c', 'C each', 'µF', 1e-6)}{F('cout', 'n', 'Count', '×')}{F('cout', 'vr', 'Rated', 'V')}{F('cout', 'esr', 'ESR each', 'mΩ', 1e-3)}{F('cout', 'esl', 'ESL each', 'nH', 1e-9)}{F('cout', 'allowedRippleVoltage', 'Ripple max', 'mV', 1e-3)}</F3>
    <Sub>{tr('Type and size')}</Sub>{pills('cout', 'pkg', [['0805', '0805'], ['1206', '1206'], ['1210', '1210'], ['Polymer', 'Polymer']])}
    <F2>{F('cout', 'step', 'Load step', 'A')}{F('cout', 'fcFrac', 'Crossover fs /', '')}</F2>
  </Group>;
  const grpCi = <Group key="ci" title={tr('Input capacitors')}>
    <F2>{F('cin', 'c', 'C each', 'µF', 1e-6)}{F('cin', 'n', 'Count', '×')}{F('cin', 'vr', 'Rated', 'V')}{F('cin', 'esr', 'ESR each', 'mΩ', 1e-3)}</F2>
    <Sub>{tr('Type and size')}</Sub>{pills('cin', 'pkg', [['0805', '0805'], ['1206', '1206'], ['1210', '1210'], ['Polymer', 'Polymer']])}
  </Group>;
  const grpSw = <Group key="sw" title={sync ? 'Switches (two FETs)' : 'Switch and diode'}>
    <F2>{F('sw', 'rhs', B ? 'Rds(on) sync FET' : 'Rds(on) high side', 'mΩ', 1e-3)}{F('sw', 'rls', B ? 'Rds(on) main FET' : 'Rds(on) low side', 'mΩ', 1e-3)}{F('sw', 'qg', 'Qg', 'nC', 1e-9)}{F('sw', 'qgd', 'Qgd', 'nC', 1e-9)}{F('sw', 'coss', 'Coss', 'pF', 1e-12)}{F('sw', 'rg', 'Gate R (total)', 'Ω')}{F('sw', 'vdrv', 'Gate drive', 'V')}{F('sw', 'vpl', 'Miller plateau', 'V')}
      {sync ? <>{F('sw', 'tdead', 'Dead time', 'ns', 1e-9)}{F('sw', 'qrr', 'Qrr body diode', 'nC', 1e-9)}</> : F('sw', 'vf', 'Diode Vf', 'V')}{F('sw', 'rthHS', 'θJA', '°C/W')}</F2>
  </Group>;
  const all: Record<string, any> = { op: grpOp, ctl: grpCtl, ind: grpInd, co: grpCo, ci: grpCi, sw: grpSw };
  const order: Record<string, string[]> = { design: ['op', 'ctl'], inductor: ['ind', 'op'], caps: ['co', 'ci', 'op'], losses: ['sw', 'op', 'ind'], loop: ['co', 'op', 'ind'], sweep: ['op', 'ind', 'sw'], verify: ['op', 'ind', 'co'] };
  const tab = order[a.tab] ? a.tab : 'design';
  const inputs = (full ? ['op', 'ctl', 'ind', 'co', 'ci', 'sw'] : order[tab]).map(k => all[k]);

  /* ---------- panels */
  const regRows = reg ? M.regCheck(d, r, reg, a.rp?.vinM ?? 1.1) : null;
  const regBlock = regRows && reg ? <><Sub>{reg.mpn} {tr('checks')}</Sub><Checks rows={regRows} /></> : null;
  const warnBlock = W.length ? <Warn items={W} /> : null;
  const tiles = <Tiles items={[
    { k: 'Duty range', v: `${(Math.min(...r.C.map(c => c.D)) * 100).toFixed(0)} to ${(Math.max(...r.C.map(c => c.D)) * 100).toFixed(0)} %`, s: 'over the Vin range' },
    { k: 'L needed', v: eng(r.lReq, 'H'), s: trf("{p0} % ripple, worst corner", { p0: p.ripplePercent }), accent: true },
    { k: 'Peak I(L)', v: eng(r.wPk.Ipk, 'A'), s: trf("full load, L −{p0} %", { p0: d.ind.tol }) },
    { k: 'Peak at limit', v: eng(r.IpkLim, 'A'), s: trf("limit + {p0} delay", { p0: eng(p.driverDelay, 's') }) },
    { k: 'Peak at start-up', v: eng(r.IpkSS, 'A'), s: trf("soft-start {p0}, Vin min", { p0: eng(p.softStartDuration, 's') }) },
    B ? { k: 'RHP zero', v: eng(r.frhp, 'Hz'), s: trf("crossover ≤ {p0}", { p0: eng(r.frhp / 4, 'Hz') }) } : { k: 'Stored energy', v: eng(r.energy, 'J'), s: trf("½ L Ipk², {p0} at limit", { p0: eng(r.energyLim, 'J') }) },
    { k: 'RMS I(L)', v: eng(r.ILrmsW, 'A'), s: 'worst corner' },
    { k: 'Efficiency', v: pct(r.C[1].eta), s: trf("{p0} lost", { p0: eng(r.C[1].ptot, 'W') }), accent: true },
  ]} />;
  const corners = <CornerTable d={d} r={r} />;
  const waves = <WavePlot d={d} r={r} fill={full} h={full ? 200 : 230} />;
  const spec = <PartsCard d={d} r={r} full={full} onLib={() => openPick('ind')} onPlace={() => doPlace(a.corner ?? 2)} />;
  const indRows = <Checks rows={chk.rows} />;
  const indRight = <><Btn small onClick={() => openPick('ind')}>{tr('From library')}</Btn><StateWord rows={chk.rows} /></>;
  const roll = <RollPlot d={d} r={r} fill={full} />;
  const loss = <Losses d={d} r={r} />;
  const eff = <EffPlot d={d} r={r} fill={full} h={full ? 190 : 330} />;
  const bd = useMemo(() => M.bode(d, r), [r]);
  const ctlName = { pcm: 'peak current mode', cot: 'COT, current-mode approximation', vm: 'voltage mode' }[d.ctl];
  const bodePlot = <BodePlot r={r} bd={bd} fill={full} h={full ? 170 : 300} w={full ? 520 : 1000} />;
  const capPanel = <CapPanel d={d} r={r} w={full ? 520 : 1000} />;

  async function doPlace(corner: 0 | 1 | 2) {
    const s = placeSpec(d, r, corner);
    await P.place(`Place the ${B ? 'boost' : 'buck'} stage`, (ctx: CalcContext) => placeStage(s.spec, ctx), s.open);
  }
  async function doCorners() {
    const s = cornersSpec(d, r);
    await P.place(`Place the ${B ? 'boost' : 'buck'} stage at three input corners`, (ctx: CalcContext) => s.ops(ctx), s.open);
  }
  async function doApply() {
    const s = placeSpec(d, r, (a.corner ?? 2) as 0 | 1 | 2);
    await P.place('Apply to the selected inductor and capacitor', (ctx: CalcContext) => {
      const out: EditOp[] = [];
      for (const q of ctx.selection) {
        if (q.type === 'ind') for (const [k, v] of Object.entries(s.spec.ind)) if (k !== 'ic') out.push({ op: 'set', id: q.id, key: k, value: v } as EditOp);
        if (q.type === 'cap') for (const [k, v] of Object.entries(s.spec.cap)) if (k !== 'ic') out.push({ op: 'set', id: q.id, key: k, value: v } as EditOp);
      }
      return out;
    });
  }

  let panels: any;
  if (full) {
    panels = <>
      <Card title={tr('Result')} fit>{tiles}<div class="adv-scroll adv-buck-mt">{regBlock}{corners}{warnBlock}</div></Card>
      <Card title={tr('I(L), three input corners')} fit>{waves}</Card>
      <Card title={tr('Parts')} scroll>{spec}</Card>
      <Card title={tr('Inductor check')} right={indRight} scroll>{indRows}</Card>
      <Card title={tr('L vs I(L)')} fit>{roll}</Card>
      <Card title={tr('Losses at nominal')} right={`η ${pct(r.C[1].eta)}`} scroll>{loss}</Card>
      <Card title={tr('Capacitors')} scroll>{capPanel}</Card>
      <Card title={tr('Efficiency vs load')} fit>{eff}</Card>
      <Card title={trf("Power stage, control to output ({p0})", { p0: ctlName })} right={<span class="ok">{tr('fc ≤')} {eng(bd.fc, 'Hz')}</span>} fit>{bodePlot}</Card>
    </>;
  } else if (tab === 'design') {
    panels = <>
      <Card title={tr('Result')} span={2}>{tiles}{warnBlock}{regBlock}</Card>
      <Card title={tr('I(L), three input corners')}>{waves}</Card>
      <Card title={tr('Parts')}>{spec}</Card>
      <Card title={tr('Corners')} span={2}>{corners}</Card>
    </>;
  } else if (tab === 'inductor') {
    panels = <>
      <Card title={tr('Inductor check')} right={<StateWord rows={chk.rows} />}>{indRows}</Card>
      <Card title={tr('L vs I(L)')}>{roll}</Card>
      <Card title={tr('Corners')}>{corners}</Card>
      <Card title={tr('Top library parts')}>{libs ? <TopLib d={d} r={r} libs={libs} pick={a.pick} onOpen={() => openPick('ind')} /> : <Note>{tr('Loading the library.')}</Note>}</Card>
    </>;
  } else if (tab === 'caps') {
    panels = <Card title={tr('Output and input capacitors')} span={2}>{capPanel}</Card>;
  } else if (tab === 'losses') {
    panels = <><Card title={tr('Losses at nominal')} right={`η ${pct(r.C[1].eta)}`}>{loss}</Card><Card title={tr('Efficiency vs load')}>{eff}</Card></>;
  } else if (tab === 'loop') {
    panels = <>
      <Card title={trf("Power stage, control to output ({p0})", { p0: ctlName })} span={2} right={<span class="ok">{tr('fc ≤')} {eng(bd.fc, 'Hz')}</span>}>{bodePlot}</Card>
      <Card title={tr('Poles and zeros')} span={2}><PolesTable r={r} bd={bd} /></Card>
    </>;
  } else if (tab === 'sweep') {
    panels = <Card title={tr('Efficiency and inductor size vs frequency')} span={2}><SweepPlot d={d} r={r} /></Card>;
  } else {
    panels = <Card title={tr('Calculator vs simulation')} span={2}><Verify d={d} r={r} corner={(a.corner ?? 2) as 0 | 1 | 2} setCorner={c => set({ corner: c })} onPlace={() => doPlace((a.corner ?? 2) as 0 | 1 | 2)} onCorners={doCorners} onApply={doApply} canApply={P.ctx.selection.some(q => q.type === 'ind' || q.type === 'cap')} /></Card>;
  }

  const capSt: KSt = r.ripW.tot > d.cout.allowedRippleVoltage ? 'bad' : 'ok';
  const tabs = [
    { id: 'design', label: 'Design', status: (W.length ? 'warn' : 'ok') as KSt }, { id: 'inductor', label: 'Inductor', status: indSt as KSt }, { id: 'caps', label: 'Capacitors', status: capSt },
    { id: 'losses', label: 'Losses and heat' }, { id: 'loop', label: 'Power stage response', status: 'ok' as KSt }, { id: 'sweep', label: 'Frequency' }, { id: 'verify', label: 'Verify in simulation' },
  ];
  const overlay = a.picker === 'ind' ? <IndPicker d={d} r={r} a={a} set={set} full={full} libs={libs} onClose={() => set({ picker: '' })} place={P.place} />
    : a.picker === 'reg' ? <RegPicker d={d} r={r} a={a} set={set} full={full} libs={libs} onClose={() => set({ picker: '' })} place={P.place} /> : undefined;
  return <>
    <Head right={<HeadPills groups={[
      { label: 'Stage', value: d.stage, options: [['buck', 'Buck'], ['boost', 'Boost']], onChange: setStage },
      { label: 'Rectifier', value: d.rect, options: [['sync', 'Synchronous'], ['diode', 'Diode']], onChange: v => set({ rect: v }) },
      { label: 'Control', value: d.ctl, options: [['vm', 'Voltage mode'], ['pcm', 'Peak current'], ['cot', 'COT']], onChange: v => set({ ctl: v }) },
    ]} />} />
    <AdvShell full={full} tabs={tabs} tab={tab} setTab={t => set({ tab: t })} inputs={overlay ? null : inputs} panels={overlay ? null : panels} rows="minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1fr)" overlay={overlay} />
  </>;
}

/* ---------------------------------------------------------------- chips */
function IndChip({ ind, onChange, onClear }: { ind: Ind; onChange: () => void; onClear: () => void }) {
  const sz = ind.size ? `${ind.size.map(v => (v === null || !isFinite(v) ? '?' : v)).join('×')} mm · ` : '';
  return <div class="adv-buck-chip"><div class="pn">{ind.mpn} <span class="pm">{ind.vendor} {ind.fam}</span></div>
    <div class="pm">{sz}{ind.sim === 'pspice' ? 'Simulate runs it in PSpice' : ind.satModel ? 'model saturates in Simulate' : 'model has no saturation, placed as a fitted inductor'}</div>
    <Acts><Btn small onClick={onChange}>{tr('Change part')}</Btn><Btn small onClick={onClear}>{tr('Type values')}</Btn></Acts></div>;
}
function RegChip({ q, onChange, onClear }: { q: M.Reg; onChange: () => void; onClear: () => void }) {
  return <div class="adv-buck-chip"><div class="pn">{q.mpn} <span class="pm">{q.vendor} {q.kind === 'ctrl' ? 'controller' : 'converter'}</span></div>
    <div class="pm">{M.ctlTxt(q.ctl)}, {q.sync ? 'synchronous' : 'diode rectifier'}, {M.fsTxt(q)}, {q.pkg}</div>
    <Acts><Btn small onClick={onChange}>{tr('Change part')}</Btn><Btn small onClick={onClear}>{tr('Type values')}</Btn></Acts></div>;
}

/* ---------------------------------------------------------------- panels */
function CornerTable({ d, r }: { d: Design; r: Result }) {
  const rows: [string, (c: M.Pt) => string][] = [['Duty', c => pct(c.D)], ...(r.B ? [['Input current', (c: M.Pt) => eng(c.Iavg, 'A')] as [string, (c: M.Pt) => string]] : []), ['Ripple I(L)', c => eng(c.dI, 'A')], ['Peak I(L)', c => eng(c.Ipk, 'A')], ['RMS I(L)', c => eng(c.ILrms, 'A')], ['On-time', c => eng(c.ton, 's')], ['Efficiency', c => pct(c.eta)]];
  const worst: Record<string, number> = { 'Peak I(L)': r.Cmin.indexOf(r.wPk), 'Ripple I(L)': r.Cmin.indexOf(r.wRip), 'On-time': r.C.findIndex(c => c.ton === r.tonMin) };
  return <>
    <Table head={[`At full load, L −${d.ind.tol} %`, ...r.vins.map((v, i) => `${CORNER[i]} ${eng(v, 'V')}`)]} left={[0]} rows={rows.map(([n, f]) => [n, ...r.Cmin.map((c, i) => <span class={worst[n] === i ? 'adv-buck-w' : ''}>{f(c)}</span>)])} />
    <Note>{tr('Orange marks the corner that sets each value. Peak current sets Isat. Ripple sets L and the output capacitor. On-time is checked against the controller.')}</Note>
  </>;
}
function WavePlot({ d, r, fill, h }: { d: Design; r: Result; fill?: boolean; h?: number }) {
  const ser = M.waveSeries(r);
  const isat = isFinite(d.ind.isat) ? d.ind.isat : 0;
  return <>
    <Legend items={[...CORNER.map((n, i) => [COLS3[i], `${n} ${eng(r.vins[i], 'V')}`] as [string, string]), ['#EF4444', 'Isat', true]]} />
    <Plot fill={fill} o={{ w: 520, h, series: ser.map((pts, i) => ({ pts, c: COLS3[i], w: i === 1 ? 2.2 : 1.6 })), xl: 'time (µs)', yl: 'I(L)', fx: v => String(+v.toPrecision(3)), fy: v => eng(v, 'A'), y0fix: 0,
      hl: [...(isat ? [{ y: isat, c: '#EF4444', t: trf("Isat {p0} ({p1} % drop)", { p0: eng(isat, 'A'), p1: d.ind.satDef }) }] : []), { y: d.p.currentLimit, c: '#888', t: trf("current limit {p0}", { p0: eng(d.p.currentLimit, 'A') }) }],
      yr: [0, Math.max(isat, r.IpkLim) * 1.12] }} />
  </>;
}
function PartsCard({ d, r, full, onLib, onPlace }: { d: Design; r: Result; full: boolean; onLib: () => void; onPlace: () => void }) {
  const rows = M.specRows(d, r);
  const copy = () => { const t = rows.map(x => `${x.sub ? '  ' : ''}${x.k}: ${x.v.join('')}`).join('\n'); navigator.clipboard?.writeText(t); };
  // the figure to order is in orange: the second element of each value
  return <>
    <Spec rows={rows.map(x => ({ k: x.k, sub: x.sub, v: <>{x.v.map((s, i) => (i % 2 === 1 ? <b key={i}>{s}</b> : <span key={i}>{s}</span>))}</> }))} />
    <Acts><Btn onClick={copy}>{tr('Copy')}</Btn><Btn onClick={onLib}>{tr('Inductor from library')}</Btn>{full ? <Btn onClick={onPlace}>{tr('Place circuit')}</Btn> : null}</Acts>
  </>;
}
function RollPlot({ d, r, fill }: { d: Design; r: Result; fill?: boolean }) {
  const { pts, pts100 } = M.rollOffSeries(d, r);
  return <>
    <Legend items={[['#FF6B00', '25 °C'], ['#FF6B00', '100 °C', true], ['#EF4444', 'Isat']]} />
    <Plot fill={fill} o={{ w: 520, h: 190, series: [{ pts, c: '#FF6B00' }, { pts: pts100, c: '#FF6B00', dash: '5 4', w: 1.6 }], xl: 'I(L) (A)', yl: 'L (µH)', fx: v => String(+v.toPrecision(3)), fy: v => String(+v.toPrecision(3)), yr: [0, d.ind.l * 1.15e6],
      vl: [{ x: r.wPk.Ipk, c: '#22C55E', t: trf("full-load peak {p0}", { p0: eng(r.wPk.Ipk, 'A') }) }, { x: r.IpkLim, c: '#F59E0B', t: trf("limit peak {p0}", { p0: eng(r.IpkLim, 'A') }), dy: 14 }, ...(isFinite(d.ind.isat) ? [{ x: d.ind.isat, c: '#EF4444', t: 'Isat', dy: 28 }] : [])],
      hl: [{ y: r.lReq * 1e6, c: '#888', t: trf("needed {p0}", { p0: eng(r.lReq, 'H') }) }] }} />
  </>;
}
const LOSS_C = ['#FF6B00', '#FF8800', '#F59E0B', '#FFE14D', '#A783E3', '#3B82F6', '#888', '#22C55E', '#16A34A', '#6E6E6E'];
function Losses({ d, r }: { d: Design; r: Result }) {
  const c = r.C[1], keys = Object.keys(c.loss);
  const ent = Object.entries(c.loss).filter(([, v]) => v > 1e-5).sort((x, y) => y[1] - x[1]);
  return <>
    <StackBar list parts={ent.map(([k, v]) => ({ v, c: LOSS_C[keys.indexOf(k)], t: k, s: eng(v, 'W') }))} />
    <div class="adv-buck-total"><span>{tr('Total at Vin')} {eng(c.vin, 'V')}, {eng(c.iout, 'A')}</span><span class="m">η {pct(c.eta)}</span><b>{eng(c.ptot, 'W')}</b></div>
    <Note>{tr('Junction rise:')} {r.B ? 'main' : 'high-side'} {tr('FET')} {(c.Phs * d.sw.rthHS).toFixed(0)} {tr('°C,')} {r.B ? 'sync' : 'low-side'} {tr('FET')} {(c.Pls * d.sw.rthLS).toFixed(0)} {tr('°C over')} {d.p.ambientTemperature} {tr('°C ambient.')}</Note>
  </>;
}
function EffPlot({ d, r, fill, h }: { d: Design; r: Result; fill?: boolean; h?: number }) {
  const ser = useMemo(() => M.effSeries(d, r), [r]);
  return <>
    <Legend items={CORNER.map((n, i) => [COLS3[i], n] as [string, string])} />
    <Plot fill={fill} o={{ w: 520, h, series: ser.map((pts, i) => ({ pts, c: COLS3[i], w: i === 1 ? 2.2 : 1.6 })), logx: true, xl: 'load (A)', yl: 'efficiency (%)', fx: v => eng(v, 'A', 2), fy: v => v.toFixed(0), yr: [50, 100], vl: [{ x: d.p.outputCurrentMax, c: '#888', t: 'full load' }] }} />
  </>;
}
function CapPanel({ d, r, w }: { d: Design; r: Result; w: number }) {
  const ripW = r.ripW, ok = ripW.tot <= d.cout.allowedRippleVoltage, icm = Math.max(...r.C.map(c => c.IcoutRms));
  return <>
    <Tiles cols={3} items={[
      { k: 'C effective', v: eng(r.Ceff, 'F'), accent: true, s: trf("{p0} × {p1} at {p2}: {p3} left", { p0: d.cout.n, p1: eng(d.cout.c, 'F'), p2: eng(d.p.outputVoltage, 'V'), p3: pct(r.Ceff1 / d.cout.c, 0) }) },
      { k: 'Ripple, worst', v: eng(ripW.tot, 'V'), state: ok ? undefined : 'bad', s: trf("C {p0} · ESR {p1} · ESL {p2}", { p0: eng(ripW.dVc, 'V'), p1: eng(ripW.dVesr, 'V'), p2: eng(ripW.dVesl, 'V') }) },
      { k: 'RMS current', v: eng(icm, 'A'), s: trf("{p0} per capacitor", { p0: eng(icm / d.cout.n, 'A') }) },
      { k: trf("Load step {p0}", { p0: eng(d.cout.step, 'A') }), v: eng(Math.max(r.dvLoop, r.dvLoad), 'V'), s: trf("loop at fc {p0}: {p1}", { p0: eng(r.fc, 'Hz'), p1: eng(r.dvLoop, 'V') }) },
      { k: 'Load release', v: eng(r.dvUnload, 'V'), s: 'L slew limit, overshoot' },
      { k: 'Input ripple', v: eng(r.dVin, 'V'), s: trf("Cin {p0} eff., RMS {p1}", { p0: eng(r.CinEff, 'F'), p1: eng(r.cinW.IcinRms, 'A') }) },
    ]} />
    <div class="adv-buck-mt">
      <Legend items={[['#3B82F6', `${d.cout.pkg} ${d.cout.vr} V, C left vs DC bias`]]} />
      <Plot o={{ w, h: 120, series: [{ pts: M.biasSeries(d.cout), c: '#3B82F6' }], xl: 'DC bias (V)', yl: 'C left (%)', fx: v => String(+v.toPrecision(3)), fy: v => v.toFixed(0), yr: [0, 105], vl: [{ x: d.p.outputVoltage, c: '#FF6B00', t: trf("Vout {p0}", { p0: eng(d.p.outputVoltage, 'V') }) }] }} />
    </div>
  </>;
}
function BodePlot({ r, bd, fill, h, w }: { r: Result; bd: ReturnType<typeof M.bode>; fill?: boolean; h?: number; w?: number }) {
  const vl = [{ x: bd.fc, c: '#22C55E', t: trf("fc {p0}", { p0: eng(bd.fc, 'Hz') }) }, { x: r.f0, c: '#888', t: trf("LC {p0}", { p0: eng(r.f0, 'Hz') }), dy: 14 }];
  if (r.fesr < 3e6) vl.push({ x: r.fesr, c: '#888', t: trf("ESR zero {p0}", { p0: eng(r.fesr, 'Hz') }), dy: 28 });
  if (r.B && r.frhp < 2e6) vl.push({ x: r.frhp, c: '#EF4444', t: trf("RHP zero {p0}", { p0: eng(r.frhp, 'Hz') }), dy: 42 });
  return <>
    <Legend items={[['#FF6B00', 'power stage gain'], ['#3B82F6', 'phase', true]]} />
    <Plot fill={fill} o={{ w, h, logx: true, right: true, y2r: [-270, 90], series: [{ pts: bd.gain, c: '#FF6B00' }, { pts: bd.phase, c: '#3B82F6', dash: '4 3', w: 1.5, y2: true }],
      xl: 'frequency', yl: 'gain (dB)', fx: v => eng(v, 'Hz', 2), fy: v => v.toFixed(0), yr: [-60, 60], hl: [{ y: 0, c: '#555', t: '' }], vl }} />
  </>;
}
function PolesTable({ r, bd }: { r: Result; bd: ReturnType<typeof M.bode> }) {
  const rows = [['LC double pole', eng(r.f0, 'Hz'), r.B ? 'moves with duty: (1 − D) / 2π√LC' : '1 / 2π√LC'], ['ESR zero', eng(r.fesr, 'Hz'), 'ceramics push it far out'], ...(r.B ? [['RHP zero (Vin min, full load)', eng(r.frhp, 'Hz'), 'crossover below a quarter of it']] : []), ['Crossover chosen', eng(bd.fc, 'Hz'), r.B ? 'min(fs / 10, RHP / 4)' : 'fs / 10'], ['Phase margin, type II / III (preview)', isFinite(bd.pm) ? bd.pm.toFixed(0) + '°' : '–', 'compensation calculator']];
  return <Table head={['Item', 'Value', 'Rule']} left={[0, 2]} rows={rows.map(x => [x[0], x[1], <span class="adv-buck-muted">{x[2]}</span>])} />;
}
function SweepPlot({ d, r }: { d: Design; r: Result }) {
  const { eff, lq } = useMemo(() => M.sweepSeries(d, r), [r]);
  const ls = lq.map(q => q[1]), lo = Math.min(...ls), hi = Math.max(...ls);
  return <>
    <Legend items={[['#FF6B00', 'efficiency, nominal (%)'], ['#3B82F6', 'L needed (µH), same ripple %', true]]} />
    <Plot o={{ w: 1000, h: 340, logx: true, series: [{ pts: eff, c: '#FF6B00' }, { pts: lq.map(([f, l]) => [f, 50 + 50 * Math.log10(l / lo) / Math.log10(hi / lo)] as [number, number]), c: '#3B82F6', dash: '5 4', w: 1.6 }],
      xl: 'switching frequency', yl: 'efficiency (%)', fx: v => eng(v, 'Hz', 2), fy: v => v.toFixed(0), yr: [50, 100],
      vl: [{ x: d.p.switchingFrequency, c: '#22C55E', t: trf("now {p0}: L {p1}", { p0: eng(d.p.switchingFrequency, 'Hz'), p1: eng(r.lReq, 'H') }) }],
      pts: [lq[0], lq[30]].map((q, i) => ({ x: q[0], y: i ? 50 : 100, c: '#3B82F6', t: `L ${eng(q[1] * 1e-6, 'H')}`, left: true, below: !i })) }} />
    <Note>{tr('The blue curve is the L for the same ripple target, on a log scale from')} {eng(lo * 1e-6, 'H')} {tr('(bottom) to')} {eng(hi * 1e-6, 'H')} {tr('(top).')}</Note>
  </>;
}
function TopLib({ d, r, libs, pick, onOpen }: { d: Design; r: Result; libs: Libs; pick: any; onOpen: () => void }) {
  const pk = { ...pick, ...(pick?.auto !== false ? M.pickWindow(r.lReq) : {}) } as M.Pick;
  const rows = useMemo(() => M.rankLib(d, libs.inds, pk).filter(x => !x.noData).slice(0, 5), [r, libs, JSON.stringify(pk)]);
  return <>
    <Table head={['Part', 'I 30 % hot', 'L at limit', 'Loss', '']} left={[0]} hl={rows.findIndex(x => x.q.id === d.ind.part)}
      rows={rows.map(x => [<span class="adv-buck-pn">{x.q.mpn}<span class="sub">{x.q.vendor} {x.q.fam}, {x.q.sz.map(v => (isFinite(v) ? v : '?')).join('×')} {tr('mm')}</span></span>, eng(x.i30hot, 'A'), pct(x.Llim, 0), eng(x.r!.Pind, 'W'), <Icon st={x.fail ? 'bad' : x.warn ? 'warn' : 'ok'} />])} />
    <Acts><Btn pri onClick={onOpen}>{tr('Open the library picker')}</Btn></Acts>
    <Note>{tr('Each row is the whole design run with that part: its own L(I) curve, tolerance, DCR and rating. Ranked for')} {M.PRIO[pk.prio ?? 'bal'].t.toLowerCase()}.</Note>
  </>;
}
function Verify({ d, r, corner, setCorner, onPlace, onCorners, onApply, canApply }: { d: Design; r: Result; corner: 0 | 1 | 2; setCorner: (c: number) => void; onPlace: () => void; onCorners: () => void; onApply: () => void; canApply: boolean }) {
  const s = useMemo(() => placeSpec(d, r, corner), [r, corner]);
  const pl = s.pl, ms = s.open.measurements!;
  const lim = (n: string) => { const m = ms.find(x => x.name === n)!; return `${eng(m.min!, n.startsWith('Inductor') ? 'A' : 'V')} to ${eng(m.max!, n.startsWith('Inductor') ? 'A' : 'V')}`; };
  const rows = [
    ['Output mean', eng(pl.vout, 'V'), lim('Output mean')], ['Inductor ripple', eng(pl.pred.dil, 'A'), lim('Inductor ripple current')], ['Inductor peak', eng(pl.pred.ipk, 'A'), lim('Inductor peak')],
    ['Output ripple', eng(pl.pred.dv, 'V'), lim('Output ripple')], ['Duty', pct(pl.d), 'set by the PWM source'], ['L at the mean current', eng(pl.pred.lAvg, 'H'), pl.ind.lisat ? 'lisat curve' : pl.ind.isat ? `isat ${eng(pl.ind.isat, 'A')} (50 % point)` : 'no saturation'],
  ];
  const ind = d.ind;
  return <>
    <div class="adv-buck-row"><Sub>{tr('Corner')}</Sub><Pills small value={String(corner)} options={CORNER.map((n, i) => [String(i), `${n} ${eng(r.vins[i], 'V')}`] as [string, string])} onChange={v => setCorner(+v)} /></div>
    <Table head={['Check', 'Calculator', 'Measurement passes at']} left={[0]} rows={rows} />
    <Acts><Btn pri onClick={onPlace}>{tr('Place circuit and run')}</Btn><Btn onClick={onCorners} title={trf("The stage at Vin {p0}, one under the other, one transient, twelve measurements", { p0: r.vins.map(v => eng(v, 'V')).join(', ') })}>{tr('Run three corners')}</Btn><Btn disabled={!canApply} onClick={onApply} title={canApply ? '' : 'Select an inductor or a capacitor in the schematic first'}>{tr('Apply to selected L and C')}</Btn></Acts>
    {ind.src === 'lib' && ind.mpn ? <Note>{tr('Inductor')} {ind.mpn} {tr('from the model library, placed as the fitted inductor: its L, DCR and the L(I) curve as an lisat table, so the live view runs it too.')}</Note> : null}
    <Note>{tr('The placed circuit has ideal switches with Ron = Rds(on)')}{pl.sync ? '' : ' and a Schottky diode'}{tr(', the inductor with DCR')} {eng(pl.ind.dcr, 'Ω')} {tr('and its saturation, the output bank as one capacitor of')} {eng(pl.cap.c, 'F')} {tr('with ESR')} {eng(pl.cap.esr, 'Ω')} {tr('and its DC-bias curve, and the load')} {eng(pl.rload, 'Ω')}{tr('. The duty')} {pct(pl.d)} {tr('gives')} {eng(pl.vout, 'V')} {tr('with the conduction drops.')}{pl.ind.isat ? trf(" A typed Isat becomes the simulator's 50 % point: × {p0} for a {p1} % drop.", { p0: (1 / Math.sqrt(ind.satDef / 100 / (1 - ind.satDef / 100))).toFixed(2), p1: ind.satDef }) : ''} {tr('The measurements check the calculator in the Measurements panel after the run.')}</Note>
    <Note>{tr('The capacitor ESL is left out of the placed circuit: the ESL spike')} {eng(r.rip(r.B ? r.wPk : r.wRip).dVesl, 'V')} {tr('is in the ripple figure of the Capacitors tab.')}{!pl.sync ? ' The diode drop at the load current sets the output mean, so its limits are wider.' : ''}</Note>
  </>;
}
