// Help > Keyboard shortcuts: every command with its key, grouped by menu, searchable. Each row has an Edit button (the
// next key combination you press becomes the key, Esc cancels, Backspace clears), a Reset when the key differs from the
// default, and "Reset all to defaults" is at the top. Your changes are saved with the other preferences (only the
// differences from the defaults, see keyOverrides in commands.ts). A key another program on this PC holds as a global hotkey
// (heldKeys.ts) is marked, and a key picked here is checked at once.
import { useEffect, useState } from 'preact/hooks';
import { closeDialog } from '@/state/ui';
import {
  allCommands, bindingChanged, captureNextKey, commandsVersion, eventToHotkey, hotkeyOf, keyOverrides, keysOf, menuCommands,
  reservedReason, resetAllBindings, resetBinding, setBinding, type Command,
} from './commands';
import { MENUS } from './MenuBar';
import { EDITOR_KEYS } from '@/editor/keys';
import { checkKey, heldKeys, isHeld, HELD_TEXT } from './heldKeys';
import { t as tr } from '@/i18n';
import { trf } from '@/i18n/tr';
import { commandLabel, menuTitle } from '@/i18n/commands';

/** A command whose key the app keeps (Esc and the like): shown, not editable */
const fixedReason = (c: Command): string | null => {
  if (c.scope === 'dialog') return tr('Esc always cancels and closes');
  for (const k of keysOf(c.defaultHotkey)) { const r = reservedReason(k); if (r) return tr(r); }
  return null;
};

/** keys the canvas reads itself and nothing else can take: listed so the page says everything */
const FIXED_ROWS: { keys: string; action: string; why: string }[] = [
  { keys: 'Esc', action: 'Cancel, back to the select tool, clear the selection, close a dialog', why: 'always cancels' },
  { keys: 'F1', action: 'Open the user guide at the thing under the mouse', why: 'help key' },
  { keys: 'Hold Space + drag', action: 'Pan the sheet (a tap that panned does not rotate)', why: 'tied to Space' },
  { keys: 'Arrow keys', action: 'Nudge the selection 1 grid (Shift: 5)', why: 'canvas navigation' },
  { keys: 'Tab', action: 'While placing a ground: next ground domain', why: 'canvas navigation' },
  { keys: 'Backspace', action: 'Leave the open child sheet when nothing is selected', why: 'tied to Delete' },
  { keys: 'Ctrl+Shift+R', action: 'Reload (blocked, it would throw the circuit away)', why: 'blocked' },
];

/** the `when` of a canvas key row as the page says it */
const WHEN: Record<string, string> = { placing: 'while placing', selection: 'while something is selected', 'placing a ground': 'while placing a ground', 'Split view': 'in the Split view', 'probe tool': 'with the probe tool' };

type Pending = { id: string; key: string; clash: Command[] };

