// logic: the 74xx / 4000 packages of crates/bs-engine/src/devices/ext/digital.rs Chip (and Unbuf for the 74HCU04), line
// for line, in package pin order. Inputs: the level from the pin voltage against the family threshold (mid snap, or Schmitt
// with 0.15 Vcc hysteresis) relative to the chip's own GND pin, 3.5 pF to GND, ESD clamps to VCC and GND unless the family
// is 5 V tolerant; a level change is located as an event. Outputs: push-pull from the chip's own VCC and GND pins (rout_h,
// rout_l, an edge of tr after tpd, inertial: a pulse shorter than tpd never reaches the output), so the output current is
// drawn from the supply pins; open drain has no high side, tri-state has both sides off. Supply: icc from VCC to GND;
// below the family minimum every output is released (W_SUPPLY). CD4000 parts scale their delay, edge and drive with the
// supply (x 5 / Vdd). The 74HC123's timing node: discharged below 0.5 % Vcc, charged past 0.362 Vcc, a 20 ohm discharge
// switch on REXT/CEXT, CEXT tied to GND.
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, fdStamp, sigmoid, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, has, family, FAM, CLed, Cap2, supplyWarn, type Family } from './common';

const Q2 = ['1A', '1B', '1Y', '2A', '2B', '2Y', 'GND', '3Y', '3A', '3B', '4Y', '4A', '4B', 'VCC'];
const Q2_IN = ['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B'];
const Q_OUT = ['1Y', '2Y', '3Y', '4Y'];
const Q02 = ['1Y', '1A', '1B', '2Y', '2A', '2B', 'GND', '3A', '3B', '3Y', '4A', '4B', '4Y', 'VCC'];
const HEX = ['1A', '1Y', '2A', '2Y', '3A', '3Y', 'GND', '4Y', '4A', '5Y', '5A', '6Y', '6A', 'VCC'];
const HEX_IN = ['1A', '2A', '3A', '4A', '5A', '6A'];
const HEX_OUT = ['1Y', '2Y', '3Y', '4Y', '5Y', '6Y'];
const P125 = ['1nOE', '1A', '1Y', '2nOE', '2A', '2Y', 'GND', '3Y', '3A', '3nOE', '4Y', '4A', '4nOE', 'VCC'];
const P125_IN = ['1nOE', '1A', '2nOE', '2A', '3nOE', '3A', '4nOE', '4A'];
const P74 = ['1nCLR', '1D', '1CLK', '1nPRE', '1Q', '1nQ', 'GND', '2nQ', '2Q', '2nPRE', '2CLK', '2D', '2nCLR', 'VCC'];
const P74_IN = ['1nCLR', '1D', '1CLK', '1nPRE', '2nCLR', '2D', '2CLK', '2nPRE'];
const P74_OUT = ['1Q', '1nQ', '2Q', '2nQ'];
const P138 = ['A', 'B', 'C', 'nG2A', 'nG2B', 'G1', 'nY7', 'GND', 'nY6', 'nY5', 'nY4', 'nY3', 'nY2', 'nY1', 'nY0', 'VCC'];
const P138_IN = ['A', 'B', 'C', 'nG2A', 'nG2B', 'G1'];
const P138_OUT = ['nY0', 'nY1', 'nY2', 'nY3', 'nY4', 'nY5', 'nY6', 'nY7'];
const P151 = ['D3', 'D2', 'D1', 'D0', 'Y', 'nW', 'nG', 'GND', 'C', 'B', 'A', 'D7', 'D6', 'D5', 'D4', 'VCC'];
const P151_IN = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'A', 'B', 'C', 'nG'];
const P151_OUT = ['Y', 'nW'];
const P157 = ['S', '1A', '1B', '1Y', '2A', '2B', '2Y', 'GND', '3Y', '3B', '3A', '4Y', '4B', '4A', 'nG', 'VCC'];
const P157_IN = ['S', '1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B', 'nG'];
const P161 = ['nCLR', 'CLK', 'A', 'B', 'C', 'D', 'ENP', 'GND', 'nLOAD', 'ENT', 'QD', 'QC', 'QB', 'QA', 'RCO', 'VCC'];
const P161_IN = ['nCLR', 'CLK', 'A', 'B', 'C', 'D', 'ENP', 'nLOAD', 'ENT'];
const P161_OUT = ['QA', 'QB', 'QC', 'QD', 'RCO'];
const P164 = ['A', 'B', 'QA', 'QB', 'QC', 'QD', 'GND', 'CLK', 'nCLR', 'QE', 'QF', 'QG', 'QH', 'VCC'];
const P164_IN = ['A', 'B', 'CLK', 'nCLR'];
const QAH = ['QA', 'QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH'];
const P165 = ['SH_nLD', 'CLK', 'E', 'F', 'G', 'H', 'nQH', 'GND', 'QH', 'SER', 'A', 'B', 'C', 'D', 'CLK_INH', 'VCC'];
const P165_IN = ['SH_nLD', 'CLK', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'SER', 'CLK_INH'];
const P165_OUT = ['QH', 'nQH'];
const P244 = ['1nOE', '1A1', '2Y4', '1A2', '2Y3', '1A3', '2Y2', '1A4', '2Y1', 'GND', '2A1', '1Y4', '2A2', '1Y3', '2A3', '1Y2', '2A4', '1Y1', '2nOE', 'VCC'];
const P244_IN = ['1nOE', '1A1', '1A2', '1A3', '1A4', '2nOE', '2A1', '2A2', '2A3', '2A4'];
const P244_OUT = ['1Y1', '1Y2', '1Y3', '1Y4', '2Y1', '2Y2', '2Y3', '2Y4'];
const P245 = ['DIR', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'GND', 'B8', 'B7', 'B6', 'B5', 'B4', 'B3', 'B2', 'B1', 'nOE', 'VCC'];
const P245_IN = ['DIR', 'nOE', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'];
const P245_OUT = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'];
const P573 = ['nOE', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'GND', 'LE', 'Q8', 'Q7', 'Q6', 'Q5', 'Q4', 'Q3', 'Q2', 'Q1', 'VCC'];
const P573_IN = ['nOE', 'LE', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'];
const P574 = ['nOE', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'GND', 'CLK', 'Q8', 'Q7', 'Q6', 'Q5', 'Q4', 'Q3', 'Q2', 'Q1', 'VCC'];
const P574_IN = ['nOE', 'CLK', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'];
const Q18 = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8'];
const P595 = ['QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH', 'GND', "QH'", 'nSRCLR', 'SRCLK', 'RCLK', 'nOE', 'SER', 'QA', 'VCC'];
const P595_IN = ['SER', 'SRCLK', 'RCLK', 'nSRCLR', 'nOE'];
const P595_OUT = ['QA', 'QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH', "QH'"];
const P4017 = ['Q5', 'Q1', 'Q0', 'Q2', 'Q6', 'Q7', 'Q3', 'VSS', 'Q8', 'Q4', 'Q9', 'CO', 'CLK_INH', 'CLK', 'RST', 'VDD'];
const P4017_IN = ['CLK', 'CLK_INH', 'RST'];
const P4017_OUT = ['Q0', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'CO'];
const P4040 = ['Q12', 'Q6', 'Q5', 'Q7', 'Q4', 'Q3', 'Q2', 'VSS', 'Q1', 'CLK', 'RST', 'Q9', 'Q8', 'Q10', 'Q11', 'VDD'];
const P4040_IN = ['CLK', 'RST'];
const P4040_OUT = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'Q10', 'Q11', 'Q12'];
const P4060 = ['Q12', 'Q13', 'Q14', 'Q6', 'Q5', 'Q7', 'Q4', 'VSS', 'PHO', 'PHOB', 'PHI', 'RST', 'Q9', 'Q8', 'Q10', 'VDD'];
const P4060_IN = ['PHI', 'RST'];
const P4060_OUT = ['PHOB', 'PHO', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'Q10', 'Q12', 'Q13', 'Q14'];
const P4511 = ['B', 'C', 'nLT', 'nBL', 'LE', 'D', 'A', 'VSS', 'e', 'd', 'c', 'b', 'a', 'g', 'f', 'VDD'];
const P4511_IN = ['A', 'B', 'C', 'D', 'nLT', 'nBL', 'LE'];
const P4511_OUT = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const P123 = ['1nA', '1B', '1nCLR', '1nQ', '2Q', '2CEXT', '2REXT', 'GND', '2nA', '2B', '2nCLR', '2nQ', '1Q', '1CEXT', '1REXT', 'VCC'];
const P123_IN = ['1nA', '1B', '1nCLR', '2nA', '2B', '2nCLR'];
const P123_OUT = ['1Q', '1nQ', '2Q', '2nQ'];
const P1G2 = ['A', 'B', 'GND', 'Y', 'VCC'];
const P1G1 = ['NC', 'A', 'GND', 'Y', 'VCC'];
const P1G125 = ['nOE', 'A', 'GND', 'Y', 'VCC'];
/** digital.rs pkg: (pins, inputs, outputs) of each variant */
const PKG: Record<string, [string[], string[], string[]]> = {
  '00': [Q2, Q2_IN, Q_OUT],
  '08': [Q2, Q2_IN, Q_OUT],
  '32': [Q2, Q2_IN, Q_OUT],
  '86': [Q2, Q2_IN, Q_OUT],
  '02': [Q02, Q2_IN, Q_OUT],
  '04': [HEX, HEX_IN, HEX_OUT],
  '14': [HEX, HEX_IN, HEX_OUT],
  'u04': [HEX, HEX_IN, HEX_OUT],
  '125': [P125, P125_IN, Q_OUT],
  '74': [P74, P74_IN, P74_OUT],
  '138': [P138, P138_IN, P138_OUT],
  '151': [P151, P151_IN, P151_OUT],
  '157': [P157, P157_IN, Q_OUT],
  '161': [P161, P161_IN, P161_OUT],
  '164': [P164, P164_IN, QAH],
  '165': [P165, P165_IN, P165_OUT],
  '244': [P244, P244_IN, P244_OUT],
  '245': [P245, P245_IN, P245_OUT],
  '573': [P573, P573_IN, Q18],
  '574': [P574, P574_IN, Q18],
  '595': [P595, P595_IN, P595_OUT],
  '4017': [P4017, P4017_IN, P4017_OUT],
  '4040': [P4040, P4040_IN, P4040_OUT],
  '4060': [P4060, P4060_IN, P4060_OUT],
  '4511': [P4511, P4511_IN, P4511_OUT],
  '123': [P123, P123_IN, P123_OUT],
  '1g00': [P1G2, ['A', 'B'], ['Y']],
  '1g08': [P1G2, ['A', 'B'], ['Y']],
  '1g32': [P1G2, ['A', 'B'], ['Y']],
  '1g86': [P1G2, ['A', 'B'], ['Y']],
  '1g04': [P1G1, ['A'], ['Y']],
  '1g14': [P1G1, ['A'], ['Y']],
  '1g125': [P1G125, ['nOE', 'A'], ['Y']],
};

/** every output enabled (Rust u64::MAX; the packages have at most 16 outputs) */
const ALL = 0xffffffff;
const QN = 8;
/** digital.rs LS_VOH_DROP and ls_high: the 74LS output high side sources current down to 1.5 V below the supply and none
 *  above it: i = -gh s ln(1 + exp(d / s)), d = -1.5 V - v, softened over s = 10 mV; (current out -> supply, slope) */
function lsHigh(highConductance: number, voltage: number): [number, number] {
  const softness = 0.01, normalizedVoltage = (-1.5 - voltage) / softness;
  let softplus: number, sigmoidValue: number;
  if (normalizedVoltage > 30) { softplus = normalizedVoltage; sigmoidValue = 1; } else if (normalizedVoltage < -30) { softplus = Math.exp(normalizedVoltage); sigmoidValue = Math.exp(normalizedVoltage); } else { const expValue = Math.exp(normalizedVoltage); softplus = Math.log(1 + expValue); sigmoidValue = expValue / (1 + expValue); }
  return [-highConductance * softness * softplus, highConductance * sigmoidValue];
}
/** an Edge with these exact fields (device.rs Edge { from, target, t0: -1, tr }) */
const edgeAt = (targetLevel: number, edgeTime: number) => { const edge = new Edge(targetLevel, edgeTime); edge.tr = edgeTime; return edge; };

type Func = 'nand4x' | 'and4x' | 'or4x' | 'nor4x' | 'xor4x' | 'inv6x' | 'buf125' | 'dff74' | 'dec138' | 'mux151' | 'mux157' | 'cnt161' | 'sr164' | 'sr165' | 'buf244' | 'xcvr245' | 'latch573' | 'ff574' | 'sr595' | 'cnt4017' | 'cnt4040' | 'cnt4060' | 'dec4511' | 'mono123' | 'and' | 'or' | 'xor' | 'buf' | 'tri';
const FUNC: Record<string, [Func, number, boolean]> = {
  '00': ['nand4x', 0, false], '08': ['and4x', 0, false], '32': ['or4x', 0, false], '02': ['nor4x', 0, false], '86': ['xor4x', 0, false],
  '04': ['inv6x', 0, false], '14': ['inv6x', 0, false], '125': ['buf125', 0, false], '74': ['dff74', 0, false], '138': ['dec138', 0, false],
  '151': ['mux151', 0, false], '157': ['mux157', 0, false], '161': ['cnt161', 0, false], '164': ['sr164', 0, false], '165': ['sr165', 0, false],
  '244': ['buf244', 0, false], '245': ['xcvr245', 0, false], '573': ['latch573', 0, false], '574': ['ff574', 0, false], '595': ['sr595', 0, false],
  '4017': ['cnt4017', 0, false], '4040': ['cnt4040', 0, false], '4060': ['cnt4060', 0, false], '4511': ['dec4511', 0, false], '123': ['mono123', 0, false],
  '1g00': ['and', 2, true], '1g08': ['and', 2, false], '1g32': ['or', 2, false], '1g86': ['xor', 0, false], '1g04': ['buf', 0, true], '1g14': ['buf', 0, true], '1g125': ['tri', 0, false],
};
const SEG = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7c, 0x07, 0x7f, 0x67];

interface DIn { net: number; pin: number; cin: Cap2; up: CLed | null; dn: CLed | null }
interface DOut { net: number; pin: number; lvl: Edge; oe: Edge; od: boolean }
type Wd = { code: string; message: string; fix: string; severity: 'warning'; time: number };

class Chip extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; fam: Family = 'hc'; func: Func = 'nand4x'; fnN = 0; inv = false;
  vcc = -1; gnd = -1; vfix = 5; ins: DIn[] = []; outs: DOut[] = [];
  rh = 50; rl = 40; tpd = 9e-9; icc = 2e-6; schmitt = false;
  lv = 0; st = [0, 0, 0, 0]; outNow = 0; oeNow = ALL; q: [number, number, number][] = []; supOk = true; warned = false;
  diags: Wd[] = []; tAcc = 0;
  /** CD4000 with supply pins: the delay, edge and drive follow the supply, read at every accepted point (tpd given, rout given) */
  vddScaled: { tpd: number | null; rout: boolean } | null = null;
  /** 123: (REXT/CEXT pin, CEXT pin) per half */
  mono: [number, number][] = [];
  setup() {
    const part = this.part, variant = part.variant ?? '00', packageDef = PKG[variant];
    this.ok = !!packageDef && variant !== 'u04' && this.n.length === packageDef[0].length;
    if (!this.ok) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for logic variant ${variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.open = true; return;
    }
    const [pinNames, inputNames, outputNames] = packageDef, [func, inputCount, inverted] = FUNC[variant];
    this.func = func; this.fnN = inputCount; this.inv = inverted;
    const familyDefault: Family = variant.startsWith('4') && variant.length === 4 ? 'cd4000' : 'hc';
    const familyName = this.fam = family(part, familyDefault);
    const pinIndex = (name: string) => pinNames.indexOf(name);
    const vccIndex = this.vcc = pinIndex('VCC') >= 0 ? pinIndex('VCC') : pinIndex('VDD');
    this.gnd = pinIndex('GND') >= 0 ? pinIndex('GND') : pinIndex('VSS');
    this.vfix = num(part, 'vcc', 5);
    const nominalSupply = vccIndex >= 0 ? 5 : this.vfix;
    if (has(part, 'rout')) { const outputResistance = Math.max(num(part, 'rout', 50), 1e-3); this.rh = outputResistance; this.rl = outputResistance; } else [this.rh, this.rl] = FAM.rout(familyName, nominalSupply);
    this.schmitt = num(part, 'schmitt', 0) >= 0.5 || variant === '14' || variant === '1g14' || variant.includes('_st');
    const groundNet = this.gnd >= 0 ? this.n[this.gnd] : 0, supplyNet = vccIndex >= 0 ? this.n[vccIndex] : -1;
    const clampInputs = vccIndex >= 0 && !FAM.tolerant(familyName);
    this.ins = inputNames.map(pinName => {
      const pin = pinIndex(pinName), net = this.n[pin];
      return { net, pin, cin: new Cap2(net, groundNet), up: clampInputs ? new CLed(net, supplyNet, 1e-14, 1) : null, dn: clampInputs ? new CLed(groundNet, net, 1e-14, 1) : null };
    });
    const openDrain = num(part, 'od', 0) >= 0.5, transitionTime = FAM.tr(familyName, nominalSupply);
    this.outs = outputNames.map(pinName => { const pin = pinIndex(pinName); return { net: this.n[pin], pin, lvl: new Edge(0, transitionTime), oe: new Edge(1, transitionTime), od: openDrain }; });
    this.tpd = has(part, 'tpd') ? num(part, 'tpd', 9e-9) : FAM.tpd(familyName, nominalSupply);
    this.icc = has(part, 'icc') ? Math.max(num(part, 'icc', 0), 0) : FAM.icc(familyName);
    this.lv = 0; this.st = [0, 0, 0, 0]; this.outNow = 0; this.oeNow = ALL; this.q = []; this.supOk = true; this.warned = false; this.tAcc = 0;
    this.vddScaled = vccIndex >= 0 && familyName === 'cd4000' ? { tpd: has(part, 'tpd') ? num(part, 'tpd', 9e-9) : null, rout: has(part, 'rout') } : null;
    this.mono = func === 'mono123' ? [[14, 13], [6, 5]] : [];
  }
  vgnd(ctx: Ctx) { return this.gnd >= 0 ? nv(ctx, this.n[this.gnd]) : 0; }
  vsup(ctx: Ctx) { return this.vcc >= 0 ? nv(ctx, this.n[this.vcc]) - this.vgnd(ctx) : this.vfix; }
  /** the input levels at the solution (hysteretic for Schmitt inputs), the 123's timing node in bits 16 + h and 18 + h */
  read(ctx: Ctx) {
    const supplyVoltage = Math.max(this.vsup(ctx), 0), groundVoltage = this.vgnd(ctx), threshold = FAM.vth(this.fam, supplyVoltage), hysteresis = this.schmitt ? 0.075 * supplyVoltage : 0;
    let inputBits = 0;
    for (let inputIndex = 0; inputIndex < this.ins.length; inputIndex++) {
      const inputVoltage = nv(ctx, this.ins[inputIndex].net) - groundVoltage, wasHigh = ((this.lv >>> inputIndex) & 1) === 1;
      if (wasHigh ? inputVoltage > threshold - hysteresis : inputVoltage > threshold + hysteresis) inputBits |= 1 << inputIndex;
    }
    this.mono.forEach(([timingResistorPin], halfIndex) => {
      const timingVoltage = nv(ctx, this.n[timingResistorPin]) - groundVoltage;
      if (timingVoltage < 0.005 * supplyVoltage) inputBits |= 1 << (16 + halfIndex);
      if (timingVoltage > 0.362 * supplyVoltage) inputBits |= 1 << (18 + halfIndex);
    });
    return inputBits >>> 0;
  }
  /** the next outputs and output enables for inputs i (previous p) */
  eval(inputLevels: number, previousLevels: number): [number, number] {
    const bit = (inputIndex: number) => ((inputLevels >>> inputIndex) & 1) === 1, rising = (inputIndex: number) => bit(inputIndex) && ((previousLevels >>> inputIndex) & 1) === 0, falling = (inputIndex: number) => !bit(inputIndex) && ((previousLevels >>> inputIndex) & 1) === 1;
    const registers = this.st;
    let outputBits = 0, enableBits = ALL;
    switch (this.func) {
      case 'nand4x': case 'and4x': case 'or4x': case 'nor4x': case 'xor4x':
        for (let gateIndex = 0; gateIndex < 4; gateIndex++) {
          const inputA = bit(2 * gateIndex), inputB = bit(2 * gateIndex + 1);
          const gateHigh = this.func === 'nand4x' ? !(inputA && inputB) : this.func === 'and4x' ? inputA && inputB : this.func === 'or4x' ? inputA || inputB : this.func === 'nor4x' ? !(inputA || inputB) : inputA !== inputB;
          if (gateHigh) outputBits |= 1 << gateIndex;
        }
        break;
      case 'inv6x': outputBits = ~inputLevels & 0x3f; break;
      case 'buf125':
        enableBits = 0;
        for (let gateIndex = 0; gateIndex < 4; gateIndex++) { if (bit(2 * gateIndex + 1)) outputBits |= 1 << gateIndex; if (!bit(2 * gateIndex)) enableBits |= 1 << gateIndex; }
        break;
      case 'dff74':
        for (let flipFlopIndex = 0; flipFlopIndex < 2; flipFlopIndex++) {
          const inputBase = 4 * flipFlopIndex, clearLow = bit(inputBase), data = bit(inputBase + 1), clockRising = rising(inputBase + 2), presetLow = bit(inputBase + 3);
          let stateHigh = ((registers[0] >>> flipFlopIndex) & 1) === 1;
          if (clockRising) stateHigh = data;
          let qOutput: boolean, qnOutput: boolean;
          if (!presetLow && !clearLow) { qOutput = true; qnOutput = true; }
          else if (!presetLow && clearLow) { stateHigh = true; qOutput = true; qnOutput = false; }
          else if (presetLow && !clearLow) { stateHigh = false; qOutput = false; qnOutput = true; }
          else { qOutput = stateHigh; qnOutput = !stateHigh; }
          registers[0] = (registers[0] & ~(1 << flipFlopIndex)) | ((stateHigh ? 1 : 0) << flipFlopIndex);
          outputBits |= ((qOutput ? 1 : 0) << (2 * flipFlopIndex)) | ((qnOutput ? 1 : 0) << (2 * flipFlopIndex + 1));
        }
        break;
      case 'dec138': { const enabled = bit(5) && !bit(3) && !bit(4), selection = inputLevels & 7; outputBits = enabled ? 0xff & ~(1 << selection) : 0xff; break; }
      case 'mux151': { const selection = (inputLevels >>> 8) & 7, selectedHigh = !bit(11) && bit(selection); outputBits = (selectedHigh ? 1 : 0) | ((selectedHigh ? 0 : 1) << 1); break; }
      case 'mux157': {
        const select = bit(0), outputEnableLow = bit(9);
        for (let gateIndex = 0; gateIndex < 4; gateIndex++) { const selectedHigh = !outputEnableLow && (select ? bit(2 + 2 * gateIndex) : bit(1 + 2 * gateIndex)); if (selectedHigh) outputBits |= 1 << gateIndex; }
        break;
      }
      case 'cnt161': {
        // nCLR, CLK, A, B, C, D, ENP, nLOAD, ENT
        let count = registers[0] & 15;
        if (!bit(0)) count = 0;
        else if (rising(1)) { if (!bit(7)) count = (inputLevels >>> 2) & 15; else if (bit(6) && bit(8)) count = (count + 1) & 15; }
        registers[0] = count;
        outputBits = count | ((bit(8) && count === 15 ? 1 : 0) << 4);
        break;
      }
      case 'sr164': {
        // A, B, CLK, nCLR
        let shiftRegister = registers[0] & 0xff;
        if (!bit(3)) shiftRegister = 0; else if (rising(2)) shiftRegister = ((shiftRegister << 1) | (bit(0) && bit(1) ? 1 : 0)) & 0xff;
        registers[0] = shiftRegister; outputBits = shiftRegister;
        break;
      }
      case 'sr165': {
        // SH_nLD, CLK, A..H, SER, CLK_INH; stage 0 = A ... stage 7 = H = QH
        let shiftRegister = registers[0] & 0xff;
        if (!bit(0)) shiftRegister = (inputLevels >>> 2) & 0xff; else if (rising(1) && !bit(11)) shiftRegister = ((shiftRegister << 1) | (bit(10) ? 1 : 0)) & 0xff;
        registers[0] = shiftRegister;
        const qh = (shiftRegister >>> 7) & 1;
        outputBits = qh | ((qh ^ 1) << 1);
        break;
      }
      case 'buf244': outputBits = ((inputLevels >>> 1) & 0xf) | (((inputLevels >>> 6) & 0xf) << 4); enableBits = (bit(0) ? 0 : 0xf) | (bit(5) ? 0 : 0xf0); break;
      case 'xcvr245': {
        // DIR, nOE, A1..A8, B1..B8 -> outs A1..A8 (0..7), B1..B8 (8..15)
        const aPort = (inputLevels >>> 2) & 0xff, bPort = (inputLevels >>> 10) & 0xff;
        if (bit(1)) { outputBits = 0; enableBits = 0; } else if (bit(0)) { outputBits = aPort << 8; enableBits = 0xff00; } else { outputBits = bPort; enableBits = 0x00ff; }
        break;
      }
      case 'latch573': if (bit(1)) registers[0] = (inputLevels >>> 2) & 0xff; outputBits = registers[0]; enableBits = bit(0) ? 0 : ALL; break;
      case 'ff574': if (rising(1)) registers[0] = (inputLevels >>> 2) & 0xff; outputBits = registers[0]; enableBits = bit(0) ? 0 : ALL; break;
      case 'sr595': {
        // SER, SRCLK, RCLK, nSRCLR, nOE; st0 = shift stage (bit 0 = QA), st1 = latch
        let shiftRegister = registers[0] & 0xff;
        if (rising(2)) registers[1] = shiftRegister; // the latch takes the stage before a simultaneous shift
        if (!bit(3)) shiftRegister = 0; else if (rising(1)) shiftRegister = ((shiftRegister << 1) | (bit(0) ? 1 : 0)) & 0xff;
        registers[0] = shiftRegister;
        outputBits = registers[1] | (((shiftRegister >>> 7) & 1) << 8); enableBits = bit(4) ? 1 << 8 : ALL;
        break;
      }
      case 'cnt4017': {
        // CLK, CLK_INH, RST: decade Johnson counter, advances on CLK rising when CLK_INH low
        let count = registers[0] % 10;
        if (bit(2)) count = 0; else if ((rising(0) && !bit(1)) || (falling(1) && bit(0))) count = (count + 1) % 10;
        registers[0] = count;
        outputBits = (1 << count) | ((count < 5 ? 1 : 0) << 10);
        break;
      }
      case 'cnt4040': { let count = registers[0] & 0xfff; if (bit(1)) count = 0; else if (falling(0)) count = (count + 1) & 0xfff; registers[0] = count; outputBits = count; break; }
      case 'cnt4060': {
        // PHI, RST -> PHOB = !PHI, PHO = PHI; counter on PHI falling; outputs Q4..Q10, Q12..Q14
        let count = registers[0] & 0x3fff;
        if (bit(1)) count = 0; else if (falling(0)) count = (count + 1) & 0x3fff;
        registers[0] = count;
        const phi = bit(0) ? 1 : 0;
        outputBits = (phi ^ 1) | (phi << 1);
        [4, 5, 6, 7, 8, 9, 10, 12, 13, 14].forEach((outputBitNumber, outputIndex) => { outputBits |= ((count >>> (outputBitNumber - 1)) & 1) << (outputIndex + 2); });
        break;
      }
      case 'mono123': {
        // st0 bit h: pulse active, st1 bit h: discharging the timing capacitor
        for (let halfIndex = 0; halfIndex < 2; halfIndex++) {
          const negativeTriggerInput = 3 * halfIndex, positiveTriggerInput = 3 * halfIndex + 1, clearInput = 3 * halfIndex + 2;
          const triggered = bit(clearInput) && ((falling(negativeTriggerInput) && bit(positiveTriggerInput)) || (rising(positiveTriggerInput) && !bit(negativeTriggerInput)) || (rising(clearInput) && !bit(negativeTriggerInput) && bit(positiveTriggerInput)));
          let pulseActive = ((registers[0] >>> halfIndex) & 1) === 1, capacitorDischarging = ((registers[1] >>> halfIndex) & 1) === 1;
          if (!bit(clearInput)) { pulseActive = false; capacitorDischarging = false; }
          else if (triggered) { pulseActive = true; capacitorDischarging = true; }
          else if (capacitorDischarging && bit(16 + halfIndex)) capacitorDischarging = false;
          else if (pulseActive && !capacitorDischarging && bit(18 + halfIndex)) pulseActive = false;
          registers[0] = (registers[0] & ~(1 << halfIndex)) | ((pulseActive ? 1 : 0) << halfIndex);
          registers[1] = (registers[1] & ~(1 << halfIndex)) | ((capacitorDischarging ? 1 : 0) << halfIndex);
        }
        const pulseStates = registers[0];
        outputBits = (pulseStates & 1) | (((pulseStates & 1) ^ 1) << 1) | (((pulseStates >>> 1) & 1) << 2) | ((((pulseStates >>> 1) & 1) ^ 1) << 3);
        break;
      }
      case 'dec4511': {
        // A, B, C, D, nLT, nBL, LE
        if (!bit(6)) registers[0] = inputLevels & 15;
        const latchedCode = registers[0];
        outputBits = !bit(4) ? 0x7f : !bit(5) || latchedCode > 9 ? 0 : SEG[latchedCode];
        break;
      }
      case 'and': { const inputMask = (1 << this.fnN) - 1; outputBits = ((inputLevels & inputMask) === inputMask) !== this.inv ? 1 : 0; break; }
      case 'or': { const inputMask = (1 << this.fnN) - 1; outputBits = ((inputLevels & inputMask) !== 0) !== this.inv ? 1 : 0; break; }
      case 'xor': outputBits = (bit(0) !== bit(1)) !== this.inv ? 1 : 0; break;
      case 'buf': outputBits = bit(0) !== this.inv ? 1 : 0; break;
      // ins: oe (nOE for 1g125), in; active low
      case 'tri': outputBits = bit(1) !== this.inv ? 1 : 0; enableBits = !bit(0) ? ALL : 0; break;
    }
    return [outputBits >>> 0, enableBits >>> 0];
  }
  push(time: number, outputBits: number, enableBits: number) { if (this.q.length === QN) this.q.shift(); this.q.push([time, outputBits, enableBits]); }
  apply(time: number, outputBits: number, enableBits: number, applyNow: boolean) {
    let changed = false;
    this.outs.forEach((output, outputIndex) => {
      const targetLevel = ((outputBits >>> outputIndex) & 1) === 1 ? 1 : 0, targetEnable = ((enableBits >>> outputIndex) & 1) === 1 && this.supOk ? 1 : 0;
      if (applyNow) {
        if (output.lvl.target !== targetLevel || output.oe.target !== targetEnable) changed = true;
        output.lvl = edgeAt(targetLevel, output.lvl.tr); output.oe = edgeAt(targetEnable, output.oe.tr);
      } else {
        if (output.lvl.target !== targetLevel) { output.lvl.go(time, targetLevel); changed = true; }
        if (output.oe.target !== targetEnable) { output.oe.go(time, targetEnable); changed = true; }
      }
    });
    this.outNow = outputBits; this.oeNow = enableBits;
    return changed;
  }
  /** DOut::g: (high-side g, low-side g) at time t */
  g(output: DOut, time: number): [number, number] {
    const level = output.lvl.value(time), enabled = output.oe.value(time);
    return [(output.od ? 0 : enabled * level / this.rh) + 1e-9, enabled * (1 - level) / this.rl + 1e-9];
  }
  vccN() { return this.vcc >= 0 ? this.n[this.vcc] : 0; }
  gndN() { return this.gnd >= 0 ? this.n[this.gnd] : 0; }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    for (const input of this.ins) input.cin.stampA(ctx, 3.5e-12);
    const lowPowerSchottky = this.fam === 'ls', supplyNet = this.vccN(), groundNet = this.gndN();
    for (const output of this.outs) {
      const [highConductance, lowConductance] = this.g(output, ctx.t);
      if (!lowPowerSchottky) stG(ctx, output.net, supplyNet, highConductance);
      stG(ctx, output.net, groundNet, lowConductance);
    }
    this.mono.forEach(([timingResistorPin, timingCapacitorPin], halfIndex) => {
      const discharging = ((this.st[1] >>> halfIndex) & 1) === 1;
      stG(ctx, this.n[timingResistorPin], groundNet, discharging ? 1 / 20 : 1e-12);
      stG(ctx, this.n[timingCapacitorPin], groundNet, 1);
    });
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    for (const input of this.ins) input.cin.stampZ(ctx, 3.5e-12);
    if (this.fam !== 'ls' && this.vcc < 0) for (const output of this.outs) { const [highConductance] = this.g(output, ctx.t); stI(ctx, output.net, 0, -highConductance * this.vfix); }
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    for (const input of this.ins) if (input.up && input.dn) { input.up.stamp(ctx); input.dn.stamp(ctx); }
    const supplyNet = this.vccN(), groundNet = this.gndN();
    if (this.fam === 'ls') {
      // one-way pull-up to Vcc - 1.5 V, linearised at the present iterate
      for (const output of this.outs) {
        const [highConductance] = this.g(output, ctx.t), voltageAcross = nv(ctx, output.net) - nv(ctx, supplyNet);
        const [current, conductance] = lsHigh(highConductance, this.vcc < 0 ? voltageAcross - this.vfix : voltageAcross);
        stG(ctx, output.net, supplyNet, conductance); stI(ctx, output.net, supplyNet, current - conductance * voltageAcross);
      }
    }
    if (this.vcc >= 0) {
      const supplyVoltage = nv(ctx, supplyNet) - nv(ctx, groundNet), tanhSupply = Math.tanh(supplyVoltage / 0.2), conductance = this.icc * (1 - tanhSupply * tanhSupply) / 0.2;
      stG(ctx, supplyNet, groundNet, conductance); stI(ctx, supplyNet, groundNet, this.icc * tanhSupply - conductance * supplyVoltage);
    }
  }
  limitLoad(ctx: Ctx, _pred: boolean) {
    let limited = false;
    for (const input of this.ins) if (input.up && input.dn) { if (input.up.limit(ctx)) limited = true; if (input.dn.limit(ctx)) limited = true; }
    return limited;
  }
  converged(ctx: Ctx) { return this.ins.every(input => !input.up || !input.dn || (input.up.converged(ctx) && input.dn.converged(ctx))); }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    const supplyValid = this.vcc < 0 || this.vsup(ctx) >= FAM.vrange(this.fam)[0];
    return this.read(ctx) !== this.lv || supplyValid !== this.supOk;
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t, dcOperatingPoint = !!ctx.dc;
    this.tAcc = time;
    let changed = false;
    const supplyVoltage = this.vsup(ctx);
    if (this.vddScaled) {
      // CD4000: delay, edges and drive at the supply the chip sees (the families' laws take Vdd >= 1 V)
      this.tpd = this.vddScaled.tpd ?? FAM.tpd(this.fam, supplyVoltage);
      const transitionTime = FAM.tr(this.fam, supplyVoltage);
      for (const output of this.outs) { output.lvl.tr = transitionTime; output.oe.tr = transitionTime; }
      if (!this.vddScaled.rout) {
        const [highResistance, lowResistance] = FAM.rout(this.fam, supplyVoltage);
        if (dcOperatingPoint && (highResistance !== this.rh || lowResistance !== this.rl)) changed = true;
        this.rh = highResistance; this.rl = lowResistance;
      }
    }
    const [minimumSupply, maximumSupply] = FAM.vrange(this.fam), supplyValid = this.vcc < 0 || supplyVoltage >= minimumSupply;
    if (this.vcc >= 0 && !this.warned && supplyVoltage > 0.3 && (supplyVoltage < minimumSupply || supplyVoltage > maximumSupply * 1.2)) {
      this.warned = true;
      this.diags.push({ ...supplyWarn(this.id, supplyVoltage, minimumSupply, maximumSupply), time: time });
    }
    const inputLevels = this.read(ctx);
    if (inputLevels !== this.lv || supplyValid !== this.supOk || dcOperatingPoint) {
      const previousLevels = this.lv;
      this.lv = inputLevels; this.supOk = supplyValid;
      // DC: settle without edges (no clock events at the operating point)
      const [outputBits, enableBits] = this.eval(inputLevels, dcOperatingPoint ? inputLevels : previousLevels);
      if (dcOperatingPoint) { this.q = []; if (this.apply(time, outputBits, enableBits, true)) changed = true; }
      else {
        // compare with the output state already scheduled, not just the present one (a glitch shorter than tpd)
        const lastScheduled = this.q.length ? this.q[this.q.length - 1] : null, scheduledOutput = lastScheduled ? lastScheduled[1] : this.outNow, scheduledEnable = lastScheduled ? lastScheduled[2] : this.oeNow;
        if (outputBits === this.outNow && enableBits === this.oeNow && this.q.length && supplyValid) { this.q = []; changed = true; } // inertial delay
        else if (outputBits !== scheduledOutput || enableBits !== scheduledEnable || !supplyValid) { this.push(time + this.tpd, outputBits, enableBits); changed = true; }
      }
    }
    // due output changes
    const timeEpsilon = 1e-15 + time * 1e-13;
    let queueIndex = 0;
    while (queueIndex < this.q.length && this.q[queueIndex][0] <= time + timeEpsilon) { const [, outputBits, enableBits] = this.q[queueIndex]; if (this.apply(time, outputBits, enableBits, false)) changed = true; queueIndex++; }
    if (queueIndex > 0) this.q.splice(0, queueIndex);
    for (const input of this.ins) input.cin.accept(ctx, 3.5e-12);
    if (changed) this.changed = true;
    this.pins(ctx);
  }
  lte(ctx: Ctx, record: LteRec) { if (this.ok) for (const input of this.ins) input.cin.rec(ctx, record, 3.5e-12); }
  nextBreakpoint(time: number) {
    let breakpoint = this.q.length && this.q[0][0] > time ? this.q[0][0] : Infinity;
    for (const output of this.outs) breakpoint = Math.min(breakpoint, output.lvl.nextBreakpoint(time), output.oe.nextBreakpoint(time));
    return breakpoint;
  }
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0), groundPin = this.gnd, supplyPin = this.vcc, groundVoltage = this.vgnd(ctx);
    for (const input of this.ins) {
      const capacitorCurrent = input.cin.current();
      pinCurrents[input.pin] += capacitorCurrent; if (groundPin >= 0) pinCurrents[groundPin] -= capacitorCurrent;
      if (input.up && input.dn) { const upperClampCurrent = input.up.current(ctx), lowerClampCurrent = input.dn.current(ctx); pinCurrents[input.pin] += upperClampCurrent - lowerClampCurrent; if (supplyPin >= 0) pinCurrents[supplyPin] -= upperClampCurrent; if (groundPin >= 0) pinCurrents[groundPin] += lowerClampCurrent; }
    }
    const supplyVoltage = supplyPin >= 0 ? nv(ctx, this.n[supplyPin]) : this.vfix;
    for (const output of this.outs) {
      const [highConductance, lowConductance] = this.g(output, this.tAcc), outputVoltage = nv(ctx, output.net);
      const highCurrent = this.fam === 'ls' ? lsHigh(highConductance, outputVoltage - supplyVoltage)[0] : highConductance * (outputVoltage - supplyVoltage), lowCurrent = lowConductance * (outputVoltage - groundVoltage);
      pinCurrents[output.pin] += highCurrent + lowCurrent; if (supplyPin >= 0) pinCurrents[supplyPin] -= highCurrent; if (groundPin >= 0) pinCurrents[groundPin] -= lowCurrent;
    }
    if (supplyPin >= 0 && groundPin >= 0) { const supplyCurrent = this.icc * Math.tanh((nv(ctx, this.n[supplyPin]) - nv(ctx, this.n[groundPin])) / 0.2); pinCurrents[supplyPin] += supplyCurrent; pinCurrents[groundPin] -= supplyCurrent; }
    this.mono.forEach(([timingResistorPin, timingCapacitorPin], halfIndex) => {
      const discharging = ((this.st[1] >>> halfIndex) & 1) === 1;
      const resistorCurrent = (nv(ctx, this.n[timingResistorPin]) - groundVoltage) * (discharging ? 1 / 20 : 1e-12), capacitorCurrent = nv(ctx, this.n[timingCapacitorPin]) - groundVoltage;
      pinCurrents[timingResistorPin] += resistorCurrent; pinCurrents[timingCapacitorPin] += capacitorCurrent; if (groundPin >= 0) pinCurrents[groundPin] -= resistorCurrent + capacitorCurrent;
    });
    this.pinI = pinCurrents;
  }
  extra() { return this.ok ? { out: this.outNow } : null; }
  // registers, the input levels last seen (a rebuilt chip must not see a fresh edge on every high input), the outputs and
  // the output changes still in flight (tpd)
  save() { return this.ok ? [...this.st, this.lv, this.outNow, this.oeNow, this.supOk ? 1 : 0, this.warned ? 1 : 0, ...this.q.flat()] : null; }
  restore(state: any) {
    if (!this.ok || !Array.isArray(state)) return;
    if (state.length >= 2) { this.st[0] = state[0]; this.st[1] = state[1]; }
    if (state.length >= 9) {
      this.st[2] = state[2]; this.st[3] = state[3]; this.lv = state[4]; this.supOk = state[7] !== 0; this.warned = state[8] !== 0;
      this.apply(0, state[5], state[6], true);
      this.q = [];
      for (let stateIndex = 9; stateIndex + 2 < state.length && this.q.length < QN; stateIndex += 3) this.q.push([state[stateIndex], state[stateIndex + 1], state[stateIndex + 2]]);
    }
  }
  /** a turned-down step goes back to the clamps' load points before it (the chip changes only at accept) */
  snap() { return this.ins.map(input => (input.up && input.dn ? [input.up.vd, input.dn.vd] : null)); }
  unsnap(snapshot: any) { this.ins.forEach((input, inputIndex) => { if (input.up && input.dn && snapshot[inputIndex]) { input.up.vd = snapshot[inputIndex][0]; input.dn.vd = snapshot[inputIndex][1]; } }); }
  takeDiags() { const diagnostics = this.diags; this.diags = []; return diagnostics; }
}

