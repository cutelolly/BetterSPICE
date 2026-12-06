// Axis tick labels and readout digits (owner, 0.8.0): zoomed into an OPA2990 output near 15 V the Y ticks all read
// "79922634 V" (12 identical digits, cut off at the left), and the readouts showed 15.06 V and 15.05 V with no way to see
// more. Ticks must always differ (an offset when the span is tiny next to the value), readouts take a digits setting.
// Run: node --test ui/tests/axis-digits.test.mjs
import { register } from 'node:module';
register('./ts-hooks.mjs', import.meta.url);
const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { eng } = await import('../src/shell/format.ts');
const { niceTicks } = await import('../src/panels/analysis/decimate.ts');
const { tickLabels, tickDigits, frequencyRangeLabels, OFFSET_DIGITS } = await import('../src/panels/analysis/axisLabels.ts');
const { readDigits, readout, stepDigits } = await import('../src/shell/readDigits.ts');

const plain = s => s.replace(/⁠/g, '').replace(/ /g, ' ');
const distinct = l => new Set(l).size === l.length;
/** The value a label stands for: base + offset, or the label itself (engineering text, "−" minus). */
const SI = { a: 1e-18, f: 1e-15, p: 1e-12, n: 1e-9, 'µ': 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12 };
const valueOf = (label, unit) => {
  const t = plain(label).replace('−', '-').trim();
  // (an offset in dB or degrees far below one is written "+1.6e-9", its unit on the base)
  if (/^[-+][0-9.]+e-?\d+$/.test(t)) return Number(t);
  const m = new RegExp(`^([-+]?[0-9.]+(?:e-?\\d+)?)\\s*([afpnµmkMGT]?)${unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).exec(t);
  assert.ok(m, `"${t}" is not a number in ${unit}`);
  return Number(m[1]) * SI[m[2]];
};
/** Every label tells its tick: within half a step of it, read back as base + offset. */
function checkAxis(lo, hi, n, unit) {
  const t = niceTicks(lo, hi, n);
  assert.ok(t.length >= 2, `${lo}..${hi}: ${t.length} ticks`);
  const r = tickLabels(t, unit);
  assert.ok(distinct(r.labels), `${lo}..${hi} ${unit}: labels repeat: ${r.labels.map(plain).join(' | ')}`);
  const step = t[1] - t[0];
  for (const [i, l] of r.labels.entries()) {
    const v = (r.base ? r.baseValue : 0) + valueOf(l, unit);
    assert.ok(Math.abs(v - t[i]) <= step * 0.5, `${plain(r.base ?? '')} ${plain(l)} = ${v}, tick ${t[i]} (step ${step})`);
    if (!r.base) assert.ok(plain(l).replace(/[^0-9]/g, '').replace(/^0+/, '').length <= 12, `plain label too long: ${plain(l)}`);
  }
  if (r.base) {
    // the base reads as a number in the unit too, and every offset is short (a few digits, a sign, a prefix)
    assert.ok(Math.abs(valueOf(r.base, unit) - r.baseValue) <= Math.abs(step), `base ${plain(r.base)} against ${r.baseValue}`);
    for (const l of r.labels) assert.ok(/^[+−]/.test(plain(l)) && plain(l).replace(/e-?\d+$/, '').replace(/[^0-9]/g, '').replace(/^0+/, '').length <= 4, `offset label ${plain(l)}`);
  }
  return r;
}

test('the owner\'s case: 15.0579922634 V varying by microvolts gives distinct, readable ticks (an offset)', () => {
  const r = checkAxis(15.057986373901366, 15.057998542785645, 12, 'V');
  assert.equal(plain(r.base), '15.0579 V');
  assert.deepEqual(r.labels.map(plain), ['+88 µV', '+90 µV', '+92 µV', '+94 µV', '+96 µV', '+98 µV']);
});

test('nanovolts and picoseconds on a large value, both signs', () => {
  checkAxis(15.057991958954856, 15.05799228595149, 12, 'V');
  checkAxis(-15.05799228595149, -15.057991958954856, 12, 'V');
  const x = checkAxis(8.659338807204062e-5, 8.659343084981485e-5, 8, 's');
  assert.match(plain(x.base), /µs$/);
  assert.ok(x.labels.every(l => /ps$/.test(plain(l))), x.labels.map(plain).join(' | '));
  checkAxis(1e6, 1e6 + 0.003, 6, 'Hz');
  checkAxis(-2.5e-3 - 4e-9, -2.5e-3 + 4e-9, 8, 'A');
});

test('ordinary axes keep their plain labels (no offset) as before', () => {
  for (const [lo, hi, u] of [[0, 2e-4, 's'], [-1e-6, 1e-6, 'A'], [-0.0012, 0.0011, 'V'], [15.0498, 15.0586, 'V'], [0, 5, 'V'], [-12, 12, 'V'], [1e3, 1e6, 'Hz'], [-180, 180, '°'], [-60, 6, 'dB']]) {
    const r = checkAxis(lo, hi, 8, u);
    assert.equal(r.base, null, `${lo}..${hi} ${u}: ${plain(r.base ?? '')}`);
    // the labels the axis drew before this change: eng() with the digits the step needs
    const t = niceTicks(lo, hi, 8);
    assert.deepEqual(r.labels, t.map(v => eng(v, u, tickDigits(t))));
  }
  assert.deepEqual(tickLabels(niceTicks(0, 2e-4, 8), 's').labels.map(plain), ['0 s', '25 µs', '50 µs', '75 µs', '100 µs', '125 µs', '150 µs', '175 µs', '200 µs']);
  assert.deepEqual(tickLabels(niceTicks(15.0498, 15.0586, 12), 'V').labels.map(plain).slice(0, 3), ['15.05 V', '15.051 V', '15.052 V']);
});

test('dB and degrees, which eng writes with fixed decimals, still get distinct ticks on a fine step', () => {
  const r = checkAxis(-3.0105, -3.0101, 6, 'dB');
  assert.deepEqual(r.labels.map(plain), ['-3.0104 dB', '-3.0103 dB', '-3.0102 dB', '-3.0101 dB']);
  checkAxis(-45.00012, -45.00002, 6, '°');
  // the same bug in a Bode plot (B3-16 analysis-ac scene): a flat -6.0206 dB with 1e-9 dB of solver noise printed
  // "-6.02 dB" on all four ticks
  const r2 = checkAxis(-6.0206000019, -6.0206000009, 6, 'dB');
  assert.ok(r2.base && r2.labels.every(l => plain(l).length <= 8), r2.labels.map(plain).join(' | '));
});

test('dB and degrees: labels that differ are still exact, plain ticks near 0 far below one, bases below 1e-12 (hunt HN1)', () => {
  // eng writes dB and degrees with 1 or 2 decimals whatever the step: ticks 35.80 and 35.85 dB read "35.8 dB" and
  // "35.9 dB" (the second a whole step off), phase 688 and 688.5 read "688°" and "689°", -0.005 and -0.004 dB "-0.01 dB"
  // and "0 dB". They differ, so they were drawn.
  assert.deepEqual(checkAxis(35.799824208522175, 35.85771785352341, 2, 'dB').labels.map(plain), ['35.80 dB', '35.85 dB']);
  assert.deepEqual(checkAxis(687.5804442105934, 688.8246233642715, 4, '°').labels.map(plain), ['688.0°', '688.5°']);
  checkAxis(-0.00597364982435146, -0.003578950858730584, 4, 'dB');
  checkAxis(-2.5374968413651935, -2.5296555019335543, 3, '°');
  // a phase with 1e-12° of solver noise around zero (fitRange pads it to 2.9e-12°): ticks 5e-13 apart printed
  // "0.000000000002°" three times (12 decimals at most), now one exponent
  const z = checkAxis(1.24e-13, 2.676e-12, 5, '°');
  assert.ok(z.labels.every(l => plain(l).length <= 9), z.labels.map(plain).join(' | '));
  // a flat dB trace near zero with round-off: the base was cut to 12 decimals (-0.000000779029 dB) under offsets of 1e-15
  checkAxis(-7.790289452022229e-7, -7.790289452022229e-7 + 5e-14, 4, 'dB');
  checkAxis(0.0026958007975072785, 0.002695800797516286, 7, 'dB');
});

test('labels too wide for the axis switch to an offset, also below OFFSET_DIGITS', () => {
  const t = niceTicks(15.05, 15.06, 6);
  assert.equal(tickLabels(t, 'V').base, null);
  const r = tickLabels(t, 'V', { fits: s => plain(s).length <= 6 });
  assert.equal(plain(r.base), '15 V');
  assert.ok(distinct(r.labels));
  assert.ok(OFFSET_DIGITS >= 5 && OFFSET_DIGITS <= 7);
});

test('niceTicks: evenly spaced, inside the range, also far below the value (no running-sum drift, no endless loop)', () => {
  for (const [lo, hi] of [[15.057986373901366, 15.057998542785645], [1e9, 1e9 + 1e-6], [-7.5e-3, -7.4999e-3], [0, 1e-15], [15, 15 + 4e-15]]) {
    const t = niceTicks(lo, hi, 10);
    assert.ok(t.length >= 1 && t.length <= 33, `${lo}..${hi}: ${t.length}`);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1], `${lo}..${hi}: not ascending at ${i}`);
    assert.ok(t[0] >= lo - (hi - lo) * 1e-6 && t[t.length - 1] <= hi + (hi - lo) * 1e-6 + 1e-300, `${lo}..${hi}: ${t[0]}..${t[t.length - 1]}`);
  }
  assert.deepEqual(niceTicks(0, 1, 5), [0, 0.2, 0.4, 0.6000000000000001, 0.8, 1]);
});

test('eng: `keep` holds trailing zeros, the prefix rolls over at the digits asked for', () => {
  assert.equal(plain(eng(15.058, 'V', 6)), '15.058 V');
  assert.equal(plain(eng(15.058, 'V', 6, true)), '15.0580 V');
  assert.equal(plain(eng(15.0579922634, 'V', 9, true)), '15.0579923 V');
  assert.equal(plain(eng(-2.5e-6, 'A', 5, true)), '-2.5000 µA');
  assert.equal(plain(eng(4.7e-9, 'F', 3, true)), '4.70 nF');
  assert.equal(plain(eng(999.9999, 'V', 6, true)), '1.00000 kV');
  assert.equal(plain(eng(999.96, 'V', 6, true)), '999.960 V');
  assert.equal(plain(eng(0.9996, 'V', 4)), '999.6 mV');
  assert.equal(plain(eng(0.9996, 'V', 3)), '1 V');
  assert.equal(plain(eng(-3.0103, 'dB', 6, true)), '-3.01030 dB');
  assert.equal(plain(eng(-3.0103, 'dB')), '-3.01 dB');
  assert.equal(plain(eng(45.5, '°', 5, true)), '45.500°');
  assert.equal(plain(eng(0, 'V', 6, true)), '0 V');
});

test('readout: Auto keeps each readout\'s default, a number gives that many digits everywhere, stored values unchanged', () => {
  const v = 15.0579922634;
  readDigits.value = 0;
  assert.equal(plain(readout(v, 'V', 4)), '15.06 V');
  assert.equal(plain(readout(v, 'V', 3)), '15.1 V');
  for (const [d, want] of [[3, '15.1 V'], [5, '15.058 V'], [6, '15.0580 V'], [7, '15.05799 V'], [9, '15.0579923 V']]) {
    readDigits.value = d;
    assert.equal(plain(readout(v, 'V', 4)), want, `${d} digits`);
    assert.equal(plain(readout(v, 'V', 3)), want, `${d} digits in a table`);
  }
  readDigits.value = 6;
  assert.equal(plain(readout(15.0512, 'V')), '15.0512 V');
  assert.equal(plain(readout(-1.2345678e-6, 'A')), '-1.23457 µA');
  assert.equal(v, 15.0579922634);
  readDigits.value = 0;
});

test('frequency range endpoints stay distinct and finite as the visible span zooms in', () => {
  const wide = frequencyRangeLabels(440000, 480000);
  assert.match(plain(wide.left), /440(\.\d+)? kHz/);
  assert.match(plain(wide.right), /480(\.\d+)? kHz/);
  assert.notEqual(plain(wide.left), plain(wide.right));

  for (const [lo, hi] of [[961400, 961401], [961400.1, 961400.2], [8e9, 8e9 + 12.5], [20, 20.000001]]) {
    const r = frequencyRangeLabels(lo, hi);
    assert.notEqual(plain(r.left), plain(r.right), `${lo}..${hi}: ${r.left} | ${r.right}`);
    assert.match(plain(r.left), /Hz/);
    assert.match(plain(r.right), /Hz/);
    assert.ok(r.digits >= 4 && r.digits <= 15);
  }
  const bad = frequencyRangeLabels(NaN, 1);
  assert.equal(bad.left, '–');
  assert.equal(bad.right, '–');
});

test('the − / + control steps 3 to 9, Auto sits at 4', () => {
  assert.equal(stepDigits(0, 1), 5);
  assert.equal(stepDigits(0, -1), 3);
  assert.equal(stepDigits(3, -1), 3);
  assert.equal(stepDigits(3, 1), 4);
  assert.equal(stepDigits(8, 1), 9);
  assert.equal(stepDigits(9, 1), 9);
});
