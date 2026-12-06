// The banner over the schematic when the live view does not run the circuit exactly at the set timebase: it falls
// behind (any quality), or keeps the timebase with reduced accuracy (Live quality Balanced or Fast). Owner rule
// (2026-11-09): any trade of accuracy for speed must be very clear, and Exact is the default.
import { eng } from './format';
import { liveState, qualityName } from './Timebase';
import { setLiveQuality } from '@/state/sim';
import { edgeBound, runSpeedLong, runSpeedShort, stepClause } from './liveSpeed';
import { hotkeyParen } from './commands';
import { tr, trf } from '@/i18n/tr';

const hz = (v: number) => eng(v, 'Hz', 3);

export function LiveQualityBanner() {
  const s = liveState();
  if (s.reduced) {
    const what: string[] = [];
    const edge = edgeBound(s), sc = stepClause(s, qualityName(s.q));
    if (sc) what.push(tr(sc));
    if (s.held.list.length) {
      const names = s.held.list.map(x => `${x.id} ${hz(x.freq)}`).join(', ');
      what.push(trf('{names} averaged', { names }));
    }
    // edge-bound with nothing held: the live step cannot be coarser than the edges, so nothing is drawn less exactly
    const inexact = !edge || s.held.list.length > 0;
    return (
      <div class="lq-banner" role="status" aria-live="polite" data-testid="live-quality-banner">
        <b title={trf('Runs at {speed}.{held}', { speed: runSpeedLong(s.rate, s.sp), held: s.held.list.length ? trf(' Sine sources above {freq} are held at their average.', { freq: hz(s.held.above) }) : '' })}>{edge && !s.held.list.length ? tr(runSpeedShort(s.rate, s.sp)) : tr('Reduced accuracy')} · {qualityName(s.q)}</b>
        <span title={inexact ? trf('Edges and fast detail are drawn rougher in the live view. Simulate{hotkey} always runs the full circuit.', { hotkey: hotkeyParen('sim.simulate') }) : undefined}>{what.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('. ')}.{inexact && s.behind && !edge ? ` ${runSpeedShort(s.rate, s.sp)}.` : ''}</span>
        <button class="mini-btn" onClick={() => setLiveQuality('exact')}>{tr('Back to Exact')}</button>
      </div>
    );
  }
  if (s.behind) {
    return (
      <div class="lq-banner" role="status" aria-live="polite" data-testid="live-quality-banner">
        <b title={trf('Runs at {speed}: too many steps a second for this computer.', { speed: runSpeedLong(s.rate, s.sp) })}>{tr(runSpeedShort(s.rate, s.sp))} · {qualityName(s.q)}</b>
        <span />
        {s.q === 'exact' && <><button class="mini-btn" onClick={() => setLiveQuality('balanced')} title={tr("Raise the live step above the circuit's own: edges and ringing drawn coarser")}>{tr('Balanced')}</button>
          <button class="mini-btn" onClick={() => setLiveQuality('fast')} title={tr('Also hold sine sources too fast for the timebase at their average')}>{tr('Fast')}</button></>}
      </div>
    );
  }
  return null;
}
