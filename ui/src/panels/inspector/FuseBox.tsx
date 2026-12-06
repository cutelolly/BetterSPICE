// Inspector: the state of a fuse, breaker or resettable fuse (PPTC) and the hand that replaces or resets it
// (editor/fuseState.ts). A one-time fuse stays open until Replace fuse, a breaker until Reset breaker; a thermostat
// and a PPTC close again on their own once they cool, so they only say so.
import { readoutFrame } from '@/state/sim';
import { eng } from '@/shell/format';
import type { BscPart } from '@/engine/types';
import { replaceFuse, resetAction, runBlownAt, openWord } from '@/editor/fuseState';
import { tr, trf } from '@/i18n/tr';

export function FuseBox({ part }: { part: BscPart }) {
  const f = readoutFrame.value;
  const ex = f?.extra?.[part.id] as Record<string, number> | undefined;
  const pptc = part.type === 'pptc';
  const open = (ex?.[pptc ? 'tripped' : 'blown'] ?? 0) >= 0.5;
  const startsBlown = !pptc && Number(part.p?.blown ?? 0) >= 0.5;
  const runAt = runBlownAt(part.id);
  const act = resetAction(part);
  const word = openWord(part).toLowerCase();
  let text: string;
  if (open) {
    text = pptc ? tr('Tripped. It resets by itself once the fault is removed and it cools.')
      : part.variant === 'thermostat' ? tr('Open. It closes again once it cools below its closing temperature.')
        : part.variant === 'breaker' ? tr('Tripped. It stays open until you reset it.') : trf('{state}. It stays open until you replace it.', { state: tr(word[0].toUpperCase() + word.slice(1)) });
  } else if (runAt !== undefined) text = trf('{state} in the last Simulate run at {time}.', { state: pptc ? tr('Tripped') : tr(word[0].toUpperCase() + word.slice(1)), time: isFinite(runAt) ? eng(runAt, 's') : tr('some time') });
  else if (startsBlown) text = tr('Starts blown.');
  else text = f ? (pptc ? tr('Conducting.') : tr('Intact.')) : (pptc ? tr('Resets by itself after a trip.') : tr('Intact.'));
  const hot = open || startsBlown || runAt !== undefined;
  return (
    <div class={`insp-fuse${hot ? ' open' : ''}`} data-fuse-state={open ? 'open' : runAt !== undefined ? 'run' : startsBlown ? 'starts-blown' : 'ok'}>
      <span class="insp-fuse-t" role="status">{text}</span>
      {act && <button type="button" class={`insp-btn sm${hot ? ' insp-fuse-go' : ''}`} onClick={() => replaceFuse(part.id)} title={act === 'Reset breaker' ? tr('Close the breaker again (cold)') : tr('Put in a new fuse of the same rating')}>{tr(act)}</button>}
    </div>
  );
}
