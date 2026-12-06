// The words of the unsaved-work question, kept as the window's own close prompt has them (src-tauri desktop.rs close_prompt).
import { tr, trf } from '@/i18n/tr';

/** The window's own close-prompt wording for these unsaved tabs. */
export function unsavedMessage(titles: string[]): string {
  const what = titles.length === 0
    ? tr('The circuit has unsaved changes.')
    : titles.length === 1
      ? trf('{name} has unsaved changes.', { name: titles[0] })
      : trf('{count} circuits have unsaved changes: {names}.', { count: titles.length, names: titles.join(', ') });
  return `${what}\n\n${tr('Save before closing BetterSPICE?')}`;
}
