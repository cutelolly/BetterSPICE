#!/usr/bin/env node
// Runs `bspice validate` and a transient (the file's sim.simulate stop / maxStep) on example files and prints
// per-probe statistics: min, max, mean and RMS over the last half, and an estimated frequency (zero crossings of the
// last-half mean). Usage: node tools/validate-examples/measure.mjs <file.bsc|dir|slug-substring>...  [--quiet]
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const exe = join(root, 'target/release/bspice.exe');
const args = process.argv.slice(2).filter(argument => !argument.startsWith('--')); const flags = process.argv.slice(2).filter(argument => argument.startsWith('--'));
const files = [];
const walk = (path) => { if (statSync(path).isDirectory()) { for (const entryName of readdirSync(path)) if (entryName !== '_src') walk(join(path, entryName)); } else if (path.endsWith('.bsc')) files.push(path); };
for (const argument of args) { try { walk(argument); } catch { walk(join(root, 'examples')); } }
const sel = args.filter(argument => { try { statSync(argument); return false; } catch { return true; } });
const list = sel.length ? files.filter(file => sel.some(selector => file.includes(selector))) : files;
const formatMeasurementValue = (value) => (Math.abs(value) >= 1e4 || (Math.abs(value) < 1e-2 && value !== 0) ? value.toExponential(2) : value.toFixed(3));
let bad = 0;
for (const file of list) {
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  const validationResult = spawnSync(exe, ['validate', file], { encoding: 'utf8' });
  const diags = validationResult.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  const sim = doc.sim?.simulate || {};
  const stop = sim.stop ?? doc.sim?.dt * 2000;
  const simulatorArgs = ['tran', file, '--stop', String(stop)];
  if (sim.maxStep) simulatorArgs.push('--max-step', String(sim.maxStep));
  const startTime = Date.now();
  const simulationResult = spawnSync(exe, simulatorArgs, { encoding: 'utf8', maxBuffer: 1 << 30 });
  const elapsedMs = Date.now() - startTime;
  let out;
  try { out = JSON.parse(simulationResult.stdout); } catch { out = null; }
  const errs = [...diags, ...(out?.diags || [])].filter(diagnostic => diagnostic.severity === 'error');
  const warns = [...diags, ...(out?.diags || [])].filter(diagnostic => diagnostic.severity !== 'error');
  const flag = !out || errs.length;
  if (flag) bad++;
  console.log(`${flag ? 'BAD' : 'ok '} ${file.replace(root + '\\', '').replace(/\\/g, '/')}  stop=${stop} ${elapsedMs}ms${errs.length ? '  ERR: ' + errs.map(error => error.code + ' ' + error.message).slice(0, 3).join(' | ') : ''}${warns.length ? '  WARN: ' + warns.map(warning => warning.code + ' ' + warning.message).slice(0, 2).join(' | ') : ''}`);
  if (!out || flags.includes('--quiet')) continue;
  const timeSeries = out.series.find(series => series.name === 'time') || null;
  const timeValues = out.t;
  for (const series of out.series) {
    if (!flags.includes('--all') && (series.name.startsWith('I(') || series.name.includes('N@') || series.name === 'V(VCC)' || series.name === 'V(VEE)')) continue;
    const vals = series.values; const sampleCount = vals.length;
    if (!sampleCount) continue;
    const tail = vals.slice(Math.floor(sampleCount / 2));
    let mn = Infinity, mx = -Infinity, sum = 0, sq = 0;
    for (const sample of tail) { mn = Math.min(mn, sample); mx = Math.max(mx, sample); sum += sample; sq += sample * sample; }
    const mean = sum / tail.length;
    let cross = 0; for (let sampleIndex = 1; sampleIndex < tail.length; sampleIndex++) if ((tail[sampleIndex - 1] - mean) * (tail[sampleIndex] - mean) < 0) cross++;
    const timeSpan = timeValues ? (timeValues[sampleCount - 1] - timeValues[Math.floor(sampleCount / 2)]) : 0;
    const frequency = timeSpan > 0 ? cross / 2 / timeSpan : 0;
    console.log(`     ${series.name.padEnd(12)} min ${formatMeasurementValue(mn).padStart(9)} max ${formatMeasurementValue(mx).padStart(9)} mean ${formatMeasurementValue(mean).padStart(9)} rms ${formatMeasurementValue(Math.sqrt(sq / tail.length)).padStart(9)}${frequency ? ' f~' + formatMeasurementValue(frequency) + 'Hz' : ''}`);
  }
}
console.log(`${list.length} files, ${bad} bad`);
process.exit(bad ? 1 : 0);
