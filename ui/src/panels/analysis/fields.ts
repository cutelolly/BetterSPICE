// Simulation setup fields: each with a one-line plain-English explanation.
import type { AnalysisKind, Params } from './types';
import { eng } from '@/shell/format';
import { t } from '@/i18n';

export interface Field {
  key: string; label: string; unit?: string; def: string; help: string; options?: string[]; /** placeholder when empty */ ph?: string;
  /** words shown for the option codes (the codes stay the saved values) */ labels?: Record<string, string>;
  /** suggestions from the circuit: its sources, named nets, probes, or part.key values; 'break': a loop break point */ pick?: 'source' | 'node' | 'probe' | 'param' | 'measure' | 'break';
  /** shown only when this holds for the setup (the parameter step's fields for a part value, a temperature step or corners) */
  when?: (p: Params) => boolean;
}

export const KIND_LABEL: Record<AnalysisKind, string> = {
  tran: 'Transient', ac: 'AC sweep', dc: 'DC sweep', op: 'Operating point', step: 'Parameter step', fft: 'FFT', tol: 'Tolerance', noise: 'Noise', pz: 'Pole-zero', loop: 'Loop gain',
};

/**
 * 获取当前界面语言下的分析类型名称。
 *
 * 背景/约束：KIND_LABEL 继续作为英文基准供运行记录、摘要和既有测试使用；界面标签必须调用本函数，
 * 才能在语言 signal 变化时由 Preact 重新渲染。未知类型不会被猜测翻译，直接回退英文基准。
 *
 * @param k AnalysisKind 联合类型中的分析代码，例如 'fft' 或 'ac'。
 * @returns 当前语言的类型名称；中文缺键时由 i18n 自动回退英文。
 * @example
 * kindLabel('fft'); // 英文环境返回 'FFT'，中文环境返回 'FFT'
 * kindLabel('tran'); // 中文环境返回 '瞬态分析'
 */
export function kindLabel(k: AnalysisKind): string {
  return t(`analysis.kind.${k}`);
}

/** Label inside a sentence ("Run AC sweep", "Ran transient"): acronyms keep their case. */
export function kindInText(k: AnalysisKind): string {
  const l = KIND_LABEL[k], first = l.split(' ')[0];
  return first === first.toUpperCase() ? l : l[0].toLowerCase() + l.slice(1);
}

export const KIND_HELP: Record<AnalysisKind, string> = {
  tran: 'Runs the circuit through time, like a scope capture: voltages and currents from t = 0 to the stop time.',
  ac: 'Finds the small-signal frequency response (gain and phase) around the operating point. Use it for filters and loop stability.',
  dc: 'Slowly sweeps one source and records the steady-state result at each value. Use it for transfer curves and I-V curves.',
  op: 'Solves the DC steady state once: every node voltage and branch current with capacitors open and inductors shorted.',
  step: 'Repeats the chosen analysis once per parameter value, so you can compare, for example, five load resistors on one plot. It can also step the circuit temperature, or run the worst-case corners of supply and temperature, each run labelled.',
  fft: 'Turns a transient result into a spectrum, showing which frequencies are present and how strong they are.',
  tol: 'Repeats an analysis with every toleranced part value drawn at random (Monte Carlo) or set to its extremes (worst case). Shows all runs at once, how a measurement spreads and how many runs meet its limits.',
  noise: 'Finds the electrical noise at an output over frequency: thermal noise of resistors, shot and flicker noise of diodes and transistors. Shows the noise density, what each part adds, the noise referred to the input and the total over a band.',
  pz: 'Finds the poles and zeros of the transfer function from an input source to an output node at the operating point: their frequency, damping and Q, on the s-plane and in a table.',
  loop: 'Finds the loop gain of a feedback loop (an op-amp circuit, a regulator) and how stable it is: the crossover frequency, the phase margin and the gain margin. The loop is opened at one point you mark, with no change to the circuit: two small signals are injected there and combined (double injection), which is exact even where the parts load each other.',
};

