// ngspice's names of independent-source parameters (PULSE: td tr tf pw per; SIN / SFFM / AM: vo va td fc) and the
// BetterSPICE key each means. A file that carries them (hand-written, converted from a netlist, an agent's set) is read
// with them under BetterSPICE's names when it opens (editor/docops.ts normalizeDoc), as bs-engine reads it
// (params.rs SPICE_ALIASES; the same table is crates/bs-engine/src/spice_aliases.json, ui/tests/spice-names.test.mjs). A
// key the part also sets under its own name stays as it is (the own name wins). HX4-14.
export const SPICE_ALIASES: Record<string, Record<string, string>> = {
  vpulse: { td: 'delay', tr: 'rise', tf: 'fall', pw: 'width', per: 'period' },
  vsin: { vo: 'offset', va: 'amp', td: 'delay', fc: 'freq' },
  isin: { vo: 'offset', va: 'amp', td: 'delay', fc: 'freq' },
};

/** The parameters with ngspice's names read as BetterSPICE's, or the same object when there is nothing to rename. */
export function withSpiceNames<P extends Record<string, unknown>>(type: string, parameters: P | undefined): P | undefined {
  const aliases = SPICE_ALIASES[type];
  if (!aliases || !parameters) return parameters;
  if (!Object.keys(parameters).some(key => aliases[key] && !(aliases[key] in parameters))) return parameters;
  const renamed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parameters)) renamed[aliases[key] && !(aliases[key] in parameters) ? aliases[key] : key] = value;
  return renamed as P;
}
