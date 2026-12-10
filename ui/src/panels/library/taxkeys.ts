// Hotkeys suggested by the taxonomy (docs/CATEGORIES.md): registered as place commands when the key is free
// (no shell command, no editor key, and not a Shift+letter the editor's case-insensitive letter keys would catch)
// and the part type exists in the editor catalog. docs/HOTKEYS.md and its conflict check pick them up.
import { CATALOG, EDITOR_KEYS } from '@/editor';
import { allCommands, registerAll, type Command } from '@/shell/commands';
import { placeOrTurn } from './place';
import { families, loadTaxonomy } from './taxonomy';

const norm = (k: string) => {
  const p = k.split('+').map(s => s.trim()); const key = p.pop()!;
  return [...['Ctrl', 'Alt', 'Shift'].filter(m => p.includes(m)), key.length === 1 ? key.toUpperCase() : key].join('+');
};

export async function registerTaxonomyHotkeys() {
  await loadTaxonomy();
  const taken = new Set<string>();
  for (const c of allCommands()) for (const k of (c.hotkey ?? '').split(' / ')) if (k) taken.add(norm(k));
  const editorKeys = new Set(EDITOR_KEYS.flatMap(e => e.keys.split(' / ')).map(norm));
  const cmds: Command[] = [];
  for (const f of families.value) for (const s of f.subcategories) {
    if (!s.hotkey || !s.hotkey_suggested || !s.parts.length) continue;
    const key = norm(s.hotkey), p = s.parts[0];
    const m = /^Shift\+([A-Z])$/.exec(key);
    if (taken.has(key) || editorKeys.has(key) || (m && editorKeys.has(m[1])) || !CATALOG[p.type]) continue;
    taken.add(key);
    cmds.push({ id: `place.tax.${s.id}`, label: s.label, hotkey: key,
      // no "/" in the path: "Classic 74xx / 4000 packages" became a fly-out "Classic 74xx" holding one "4000 packages"
      menuPath: 'Place/' + s.label.replace(/\//g, '-'), group: 5,
      run: () => placeOrTurn(p.type, p.variant) });
  }
  if (cmds.length) registerAll(cmds);
}
