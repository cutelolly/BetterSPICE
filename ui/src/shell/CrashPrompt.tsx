// The start-up question after a run that ended without closing: reopen the unsaved circuits, or start fresh (the copies
// are kept for File > Recover unsaved circuits). Asked by state/autosave.ts, desktop and web alike.
import { crashAsk } from '@/state/crashAsk';
import { KEEP_DAYS } from '@/state/crashCore';
import { tr, trf } from '@/i18n/tr';

/** 崩溃恢复询问：在显示层组成完整句子，文档名和副本时间保持原样。 */
export function CrashPrompt() {
  const a = crashAsk.value;
  if (!a) return null;
  const n = a.titles.length;
  const names = n <= 4
    ? a.titles.join(', ')
    : trf('{names} and {count} more', { names: a.titles.slice(0, 4).join(', '), count: n - 4 });
  const title = tr('BetterSPICE did not close properly');
  const what = trf('Last time BetterSPICE ended without closing (a crash, the app was stopped, or the computer lost power). {edits} unsaved edits: {names}. The copies are from {when}.', {
    edits: n === 1 ? trf('One circuit had', {}) : trf('{count} circuits had', { count: n }),
    names,
    when: a.when,
  });
  const choice = trf('Reopen brings back the circuits that were open, with their unsaved edits. Start fresh opens a blank sheet and keeps the copies for {days} days: File > Recover unsaved circuits reopens them.', { days: KEEP_DAYS });
  return (
    <div class="backdrop">
      <div class="dlg update crash-prompt" role="dialog" aria-label={title} data-testid="crash-prompt" data-answer-required>
        <div class="dlg-h"><h2>{title}</h2></div>
        <div class="about-b">
          <p>{what}</p>
          <p class="muted">{choice}</p>
        </div>
        <div class="dlg-f">
          <span class="grow" />
          <button class="btn2" data-testid="crash-fresh" onClick={() => a.answer('fresh')}>{tr('Start fresh')}</button>
          <button class="btn2 pri" data-testid="crash-reopen" onClick={() => a.answer('reopen')}>{tr('Reopen')}</button>
        </div>
      </div>
    </div>
  );
}
