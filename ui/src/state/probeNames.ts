// Naming a probe (Inspector field, double-click on its schematic tag or its legend entry in the scope / Analysis view):
// one undo step that sets probe.name (engine/probeName.ts). Every view reads the name from the probe, so they all change
// at once without a new run. An empty name, or the automatic one, takes the name off.
import type { BscProbe } from '@/engine/types';
import { nameClash, renameOps } from '@/engine/probeName';
import { applyOps, doc } from './circuit';
import { showToast } from './ui';
import { trf } from '@/i18n/tr';

/** Give probe `pr` the name `to` (one undo step); a name another probe shows too gets a warning. */
export function renameProbe(pr: BscProbe, to: string): void {
  const probes = doc.peek().probes;
  const ops = renameOps(probes, pr, to);
  if (!ops.length) return;
  const nm = to.trim();
  applyOps(ops as any, 'user', { summary: ops[0].value ? `Named probe ${pr.label} "${nm}"` : `Probe ${pr.label} back to its automatic name` });
  const clash = nm ? nameClash(doc.peek().probes, doc.peek().probes.find(q => q.label === pr.label) ?? pr, ops[0].value ?? nm) : null;
  if (clash) {
    const prefix = 'Another probe is called ';
    const problem = clash.startsWith(prefix) ? trf('Another probe is called {name}', { name: clash.slice(prefix.length) }) : clash;
    showToast(trf('{problem}. Two probes with one name are hard to tell apart.', { problem }), 5000, { kind: 'warn' });
  }
}
