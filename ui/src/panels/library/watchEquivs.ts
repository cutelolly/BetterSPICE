// Attach the catalog's live-view equivalent to vendor subcircuit parts that name a catalog model (`p.modelId`) and carry
// none: circuits saved before the equivalents existed, circuits opened from elsewhere, parts an agent adds. Placing a model
// from the library attaches it directly (ModelDialog placementOf); this covers everything else. The step is bookkeeping, not
// an edit: no undo entry, no activity line, the circuit is not marked changed (the equivalent is saved with the next save).
// Simulate is not affected: it runs the vendor model whatever `p.equiv` says.
// The whole hierarchy is covered: the live view runs every sheet, so a vendor part in a sheet that was never opened ran
// as a generic box until the user went into that sheet.
import { effect } from '@preact/signals';
import { root, updateRootQuietly, activeDoc, pushDocDiag } from '@/state/circuit';
import type { BscDoc } from '@/engine/types';
import { applyOp } from '@/editor/docops';
import { allEquivsRead, ensureAllEquivs, equivOps, lookupIn, needsEquiv, staleEquivs, type EquivRec } from './equivs';
import { loadAliases, resolveAlias } from './aliases';

let seq = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

const subDocs = (d: BscDoc): BscDoc[] => (d.sheets ?? []).flatMap(sh => (sh.doc && typeof sh.doc === 'object' ? [sh.doc as BscDoc] : []));
/** A vendor subcircuit box without its own pins (a hand-written or agent file): the default 4-pin "1 2 3 4" X. */
const needsPinout = (p: BscDoc['parts'][number]) => p.type === 'subckt' && typeof p.p?.modelId === 'string' && p.p.modelId !== '' && p.p.pinout === undefined;
const anyPinout = (d: BscDoc): boolean => d.parts.some(needsPinout) || subDocs(d).some(anyPinout);
const needs = (d: BscDoc): boolean => d.parts.some(needsEquiv) || anyPinout(d) || subDocs(d).some(needs);

/** `d` with the catalog pinout and part number on every such box (as the library places it; the same object when
 *  nothing changes). The pins follow through the editor's own `set pinout` op. */
function withPinouts(d: BscDoc, pinsOf: (id: string) => { pinout: string; title: string } | undefined): BscDoc {
  let out = d;
  for (const p of d.parts) {
    if (!needsPinout(p)) continue;
    const want = pinsOf(String(p.p!.modelId));
    if (!want) continue;
    try {
      out = applyOp(out, { op: 'set', id: p.id, key: 'pinout', value: want.pinout }).doc;
      if (p.p?.title === undefined) out = applyOp(out, { op: 'set', id: p.id, key: 'title', value: want.title }).doc;
    } catch { /* a pinout the box cannot take: it stays as it is */ }
  }
  if (out.sheets?.length) {
    let changed = false;
    const sheets = out.sheets.map(sh => {
      if (!sh.doc || typeof sh.doc !== 'object') return sh;
      const nd = withPinouts(sh.doc as BscDoc, pinsOf);
      if (nd === sh.doc) return sh;
      changed = true;
      return { ...sh, doc: nd };
    });
    if (changed) out = { ...out, sheets };
  }
  return out;
}

let byIdCache: { of: unknown; map: Map<string, { mpn: string; pins?: string[] }> } | null = null;

/** Catalog pinout and part number of a vendor subcircuit id (an old id resolves to its keeper); loads every shard. */
async function pinoutLookup(): Promise<(id: string) => { pinout: string; title: string } | undefined> {
  const [{ loadCatalog, ensureAll, models }, { icPinout }, aliases] = await Promise.all([import('./catalog'), import('./pinroles'), loadAliases()]);
  await loadCatalog();
  await ensureAll();
  // built once per catalog state: a part whose id is not in the catalog keeps asking on every edit
  const all = models.peek();
  if (!byIdCache || byIdCache.of !== all) byIdCache = { of: all, map: new Map(all.filter(m => m.id && m.card === 'subckt' && m.pins?.length).map(m => [m.id!, m])) };
  const byId = byIdCache.map;
  return id => { const m = byId.get(id) ?? byId.get(resolveAlias(id, aliases)); return m ? { pinout: icPinout(m.pins!), title: m.mpn } : undefined; };
}