/** digital.rs Unbuf: the 74HCU04 unbuffered hex inverter (logic variant u04), each gate one CMOS stage, a high-gain
 *  inverting amplifier: the output sits at VGND + w (VCC - VGND) behind rout (300 ohm), w = 1 - sigmoid(4 A (V(A) - VCC / 2)
 *  / VCC), A = gain (20); VCC to GND draws icc tanh(v / 0.3) and 1 nS. */
function unbufI(gain: number, outputResistance: number, voltages: ArrayLike<number>, terminalCurrents: { [k: number]: number }) {
  // nodes: A, Y, VCC, GND
  const inputVoltage = voltages[0], outputVoltage = voltages[1], supplyVoltage = voltages[2], groundVoltage = voltages[3], supplySpan = Math.max(supplyVoltage - groundVoltage, 0.5);
  const outputWeight = 1 - sigmoid(4 * gain * (inputVoltage - groundVoltage - 0.5 * supplySpan) / supplySpan);
  const outputCurrent = (outputVoltage - groundVoltage - outputWeight * (supplyVoltage - groundVoltage)) / outputResistance;
  terminalCurrents[0] = 1e-9 * (inputVoltage - groundVoltage); terminalCurrents[1] = outputCurrent; terminalCurrents[2] = -outputWeight * outputCurrent; terminalCurrents[3] = -(1 - outputWeight) * outputCurrent - terminalCurrents[0];
}
const HEXI = (pinName: string) => HEX.indexOf(pinName);
class Unbuf extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; gain = 20; rout = 300; icc = 2e-5;
  ch: [number, number][] = HEX_IN.map((pinName, outputIndex) => [HEXI(pinName), HEXI(HEX_OUT[outputIndex])]);
  vcc = HEXI('VCC'); gnd = HEXI('GND');
  w: number[] = [0, 0, 0, 0];
  setup() {
    const part = this.part;
    this.ok = this.n.length === HEX.length;
    if (!this.ok) { this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for logic variant u04 with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }]; this.open = true; return; }
    this.gain = num(part, 'gain', 20); this.rout = num(part, 'rout', 300); this.icc = num(part, 'icc', 2e-5);
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    const pinNodes = this.n, gain = this.gain, outputResistance = this.rout;
    for (const [inputPinIndex, outputPinIndex] of this.ch) {
      const nodes = [pinNodes[inputPinIndex], pinNodes[outputPinIndex], pinNodes[this.vcc], pinNodes[this.gnd]], voltageBuffer = this.w;
      for (let nodeIndex = 0; nodeIndex < 4; nodeIndex++) voltageBuffer[nodeIndex] = nv(ctx, nodes[nodeIndex]);
      fdStamp(ctx, nodes, voltageBuffer, (voltages, currents) => unbufI(gain, outputResistance, voltages, currents));
    }
    const supplyNet = pinNodes[this.vcc], groundNet = pinNodes[this.gnd], supplyVoltage = nv(ctx, supplyNet) - nv(ctx, groundNet), tanhSupply = Math.tanh(supplyVoltage / 0.3), supplyConductance = this.icc * (1 - tanhSupply * tanhSupply) / 0.3;
    stG(ctx, supplyNet, groundNet, supplyConductance + 1e-9); stI(ctx, supplyNet, groundNet, this.icc * tanhSupply - supplyConductance * supplyVoltage);
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const pinNodes = this.n, pinCurrents = pinNodes.map(() => 0), gateCurrents = [0, 0, 0, 0];
    for (const [inputPinIndex, outputPinIndex] of this.ch) {
      unbufI(this.gain, this.rout, [nv(ctx, pinNodes[inputPinIndex]), nv(ctx, pinNodes[outputPinIndex]), nv(ctx, pinNodes[this.vcc]), nv(ctx, pinNodes[this.gnd])], gateCurrents);
      pinCurrents[inputPinIndex] += gateCurrents[0]; pinCurrents[outputPinIndex] += gateCurrents[1]; pinCurrents[this.vcc] += gateCurrents[2]; pinCurrents[this.gnd] += gateCurrents[3];
    }
    const supplyVoltage = nv(ctx, pinNodes[this.vcc]) - nv(ctx, pinNodes[this.gnd]), supplyCurrent = this.icc * Math.tanh(supplyVoltage / 0.3) + 1e-9 * supplyVoltage;
    pinCurrents[this.vcc] += supplyCurrent; pinCurrents[this.gnd] -= supplyCurrent;
    this.pinI = pinCurrents;
  }
}
/** the variant's model: Unbuf for u04, else Chip */
function Logic(part: BscPart, pinNodes: number[]) { return part.variant === 'u04' ? new Unbuf(part, pinNodes) : new Chip(part, pinNodes); }

export const DEVICES: Record<string, DevCtor> = { logic: Logic as unknown as DevCtor };
export const DISCRETE = ['logic'];
/** digital.rs dc_info: with supply pins every pin but NC in one group */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'logic') return null;
  const names = (PKG[part.variant ?? '00'] ?? [Q2])[0], pinCount = Math.min(part.pins.length, names.length);
  const group = Array.from({ length: pinCount }, (_, pinIndex) => pinIndex).filter(pinIndex => names[pinIndex] !== 'NC');
  return names.some(pinName => pinName === 'VCC' || pinName === 'VDD') ? [group] : [[...group, -1]];
}
