// tcouple: the thermocouple, crates/bs-engine/src/devices/ext/thermal.rs Tcouple line for line (variants K, J, T, E, N): the
// Seebeck EMF of the NIST ITS-90 reference functions, e = (E(t_hot) - E(t_cold)) / 1000 V, a source (+ pin positive) behind
// r, set again in place when t_hot, t_cold or r change while running (Tcouple::update).
import type { BscPart } from '../../types';
import { Dev, nv, stG, stI, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num } from '../j1/common';

const VARIANTS = ['K', 'J', 'T', 'E', 'N'];
const K_POS = [-0.176004136860e-01, 0.389212049750e-01, 0.185587700320e-04, -0.994575928740e-07, 0.318409457190e-09, -0.560728448890e-12, 0.560750590590e-15, -0.320207200030e-18, 0.971511471520e-22, -0.121047212750e-25];
const K_NEG = [0.0, 0.394501280250e-01, 0.236223735980e-04, -0.328589067840e-06, -0.499048287770e-08, -0.675090591730e-10, -0.574103274280e-12, -0.310888728940e-14, -0.104516093650e-16, -0.198892668780e-19, -0.163226974860e-22];
const J = [0.0, 0.503811878150e-01, 0.304758369300e-04, -0.856810657200e-07, 0.132281952950e-09, -0.170529583370e-12, 0.209480906970e-15, -0.125383953360e-18, 0.156317256970e-22];
const T_POS = [0.0, 0.387481063640e-01, 0.332922278800e-04, 0.206182434040e-06, -0.218822568460e-08, 0.109968809280e-10, -0.308157587720e-13, 0.454791352900e-16, -0.275129016730e-19];
const T_NEG = [0.0, 0.387481063640e-01, 0.441944343470e-04, 0.118443231050e-06, 0.200329735540e-07, 0.901380195590e-09, 0.226511565930e-10, 0.360711542050e-12, 0.384939398830e-14, 0.282135219250e-16, 0.142515947790e-18, 0.487686622860e-21, 0.107955392700e-23, 0.139450270620e-26, 0.797951539270e-30];
const E = [0.0, 0.586655087100e-01, 0.450322755820e-04, 0.289084072120e-07, -0.330568966520e-09, 0.650244032700e-12, -0.191974955040e-15, -0.125366004970e-17, 0.214892175690e-20, -0.143880417820e-23, 0.359608994810e-27];
const N = [0.0, 0.259294201250e-01, 0.157101418800e-04, 0.438256272370e-07, -0.252611697940e-09, 0.643118193390e-12, -0.100634715190e-14, 0.997453389920e-18, -0.608632456070e-21, 0.208492293390e-24, -0.306821961510e-28];
const J_HI = [0.296456256810e+03, -0.149761277860e+01, 0.317871039240e-02, -0.318476867010e-05, 0.157208190040e-08, -0.306913690560e-12];
const E_NEG = [0.0, 0.58665508708e-01, 0.45410977124e-04, -0.77998048686e-06, -0.25800160843e-07, -0.59452583057e-09, -0.93214058667e-11, -0.10287605534e-12, -0.80370123621e-15, -0.43979497391e-17, -0.16414776355e-19, -0.39673619516e-22, -0.55827328721e-25, -0.34657842013e-28];
const N_NEG = [0.0, 0.26159105962e-01, 0.10957484228e-04, -0.93841111554e-07, -0.46412039759e-10, -0.26303357716e-11, -0.22653438003e-13, -0.76089300791e-16, -0.93419667835e-19];

/** thermal.rs tc_emf: the ITS-90 reference function (mV, t in degC) */
export function tcEmf(kind: string, tempC: number): number {
  const poly = (coeffs: number[]) => { let acc = 0; for (let idx = coeffs.length - 1; idx >= 0; idx--) acc = acc * tempC + coeffs[idx]; return acc; };
  switch (kind) {
    case 'J': return tempC > 760 ? poly(J_HI) : poly(J);
    case 'T': return tempC < 0 ? poly(T_NEG) : poly(T_POS);
    case 'E': return poly(tempC < 0 ? E_NEG : E);
    case 'N': return poly(tempC < 0 ? N_NEG : N);
    default: return tempC < 0 ? poly(K_NEG) : poly(K_POS) + 0.118597600000 * Math.exp(-0.118343200000e-03 * (tempC - 126.9686) * (tempC - 126.9686));
  }
}

class Tcouple extends Dev {
  spec: ParamSpec = {};
  ok = true; kind = 'K'; r = 10; e = 0;
  setup() {
    const part = this.part, variant = part.variant;
    this.ok = (variant === undefined || VARIANTS.includes(variant)) && this.n.length === 2;
    if (!this.ok) {
      this.loadDiags = this.n.length !== 2
        ? [{ code: 'E_MODEL', message: `The JS live engine has no model for tcouple with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }]
        : [{ code: 'E_PARAM', message: `${this.id} (tcouple) variant ${variant} is unknown. Allowed values: ${VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${VARIANTS.join(', ')}.`, severity: 'error' }];
      this.open = true; return;
    }
    this.kind = variant ?? 'K';
    this.e = 1e-3 * (tcEmf(this.kind, num(part, 't_hot', 100)) - tcEmf(this.kind, num(part, 't_cold', 25)));
    this.r = num(part, 'r', 10);
  }
  // Norton: the source e (+ pin positive) behind r
  stampA(c: Ctx) { if (this.ok) stG(c, this.n[0], this.n[1], 1 / this.r); }
  stampZ(c: Ctx) { if (this.ok) stI(c, this.n[0], this.n[1], -this.e / this.r); }
  accept(c: Ctx) {
    if (!this.ok) return;
    const current = (nv(c, this.n[0]) - nv(c, this.n[1]) - this.e) / this.r;
    this.pinI = [current, -current];
  }
  extra() { return this.ok ? { emf: this.e } : null; }
}

export const DEVICES: Record<string, DevCtor> = { tcouple: Tcouple };
export const DISCRETE: string[] = [];
/** thermal.rs dc_info: the two pins joined */
export function dcGroups(part: BscPart): number[][] | null { return part.type === 'tcouple' ? [[0, 1]] : null; }