export const FIELDS: Record<AnalysisKind, Field[]> = {
  tran: [
    { key: 'stop', label: 'Stop time', unit: 's', def: '200m', help: 'How long the simulated capture lasts.' },
    { key: 'start', label: 'Start saving at', unit: 's', def: '0', help: 'Results before this time are computed but not kept, useful to skip start-up.' },
    { key: 'maxStep', label: 'Maximum timestep', unit: 's', def: '', ph: 'Auto', help: 'The solver never takes a step longer than this. Smaller is more accurate and slower. Empty or Auto picks it from the circuit.' },
    { key: 'method', label: 'Integration method', def: 'trap', options: ['trap', 'gear', 'be'], labels: { trap: 'Trapezoidal (accurate)', gear: 'Gear-2 (damps ringing)', be: 'Backward Euler (most stable)' }, help: 'Trapezoidal is the most accurate and the default. Gear-2 (second order) damps ringing in stiff circuits and allows a larger step, at some cost in accuracy. Backward Euler (first order) is the most stable and damps the most.' },
    { key: 'uic', label: 'Start from initial conditions', def: 'no', options: ['no', 'yes'], labels: { no: 'No (DC operating point)', yes: 'Yes (ic values)' }, help: 'Yes skips the DC operating point and starts capacitors and inductors at their ic values.' },
  ],
  ac: [
    { key: 'source', label: 'Input source', def: 'V1', pick: 'source', help: 'The source that gets the 1 V small-signal stimulus. The plot is relative to it.' },
    { key: 'fStart', label: 'Start frequency', unit: 'Hz', def: '1', help: 'Lowest frequency in the sweep.' },
    { key: 'fStop', label: 'Stop frequency', unit: 'Hz', def: '1Meg', help: 'Highest frequency in the sweep.' },
    { key: 'ppd', label: 'Points per decade', def: '50', help: 'How many frequencies are computed per factor of ten. More points give smoother curves.' },
    { key: 'out', label: 'Output node', def: '', pick: 'node', help: 'Also plot this net, e.g. VOUT or V(VOUT). The plot always shows the probes (press P and click a net to add one).' },
  ],
  dc: [
    { key: 'source', label: 'Swept source', def: 'V1', pick: 'source', help: 'The voltage or current source whose value is stepped.' },
    { key: 'start', label: 'Start value', unit: 'V', def: '0', help: 'First value of the sweep.' },
    { key: 'stop', label: 'Stop value', unit: 'V', def: '12', help: 'Last value of the sweep.' },
    { key: 'step', label: 'Increment', unit: 'V', def: '10m', help: 'Distance between two sweep points. Smaller gives finer curves.' },
  ],
  op: [
    { key: 'gmin', label: 'Gmin stepping', def: 'auto', options: ['auto', 'off'], labels: { auto: 'Automatic', off: 'Off' }, help: 'Adds tiny conductances to ground and removes them gradually if the first attempt does not converge.' },
    { key: 'srcStep', label: 'Source stepping', def: 'auto', options: ['auto', 'off'], labels: { auto: 'Automatic', off: 'Off' }, help: 'Ramps all sources up from zero if gmin stepping alone does not converge.' },
  ],
  step: [
    { key: 'mode', label: 'Step', def: 'param', options: ['param', 'temp', 'corners'], labels: { param: 'A part value', temp: 'Temperature', corners: 'Corners: supply and temperature' }, help: 'What changes from run to run: one part value, the circuit temperature, or the worst-case corners (supply low, nominal and high at each temperature).' },
    { key: 'param', label: 'Parameter', def: '', pick: 'param', ph: 'part.key, for example R1.r', when: p => !p.mode || p.mode === 'param', help: 'Which part value to vary, written as part.key, for example R1.r or C1.c. Defaults to the first resistor of the circuit.' },
    { key: 'values', label: 'Values', def: '100, 220, 470, 1k, 2.2k', when: p => !p.mode || p.mode === 'param', help: 'Up to 12 values, separated by commas, one run each.' },
    { key: 'supply', label: 'Supply source', def: '', pick: 'source', ph: 'empty: the first DC source', when: p => p.mode === 'corners', help: 'The source whose value is the supply, for example VIN. Its voltage (or current) takes each supply value below.' },
    { key: 'supplyValues', label: 'Supply values', def: '', ph: 'min, nominal, max', when: p => p.mode === 'corners', help: 'The supply low, nominal and high, for example 10.8, 12, 13.2. Empty: the source\'s own value and 10 % either side.' },
    { key: 'temps', label: 'Temperatures (°C)', def: '-40, 25, 85', when: p => p.mode === 'temp' || p.mode === 'corners', help: 'A list such as -40, 25, 85 or a range such as -40 to 125 step 25, up to 12 runs. Every part whose model depends on temperature runs at it.' },
    { key: 'base', label: 'Analysis to repeat', def: 'tran', options: ['tran', 'ac', 'dc', 'op'], labels: { tran: 'Transient', ac: 'AC sweep', dc: 'DC sweep', op: 'Operating point' }, help: 'The analysis that runs once per value with its own settings from its tab.' },
    { key: 'signal', label: 'Probe to plot', def: '', pick: 'probe', ph: 'empty: every probe', help: 'The probe label to compare across the values, for example V out. Empty plots every probe once per value.' },
  ],
  tol: [
    { key: 'base', label: 'Analysis to repeat', def: 'tran', options: ['tran', 'ac', 'dc', 'op'], labels: { tran: 'Transient', ac: 'AC sweep', dc: 'DC sweep', op: 'Operating point' }, help: 'Runs with the settings of its own tab. Its probes and the saved measurements are what the runs are judged by.' },
    { key: 'mode', label: 'Method', def: 'mc', options: ['mc', 'worst'], labels: { mc: 'Monte Carlo (random values)', worst: 'Worst case (extreme values)' }, help: 'Monte Carlo draws every part value at random inside its tolerance. Worst case sets every part to its low or high end: all corners up to 8 parts, the most sensitive parts first beyond that.' },
    { key: 'runs', label: 'Runs', unit: '', def: '200', help: 'Monte Carlo runs, 1 to 20000. Worst case ignores it.' },
    { key: 'seed', label: 'Seed', unit: '', def: '1', help: 'The same seed gives the same runs, here and in the bspice command line.' },
    { key: 'metric', label: 'Order corners by', def: '', pick: 'measure', ph: 'empty: the first measurement', help: 'Worst case with more than 8 toleranced parts orders its corners by how much each part moves this measurement.' },
  ],
  noise: [
    { key: 'out', label: 'Output node', def: '', pick: 'node', ph: 'for example OUT', help: 'The net whose noise is measured, e.g. OUT, or V(OUT,REF) for the noise between two nets.' },
    { key: 'source', label: 'Input source', def: 'V1', pick: 'source', help: 'The source the noise is referred to: input noise = output noise divided by the gain from this source.' },
    { key: 'fStart', label: 'Start frequency', unit: 'Hz', def: '1', help: 'Lowest frequency in the sweep. The totals are integrated from here.' },
    { key: 'fStop', label: 'Stop frequency', unit: 'Hz', def: '1Meg', help: 'Highest frequency in the sweep. The totals are integrated up to here.' },
    { key: 'ppd', label: 'Points per decade', def: '20', help: 'How many frequencies are computed per factor of ten.' },
  ],
  loop: [
    { key: 'at', label: 'Break point', def: '', pick: 'break', ph: 'for example U1.in- or VINJ', help: 'Where the loop is opened: a wire in the loop (pick it), a pin such as U1.in- (the pin is cut off its net), a net that joins two pins, or a 0 V source in series with the loop. Any point the whole loop signal passes through gives the same result.' },
    { key: 'fStart', label: 'Start frequency', unit: 'Hz', def: '10', help: 'Lowest frequency in the sweep. The loop gain here is shown as the low-frequency gain.' },
    { key: 'fStop', label: 'Stop frequency', unit: 'Hz', def: '10Meg', help: 'Highest frequency in the sweep. It should lie well above the crossover.' },
    { key: 'ppd', label: 'Points per decade', def: '20', help: 'How many frequencies are plotted per factor of ten. The crossover and margins are solved exactly between points.' },
  ],
  pz: [
    { key: 'out', label: 'Output node', def: '', pick: 'node', ph: 'for example OUT', help: 'The output of the transfer function, e.g. OUT, or V(OUT,REF) for a difference.' },
    { key: 'source', label: 'Input source', def: 'V1', pick: 'source', help: 'The input of the transfer function: a voltage source gives a voltage gain, a current source a transimpedance.' },
  ],
  fft: [
    { key: 'signal', label: 'Signal', def: '', pick: 'probe', ph: 'empty: the first probe', help: 'The probe (its label) whose transient waveform is analysed.' },
    { key: 'window', label: 'Window', def: 'hann', options: ['hann', 'blackman', 'rect'], labels: { hann: 'Hann', blackman: 'Blackman', rect: 'Rectangular (none)' }, help: 'Tapers the capture edges to reduce leakage. Hann is a good default. Rect keeps exact amplitudes for periodic signals.' },
    { key: 'points', label: 'Points', def: '65536', options: ['4096', '16384', '65536', '262144'], labels: { 4096: '4,096', 16384: '16,384', 65536: '65,536', 262144: '262,144' }, help: 'Least number of points taken from the waveform (the FFT takes at least one per simulated sample, so nothing folds down). More points show higher frequencies. The frequency resolution is set by the length of the data: stop time minus "Use data from".' },
    { key: 'from', label: 'Use data from', unit: 's', def: '100m', help: 'Skips start-up transients: only data after this time is analysed.' },
  ],
};

/** A setup number as the fields show it, in engineering notation the fields read back ("1M", "10", "100µ", "1.59155k"). */
export function engText(x: number): string {
  return eng(x, '', 6).replace(/[\u2060\u2009]/g, '');
}

export function defaults(kind: AnalysisKind): Params {
  return Object.fromEntries(FIELDS[kind].map(f => [f.key, f.def]));
}
