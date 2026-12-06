// The Digits control of the plots (Analysis legend strip, Split, pop-outs, each live scope's header): − and + step the significant digits
// of the readouts from 3 to 9, a click on the number goes back to Auto. One shared setting (readDigits.ts says why).
import { readDigits, stepDigits, DIGITS_MIN, DIGITS_MAX } from './readDigits';
import { t } from '@/i18n';
import './digits.css';

export function DigitsControl() {
  const d = readDigits.value;
  const set = (v: number) => { readDigits.value = v; };
  const label = d ? t('analysis.digitsSetTip', { count: d }) : t('analysis.digitsAuto');
  const tip = d ? label : t('analysis.digitsAutoTip', { min: DIGITS_MIN, max: DIGITS_MAX });
  return (
    <span class="dig-ctl" role="group" aria-label={t('analysis.readoutDigits')} title={t('analysis.digitsTip')}>
      <button class="dig-b" aria-label={t('analysis.fewerDigits')} title={t('analysis.fewerDigits')} disabled={d === DIGITS_MIN} onClick={() => set(stepDigits(d, -1))}>−</button>
      <button class={'dig-v' + (d ? ' set' : '')} aria-label={label} title={tip}
        onClick={() => set(0)} onWheel={e => { e.preventDefault(); set(stepDigits(d, e.deltaY < 0 ? 1 : -1)); }}>
        <span class="dig-l">{t('analysis.digits')}</span>{d ? d : t('common.auto')}
      </button>
      <button class="dig-b" aria-label={t('analysis.moreDigits')} title={t('analysis.moreDigits')} disabled={d === DIGITS_MAX} onClick={() => set(stepDigits(d, 1))}>+</button>
    </span>
  );
}
