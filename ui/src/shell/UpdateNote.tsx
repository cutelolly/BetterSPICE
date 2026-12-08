// The first-run note about the update check (privacy, docs/PRIVACY.md): what the app asks, and the switch to turn it off,
// and the one other thing that can leave the PC: a bug report the user sends from Help > Report a problem.
// Shown on the Welcome card of the desktop window only; the same switch is Help > Check for updates automatically.
import { isDesktop } from '@/agent/desktop';
import { isBrowserMode } from '@/shell/browserMode';
import { autoCheck, setAutoCheck } from './Updates';
import { t } from '@/i18n';
import { tr } from '@/i18n/tr';

export function UpdateNote() {
  if (!isDesktop() || isBrowserMode()) return null;
  return (
    <div class="tut-privacy" data-testid="update-note">
      <label><input type="checkbox" checked={autoCheck.value} onChange={e => setAutoCheck((e.currentTarget as HTMLInputElement).checked)} /> {t('updates.autoCheck')}</label>
      <span class="muted"> {tr('Automatic update checks are off by default. If you turn them on, BetterSPICE reads a signed file on bspicesim.com at most once a day and asks GitHub only when that site does not answer. The request carries no circuit, file or personal data, only the program name BetterSPICE-Update. Help > Check for updates still asks only when you choose it. Reports and suggestions send only after you press Send, and optional AI suggestions contact a configured service only when you request them.')}</span>
    </div>
  );
}