/** `d` with the equivalents attached at every level (the same object when nothing changes). */
function withEquivs(d: BscDoc, lookup: (id: string) => EquivRec | undefined): BscDoc {
  const ops = equivOps(d.parts, lookup);
  let out = d;
  if (ops.length) {
    const by = new Map(ops.map(o => [o.id, o.value]));
    out = { ...d, parts: d.parts.map(p => (by.has(p.id) ? { ...p, p: { ...(p.p || {}), equiv: by.get(p.id) } } : p)) };
  }
  if (d.sheets?.length) {
    let changed = false;
    const sheets = d.sheets.map(sh => {
      if (!sh.doc || typeof sh.doc !== 'object') return sh;
      const nd = withEquivs(sh.doc as BscDoc, lookup);
      if (nd === sh.doc) return sh;
      changed = true;
      return { ...sh, doc: nd };
    });
    if (changed) out = { ...out, sheets };
  }
  return out;
}

/** Documents (tabs) already checked for stored equivalents the catalog has since replaced. A stored equivalent is never
 *  rewritten behind the user's back: it is part of their file, the live view of a design they may have reviewed would
 *  change on the next open, and Simulate does not depend on it. It is reported once per tab instead, with the way to
 *  take the new one (Assign model again, which replaces the equivalent with the catalog's). */
const staleChecked = new Set<number>();
const hasStored = (d: BscDoc): boolean => d.parts.some(p => p.type === 'subckt' && typeof p.p?.modelId === 'string' && p.p?.equiv != null) || subDocs(d).some(hasStored);

async function reportStale(_r: BscDoc, tab: number) {
  const [all, aliases] = await Promise.all([ensureAllEquivs(), loadAliases()]);
  // not every kind could be read (no catalog here, or a file that failed): a part of a missing kind would read as dropped,
  // so no verdict, and the next change asks again
  if (!Object.keys(all).length || !allEquivsRead()) { staleChecked.delete(tab); return; }
  // the first load takes seconds and the user may have moved on: the warning goes in the active tab's Diagnostics, where it
  // named parts of another circuit and its own tab never showed it. That tab is checked again when it comes back.
  if (activeDoc.peek() !== tab) { staleChecked.delete(tab); return; }
  const stale = staleEquivs(root.peek(), id => lookupIn(all, id, k => resolveAlias(k, aliases)));
  if (!stale.length) return;
  const where = (s: { id: string; sheet: string }) => (s.sheet ? `${s.id} (sheet ${s.sheet})` : s.id);
  const changed = stale.filter(s => s.state === 'changed'), gone = stale.filter(s => s.state === 'gone');
  const list = (a: typeof stale) => a.slice(0, 6).map(where).join(', ') + (a.length > 6 ? ` and ${a.length - 6} more` : '');
  const bits = [changed.length ? `${list(changed)} ${changed.length === 1 ? 'has' : 'have'} a live-view equivalent that the catalog has since refitted` : '', gone.length ? `${list(gone)} ${gone.length === 1 ? 'has' : 'have'} one the catalog no longer lists (the fit was rejected)` : ''].filter(Boolean);
  pushDocDiag({
    severity: 'warning', code: 'W_EQUIV_STALE', message: `${bits.join('; ')}. The live view still runs the stored one.`,
    fix: "Simulate is not affected (it runs the vendor model). To take the catalog's current equivalent, open the part's Assign model dialog and assign the same model again. To keep the stored one, ignore this.",
    parts: stale.map(s => s.id), at: [], time: null, source: 'editor',
  });
}

/** Keep the circuit's vendor subcircuits (on every sheet) supplied with their equivalent (call once at start-up). */
export function watchEquivs(): () => void {
  return effect(() => {
    const r = root.value;
    const mine = ++seq;
    clearTimeout(timer);
    const tab = activeDoc.peek();
    if (!staleChecked.has(tab) && hasStored(r)) {
      staleChecked.add(tab);
      void reportStale(r, tab).catch(() => { staleChecked.delete(tab); /* no equivalents available: no verdict */ });
    }
    if (!needs(r)) return;
    // an edit burst (a drag, a paste) settles first
    timer = setTimeout(async () => {
      try {
        const [all, aliases, pinsOf] = await Promise.all([ensureAllEquivs(), loadAliases(), anyPinout(r) ? pinoutLookup() : null]);
        if (mine !== seq) return;
        const cur = root.peek();
        // the box's own pins first (the equivalent's pins index them)
        const pinned = pinsOf ? withPinouts(cur, pinsOf) : cur;
        updateRootQuietly(withEquivs(pinned, id => lookupIn(all, id, k => resolveAlias(k, aliases))));
      } catch { /* no equivalents available: the part stays a generic box, as before */ }
    }, 150);
  });
}
