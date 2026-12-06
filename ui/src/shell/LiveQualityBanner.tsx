// The banner over the schematic when the live view does not run the circuit exactly at the set timebase: it falls
// behind (any quality), or keeps the timebase with reduced accuracy (Live quality Balanced or Fast). Owner rule
// (2026-11-09): any trade of accuracy for speed must be very clear, and Exact is the default.
import { eng } from './format';
import { liveState, qualityName } from './Timebase';
import { setLiveQuality } from '@/state/sim';
import { hotkeyParen } from './commands';
import { tr, trf } from '@/i18n/tr';

const hz = (v: number) => eng(v, 'Hz', 3);

export function LiveQualityBanner() {
  const s = liveState();
  if (s.reduced) {
    const what: string[] = [];
    if (s.raised) what.push(trf("live step {step} instead of the circuit's {base}", { step: eng(s.d, 's', 3), base: eng(s.b, 's', 3) }));
    if (s.held.list.length) {
      const names = s.held.list.map(x => `${x.id} ${hz(x.freq)}`).join(', ');
      what.push(trf('{names} held at {possessive} average (sine sources above {freq} at {timebase}/s)', {
        names,
        possessive: s.held.list.length === 1 ? tr('its') : tr('their'),
        freq: hz(s.held.above),
        timebase: eng(s.sp, 's', 3),
      }));
    }
    return (
      <div class="lq-banner" role="status" aria-live="polite" data-testid="live-quality-banner">
        <b>{tr('Reduced accuracy · Live quality')} {qualityName(s.q)}</b>
        <span>{what.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('. ')}{tr('. Fast detail in the live view is not exact')}{s.behind ? trf(', and it still runs at {rate}/s', { rate: eng(s.rate, 's', 2) }) : ''}{tr('. Simulate')}{hotkeyParen('sim.simulate')} {tr('always runs the full circuit.')}</span>
        <button class="mini-btn" onClick={() => setLiveQuality('exact')}>{tr('Back to Exact')}</button>
      </div>
    );
  }
  if (s.behind) {
    return (
      <div class="lq-banner" role="status" aria-live="polite" data-testid="live-quality-banner">
        <b>{tr('Slower than the timebase')}</b>
        <span>{tr('The live view runs at')} {eng(s.rate, 's', 2)}{tr('/s, not the')} {eng(s.sp, 's', 3)}{tr('/s set: this circuit needs more steps a second than this computer can run')}{s.q === 'exact' ? '' : trf(', even with Live quality {quality}', { quality: qualityName(s.q) })}.{s.q === 'exact' ? tr(' To keep the timebase, choose a faster Live quality (reduced accuracy).') : ''}</span>
        {s.q === 'exact' && <><button class="mini-btn" onClick={() => setLiveQuality('balanced')} title={tr("Raise the live step above the circuit's own: edges and ringing drawn coarser")}>{tr('Balanced')}</button>
          <button class="mini-btn" onClick={() => setLiveQuality('fast')} title={tr('Also hold sine sources too fast for the timebase at their average')}>{tr('Fast')}</button></>}
      </div>
    );
  }
  return null;
}
