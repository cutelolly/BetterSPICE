// Inspector: Simulation  [In circuit] [Bypassed: open] [Bypassed: short]. Acts on every selected part that can be
// bypassed (one undo step); a short is offered only when all of them have two pins (editor/bypass.ts).
import { selection, doc } from '@/shell/adapters';
import { bypassOf, canBypass, canShort, type BypassMode } from '@/editor/bypass';
import { setBypass } from '@/editor/bypassCmd';
import type { BscPart } from '@/engine/types';
import { hotkeyParen } from '@/shell/commands';
import { tr, trf } from '@/i18n/tr';

export function BypassToggle({ part }: { part: BscPart }) {
  if (!canBypass(part)) return null;
  const sel = selection.value;
  const parts = sel.map(i => doc.value.parts.find(p => p.id === i)).filter((p): p is BscPart => !!p && canBypass(p));
  const list = parts.some(p => p.id === part.id) ? parts : [part];
  const modes = new Set(list.map(p => bypassOf(p)));
  const now: BypassMode | null | 'mixed' = modes.size === 1 ? [...modes][0] : 'mixed';
  const shortOk = list.every(canShort);
  const ids = list.map(p => p.id);
  const many = list.length > 1;
  const btn = (mode: BypassMode | null, label: string, title: string, ok = true) => (
    <button type="button" aria-pressed={now === mode} disabled={!ok} title={title}
      data-bypass={mode ?? 'in'} onClick={() => { if (now !== mode) setBypass(ids, mode); }}>{label}</button>
  );
  return (
    <div class="insp-field insp-bypass">
      <span class="insp-lab" id="lab-bypass">{tr('Simulation')}</span>
      <div class="seg" role="group" aria-labelledby="lab-bypass">
        {btn(null, tr('In circuit'), many ? tr('The selected parts are simulated') : trf('{id} is simulated', { id: part.id }))}
        {btn('open', tr('Bypassed: open'), many ? trf('Leave them out of the simulation, as if not fitted. The nets only they held float{keys}', { keys: hotkeyParen('part.bypass') }) : trf('Leave {id} out of the simulation, as if not fitted. The nets only it held float{keys}', { id: part.id, keys: hotkeyParen('part.bypass') }))}
        {btn('short', tr('Bypassed: short'), shortOk ? (many ? tr('Replace them with a wire between their two pins in the simulation') : trf('Replace {id} with a wire between its two pins in the simulation', { id: part.id })) : tr('Only a two-pin part can be bypassed as a short'), shortOk)}
      </div>
      {now !== null && <span class="insp-note" data-bypass-note>{now === 'mixed' ? tr('The selected parts differ: a choice here sets them all.') : many ? trf('They stay in the drawing, the file and the parts list, but the live view, Simulate, the SPICE export and the report leave them out{join}.', { join: now === 'short' ? tr(' and join the two pins') : '' }) : trf('It stays in the drawing, the file and the parts list, but the live view, Simulate, the SPICE export and the report leave it out{join}.', { join: now === 'short' ? tr(' and join the two pins') : '' })}</span>}
    </div>
  );
}