/** Every shortcut grouped by menu, with a filter (label or key: "zoom", "ctrl+shift") and the editing controls. */
export function Shortcuts() {
  commandsVersion.value;
  keyOverrides.value;
  heldKeys.value;
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  // while a row waits for its key, the next key press comes here instead of running a command (commands.ts)
  useEffect(() => {
    if (!editing) return;
    const id = editing;
    captureNextKey(e => {
      const hk = eventToHotkey(e);
      if (!hk) return;
      if (hk === 'Esc') { setEditing(null); setNote(null); return; }
      const key = hk === 'Backspace' ? '' : hk;
      const r = setBinding(id, key);
      if (r.ok) { setEditing(null); setNote(null); warnIfHeld(id, key); return; }
      if (r.conflicts) { setEditing(null); setPending({ id, key, clash: r.conflicts }); return; }
      setNote({ id, text: r.why ? tr(r.why) : tr('That key cannot be used') });
    });
    return () => captureNextKey(null);
  }, [editing]);
  // the page is closed or the list redrawn without an open capture
  useEffect(() => () => captureNextKey(null), []);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...s: string[]) => { const t = s.join(' ').toLowerCase(); return words.every(w => t.includes(w)); };
  const cmds = allCommands().filter(c => hit(c.label, c.hotkey ?? '', c.defaultHotkey ?? '', c.menuPath ?? ''));
  // each menu's rows in its menu order (registration order put Next tab first under View, Create subcircuit before Select all)
  const groups = [...MENUS.map(m => ({ m: m as string, list: menuCommands(m).filter(c => cmds.includes(c)) })), { m: 'Other', list: cmds.filter(c => !c.menuPath && c.scope !== 'dialog') }].filter(g => g.list.length);
  const fixed = FIXED_ROWS.filter(k => hit(k.action, k.keys, 'fixed'));
  const canvas = EDITOR_KEYS.filter(k => (k.when || /(wheel|drag|click|pinch|scroll|arrow)/i.test(k.keys)) && !FIXED_ROWS.some(f => f.keys === k.keys) && hit(k.action, k.keys));
  const changed = Object.keys(keyOverrides.peek()).length;

  // the key just picked: another program may hold it (asked now, the answer comes in a moment)
  const warnIfHeld = (id: string, key: string) => { if (key) void checkKey(key).then(h => { if (h) setNote({ id, text: `${key}: ${tr(HELD_TEXT)}` }); }); };
  const edit = (id: string) => { setPending(null); setNote(null); setEditing(editing === id ? null : id); };
  const row = (c: Command) => {
    const fx = fixedReason(c), keys = keysOf(c.hotkey), isEd = editing === c.id, differs = bindingChanged(c.id);
    return (
      <div key={c.id} class={'keys-r' + (isEd ? ' editing' : '')}>
        <span class="keys-l" title={c.id}>{commandLabel(c)}</span>
        <span class="keys-k">
          {isEd ? <span class="keys-wait" role="status">{tr('shortcuts.pressKeys')}</span>
            : keys.length ? keys.map(k => <kbd key={k} class={isHeld(k) ? 'held' : undefined} title={isHeld(k) ? tr(HELD_TEXT) : undefined}>{k}</kbd>) : <span class="keys-none">{tr('shortcuts.noKey')}</span>}
          {!isEd && !fx && <button class="btn2 sm" aria-label={trf('Edit the key of {name}', { name: commandLabel(c) })} onClick={() => edit(c.id)}>{tr('Edit')}</button>}
          {isEd && <button class="btn2 sm" onClick={() => edit(c.id)}>{tr('Cancel')}</button>}
          {!isEd && differs && <button class="btn2 sm" aria-label={trf('Reset the key of {name} to {key}', { name: commandLabel(c), key: c.defaultHotkey || tr('no key') })} title={trf('Back to {key}', { key: c.defaultHotkey || tr('no key') })} onClick={() => resetBinding(c.id)}>{tr('shortcuts.reset')}</button>}
          {fx && <span class="keys-fix" title={fx}>{tr('shortcuts.fixed')}</span>}
        </span>
        {note?.id === c.id && <div class="keys-msg warn" role="alert">{note.text}</div>}
        {!isEd && note?.id !== c.id && keys.filter(k => isHeld(k)).map(k => <div key={'held' + k} class="keys-msg warn keys-held">{k}: {tr(HELD_TEXT)}</div>)}
        {pending?.id === c.id && (
          <div class="keys-msg" role="alert">
            {trf('{key} is already {commands}. Replace moves it here and leaves {target} without it.', {
              key: pending.key || tr('That key'),
              commands: pending.clash.map(x => commandLabel(x)).join(tr(' and ')),
              target: pending.clash.length > 1 ? tr('those commands') : tr('that command'),
            })}
            <span class="keys-act"><button class="btn2 sm pri" onClick={() => { setBinding(pending.id, pending.key, true); warnIfHeld(pending.id, pending.key); setPending(null); }}>{tr('Replace')}</button><button class="btn2 sm" onClick={() => setPending(null)}>{tr('Cancel')}</button></span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div class="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div class="dlg keys" role="dialog" aria-label={tr('shortcuts.title')}>
        <div class="dlg-h"><h2>{tr('shortcuts.title')}</h2>
          <label class="srch keys-q"><input placeholder={tr('shortcuts.filter')} aria-label={tr('shortcuts.filterLabel')} value={q} onInput={e => setQ((e.currentTarget as HTMLInputElement).value)} /></label>
          {confirmAll
            ? <span class="keys-confirm" role="alert">{changed === 1 ? tr('shortcuts.confirmOne') : tr('shortcuts.confirmAll', { count: String(changed) })}
                <button class="btn2 sm pri" onClick={() => { resetAllBindings(); setConfirmAll(false); setPending(null); setNote(null); }}>{tr('shortcuts.resetAllKeys')}</button>
                <button class="btn2 sm" onClick={() => setConfirmAll(false)}>{tr('Cancel')}</button></span>
            : <button class="btn2 sm" disabled={!changed} title={changed ? tr('shortcuts.changed', { count: String(changed) }) : tr('shortcuts.everyDefault')} onClick={() => setConfirmAll(true)}>{tr('shortcuts.resetAll')}</button>}
          <span class="x">{tr('Edit changes a key · Esc closes')}{hotkeyOf('palette') ? trf(' · {key} searches every command', { key: hotkeyOf('palette').replace(/\+/g, ' ') }) : ''}</span></div>
        <div class="keys-b">
          {groups.map(g => (
            <div key={g.m} class="keys-g">
              <h4>{g.m === 'Other' ? tr('Other') : menuTitle(g.m)}</h4>
              {g.list.map(row)}
            </div>
          ))}
          {!groups.length && !canvas.length && !fixed.length && <div class="empty">{tr('shortcuts.noMatch', { q })}</div>}
          {canvas.length > 0 && <div class="keys-g">
            <h4>{tr('shortcuts.canvas')}</h4>
            {canvas.map(k => {
              const live = k.cmds ? k.cmds.map(hotkeyOf).filter(Boolean).join(' / ') : '';
              return <div key={k.keys + k.action} class="keys-r"><span class="keys-l">{tr(k.action)}{k.when ? ` (${tr(WHEN[k.when] ?? `while ${k.when}`)})` : ''}</span><span class="keys-k"><kbd>{live || k.keys}</kbd></span></div>;
            })}
          </div>}
          {fixed.length > 0 && <div class="keys-g">
            <h4>{tr('shortcuts.fixedKeys')}</h4>
            {fixed.map(k => <div key={k.keys} class="keys-r"><span class="keys-l">{tr(k.action)}</span><span class="keys-k"><kbd>{k.keys}</kbd><span class="keys-fix" title={tr(k.why)}>{tr('shortcuts.fixed')}</span></span></div>)}
          </div>}
        </div>
      </div>
    </div>
  );
}

