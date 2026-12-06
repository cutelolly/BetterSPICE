// The plain-language note for a model that differs from its own vendor's datasheet (see datasheetMismatch.ts), used where a
// user reads about the model: the Assign model preview and the inspector's Model section. Calm on purpose: no colour
// beyond the info tint, no modal, nothing that makes the circuit look broken.
import type { ComponentChildren } from 'preact';
import { figureText, type Mismatch } from './datasheetMismatch';
import { tr } from '@/i18n/tr';

export function DatasheetNote({ rec, actions }: { rec: Mismatch; actions?: ComponentChildren }) {
  const d = rec.datasheet;
  return (
    <div class="dsn" role="note" data-ds-note>
      <div class="dsn-h"><span class="dsm">{tr('≠ datasheet')}</span><b>{tr('Differs from the')} {d.vendor} {tr('datasheet')}</b></div>
      <ul>{rec.figures.map((f, i) => <li key={i}>{figureText(f)}.</li>)}</ul>
      <p>{tr('The model is')} {rec.modelVendor}{tr("'s and the sheet is")} {d.document}, {d.rev}{tr('. Sheets of other makers for the same part can differ, so this is a note, not a fault. It does not change a run.')}</p>
      <p class="dsn-how">{tr('To change it: in Assign model, open Model text and choose Edit a copy of this model (the copy is kept in your circuit, Simulate runs it, and the vendor file is untouched). Or pick another model, build one from datasheet values (Quick model, where the part offers it), or remove the vendor model.')}</p>
      {actions}
    </div>
  );
}
