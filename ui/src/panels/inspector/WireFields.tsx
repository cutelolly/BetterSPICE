// Inspector for the plain wire (wireseg): length, size in mm² (with AWG / metric pickers), material, temperature,
// and the live resistance / inductance it simulates as.
import { setParam, type Part } from '@/shell/adapters';
import { showToast } from '@/state/ui';
import { eng, parseEng } from '@/shell/format';
import { EngInput } from '@/shell/EngInput';
import { wireGeom, awgDiameter, METRIC_MM2, AWG_LIST } from '@/engine/wiregeom';
import { CATALOG } from '@/editor';
import { tr, trf } from '@/i18n/tr';

export function WireFields({ part }: { part: Part }) {
  const p = { ...(CATALOG[part.type]?.params ?? {}), ...(part.p ?? {}) };
  const g = wireGeom(p);
  // the size is stored as mm2; the pickers write mm2 and drop awg / d so there is one source of truth
  const setSize = (mm2: number) => {
    setParam(part.id, 'mm2', Number(mm2.toPrecision(4)));
    if (part.p?.awg !== undefined) setParam(part.id, 'awg', undefined);
    if (part.p?.d !== undefined) setParam(part.id, 'd', undefined);
  };
  const num = (k: string, label: string, unit: string, v: number) => (
    <div class="insp-field">
      <label class="insp-lab" for={`w-${k}`}>{tr(label)}</label>
      <EngInput id={`w-${k}`} class="input insp-in" label={tr(label)} unit={unit} value={String(v)} onChange={s => {
        // a length or size must be positive; a temperature only above absolute zero (−40 °C and 0 °C were refused)
        const x = parseEng(s), ok = isFinite(x) && (k === 'temp' ? x > -273.15 : x > 0);
        if (!ok) { showToast(trf('{label}: {input} is out of range ({range}). Kept the old value.', { label: tr(label), input: s, range: k === 'temp' ? tr('above −273.15 °C') : tr('above 0') }), 5000, { kind: 'warn' }); return; }
        if (k === 'mm2') setSize(x); else setParam(part.id, k, x);
      }} />
    </div>
  );
  return (
    <div class="fg">
      {num('len', 'Length', 'm', g.len)}
      <div class="insp-field">
        <label class="insp-lab" for="w-mm2">{tr('Cross-section')}</label>
        <EngInput id="w-mm2" class="input insp-in" label={tr('Cross-section in mm²')} unit="mm²" value={String(Number(g.mm2.toPrecision(4)))} onChange={s => { const x = parseEng(s.replace(/mm²|mm2/, '')); if (isFinite(x) && x > 0) setSize(x); }} />
      </div>
      <div class="insp-field">
        <label class="insp-lab" for="w-metric">{tr('Metric size')}</label>
        <select id="w-metric" class="input" value="" onChange={e => { const v = Number((e.currentTarget as HTMLSelectElement).value); if (v > 0) setSize(v); }}>
          <option value="">{tr('Set from mm²')}</option>
          {METRIC_MM2.map(a => <option key={a} value={a}>{a} {tr('mm²')}</option>)}
        </select>
      </div>
      <div class="insp-field">
        <label class="insp-lab" for="w-awg">{tr('AWG')}</label>
        <select id="w-awg" class="input" value="" onChange={e => { const n = Number((e.currentTarget as HTMLSelectElement).value); if ((e.currentTarget as HTMLSelectElement).value) { const d = awgDiameter(n); setSize(Math.PI * d * d / 4 * 1e6); } }}>
          <option value="">{tr('Set from AWG')}</option>
          {AWG_LIST.map(n => { const d = awgDiameter(n); return <option key={n} value={n}>{tr('AWG')} {n} ({(Math.PI * d * d / 4 * 1e6).toPrecision(3)} {tr('mm²)')}</option>; })}
        </select>
      </div>
      <div class="insp-field">
        <label class="insp-lab" for="w-mat">{tr('Material')}</label>
        <select id="w-mat" class="input" value={String(p.material ?? 'cu')} onChange={e => setParam(part.id, 'material', (e.currentTarget as HTMLSelectElement).value)}>
          <option value="cu">{tr('Copper')}</option>
          <option value="al">{tr('Aluminium')}</option>
        </select>
      </div>
      {num('temp', 'Temperature', '°C', Number(p.temp ?? 20))}
      <div class="tl-res" aria-label={tr('Computed wire values')}>
        <div class="insp-lab tl-head">{tr('Computed')}</div>
        {!g.ok && <div class="insp-note tl-err">{tr(g.error ?? '')}</div>}
        {g.ok && (
          <>
            <div class="insp-field tl-row"><span class="insp-lab">{tr('Diameter')}</span><span class="tl-val">{eng(g.d, 'm')}</span></div>
            <div class="insp-field tl-row"><span class="insp-lab">{tr('Size')}</span><span class="tl-val">{g.mm2.toPrecision(3)} {tr('mm² · ≈ AWG')} {g.awg}</span></div>
            <div class="insp-field tl-row"><span class="insp-lab">{tr('Resistance')}</span><span class="tl-val">{eng(g.r, 'Ω')}</span></div>
            <div class="insp-field tl-row"><span class="insp-lab">{tr('Per metre')}</span><span class="tl-val">{eng(g.r / g.len, 'Ω')}{tr('/m')}</span></div>
            <div class="insp-field tl-row"><span class="insp-lab">{tr('Inductance')}</span><span class="tl-val">{eng(g.l, 'H')}</span></div>
            <div class="insp-field tl-row"><span class="insp-lab">{tr('Drop at 1 A')}</span><span class="tl-val">{eng(g.r, 'V')}</span></div>
          </>
        )}
      </div>
    </div>
  );
}
