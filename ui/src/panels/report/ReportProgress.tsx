// The report being made: which step, a bar, the time so far and Cancel. Sits over the canvas until the report is saved.
import { reportRun, cancelReport } from './run';
import { isDesktop } from '@/agent/desktop';
import { tr, trf } from '@/i18n/tr';

const secs = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? trf('{seconds} s', { seconds: s }) : trf('{minutes} min {seconds} s', { minutes: Math.floor(s / 60), seconds: String(s % 60).padStart(2, '0') });
};

export function ReportProgress() {
  const r = reportRun.value;
  if (!r) return null;
  // rounded down and held under 100 until the report is ready: a full bar is a finished report
  const pct = r.fraction == null ? null : r.saving ? 100 : Math.min(99, Math.floor(r.fraction * 100));
  const where = r.steps ? trf('Step {step} of {steps}: ', { step: r.step, steps: r.steps }) : '';
  const runs = r.runs > 1 ? trf(' · run {current} of {total}', { current: Math.min(r.runsDone + 1, r.runs), total: r.runs }) : '';
  return (
    <div class="rep-prog" role="status" aria-live="polite" data-testid="report-progress">
      <div class="rep-prog-h">
        <b>{r.saving ? tr('Report ready') : r.cancelling ? tr('Cancelling the report') : tr('Generating report')}</b>
        <span class="rep-prog-t">{secs(r.elapsedMs)}</span>
      </div>
      <div class={'rep-prog-bar' + (pct == null ? ' indet' : '')}><i style={{ width: pct == null ? '30%' : `${pct}%` }} /></div>
      <div class="rep-prog-s">
        <span>{r.saving ? tr(r.stage) : r.cancelling ? tr('It stops after the current step.') : `${where}${tr(r.stage)}${runs}`}</span>
        {pct != null && !r.saving && <span class="rep-prog-p">{pct} %</span>}
      </div>
      {!r.saving && isDesktop() && (
        <div class="rep-prog-f"><button class="btn2 sm" disabled={r.cancelling} onClick={() => void cancelReport()}>{tr('Cancel')}</button></div>
      )}
    </div>
  );
}
