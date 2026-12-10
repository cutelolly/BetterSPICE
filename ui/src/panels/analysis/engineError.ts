// Plain words for an engine failure (ngspice's log arrives as one long text with " | " between its lines): a one-line
// summary, the likely cause, what to try, and the log split into lines for the "Show full log" box.
import { eng } from '@/shell/format';

/** The Diag a failed run is worded by: its first error, not a warning listed before it (an open resistor pin's warning
 *  was the message of an operating point that failed on a current source with no DC path, HX2-6). */
export function leadDiag<T extends { severity?: string }>(ds: T[]): T | undefined {
  return ds.find(d => /^error$/i.test(d.severity ?? '')) ?? ds[0];
}

export interface ErrorDiag { code?: string; message: string; fix?: string; parts?: string[]; time?: number | null; severity?: string }

export interface EngineErrorSummary {
  /** "ngspice stopped at 2.158 ms: timestep too small near Q1" */
  summary: string;
  cause: string;
  tryThis: string;
  /** Parts the failure names (for highlighting). */
  parts: string[];
  /** The engine's log, one line per entry; null when the message is a single sentence. */
  log: string[] | null;
  /** The first error's own fix (the Diagnostics entry), when it says more than the mapping. */
  fix?: string;
  /** Simulate already re-ran with convergence aids and that failed too (W_CONVERGENCE_AIDS error). */
  retried?: string;
}

/** The part an ngspice name points at: `q1`, `qm_q1-instance q1`, `node "xu1.57"`, `d.xu1.d.xe_n.d1`. The exporter
 *  names an element by the part id, or a letter + the id (bs_engine::export::elem); same rule as the Rust side
 *  (bs_models::accurate::part_of_ngspice_name). */
export function partOfNgspiceName(name: string, partIds: string[]): string | null {
  let n = name.replace(/["\\]/g, '').trim().toUpperCase();
  n = n.replace(/^NODE\s+/, '');
  const inst = n.split('-INSTANCE ');
  n = inst[inst.length - 1].trim();
  const clean = (id: string) => id.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const ids = partIds.map(id => [id, clean(id)] as const);
  for (const seg of n.split('.').filter(s => s.length > 1)) {
    const exact = ids.find(([, k]) => k === seg);
    if (exact) return exact[0];
    const pre = ids.find(([, k]) => seg.length === k.length + 1 && /^[A-Z]/.test(seg) && seg.slice(1) === k);
    if (pre) return pre[0];
  }
  return null;
}

/** Words for a node / element ngspice names that is not a part: an unnamed net N_x_y as `N@x,y` (the caller's
 *  prettyNetText turns that into "net R1 pin 2"), a named one as written. */
function netWords(name: string): string {
  const n = name.replace(/["\\]/g, '').trim().replace(/^node\s+/i, '');
  const m = /^n_(-?\d+)_(-?\d+)$/i.exec(n);
  return m ? `net N@${m[1]},${m[2]}` : `node ${n}`;
}

/** 错误摘要格式化函数；与 trf 兼容，省略时保留英文并替换命名参数。 */
export type EngineErrorTranslate = (english: string, params: Record<string, string | number>) => string;

/**
 * 生成失败位置的“near …”说明。
 * 用途：把 ngspice 报错中的器件或节点名称接到中文摘要后。
 * 参数：who 为引擎原始名称；partIds 为当前电路器件 id；t 为界面格式化函数；at 为真时使用 singular matrix 原有的“at”措辞。
 * 返回值：text 为可直接拼接的位置说明，who 为保留的原始名称，parts 为命中的器件。
 * 异常：名称无法解析时按普通网络名处理，不抛出异常。
 * 示例：near('q1', ['Q1'], trf) 返回“附近 Q1”及 parts ['Q1']。
 */
const near = (who: string | undefined, partIds: string[], t: EngineErrorTranslate, at = false) => {
  if (!who) return { text: '', who: '', parts: [] as string[] };
  const p = partOfNgspiceName(who, partIds);
  const target = p ?? netWords(who);
  return { text: t(at ? ' at {who}' : ' near {who}', { who: target }), who: target, parts: p ? [p] : [] };
};

interface Rule {
  test: RegExp;
  make: (m: RegExpExecArray, partIds: string[], d: ErrorDiag | undefined, t: EngineErrorTranslate) => { summary: string; parts: string[] };
  cause: string;
  tryThis: string;
}

/** Common ngspice failures (docs: manual, "Fix it" > Simulate). First match wins. */
export const NGSPICE_FAILURES: Rule[] = [
  {
    test: /timestep too small;?\s*time\s*=\s*([-+0-9.eE]+)(?:,\s*timestep\s*=\s*[-+0-9.eE]+)?(?::\s*trouble with ([^|]+))?/i,
    make: (m, ids, d, tr) => {
      const time = d?.time ?? Number(m[1]);
      const w = near(m[2]?.trim(), ids, tr);
      const at = isFinite(time) ? eng(time, 's', 4) : tr('an early time', {});
      return { summary: tr('ngspice stopped at {time}: timestep too small{where}', { time: at, where: w.text }), parts: d?.parts?.length ? d.parts : w.parts };
    },
    cause: 'Something there changes faster than the solver can follow: an op-amp coming out of saturation, a diode or transistor switching hard, a supply outside a part\'s rating, or a vendor model with an abrupt switch or clamp.',
    tryThis: 'In Setup (F6) lower the maximum step about ten times and set Integration method to Gear. Check that every supply stays inside the parts\' ratings and that the model fits the part (an op-amp, not a comparator).',
  },
  {
    test: /singular matrix:?\s*check nodes?\s+([^\s|]+)(?:\s+and\s+([^\s|]+))?/i,
    make: (m, ids, _d, tr) => {
      const w = near(m[1], ids, tr, true);
      return { summary: tr('ngspice could not solve the circuit: singular matrix{where}', { where: w.text }), parts: w.parts };
    },
    cause: 'A node has no DC path to ground (only capacitors, a current source, an open switch or an unconnected pin on it), or voltage sources and inductors form a loop.',
    tryThis: 'Connect the node, or add a large resistor (1 GΩ) from it to ground. Check the pins of vendor-model parts (an unmapped pin floats).',
  },
  {
    test: /(no convergence in [^|]*|iteration limit reached|operating point could not be simulated|transient op failed|gmin stepping failed[^]*source stepping failed)/i,
    make: (_m, _ids, _d, tr) => ({ summary: tr('ngspice found no DC operating point', {}), parts: [] }),
    cause: 'The circuit has no DC solution ngspice can reach from 0 V: positive feedback or a latch, a supply outside a model\'s range, a part with an enormous gain, or a pin left open.',
    tryThis: 'For a transient set Start from initial conditions to yes (Setup, F6). Check the supplies and the pin map of vendor models. Turn gmin / source stepping back on if Setup turned them off.',
  },
  {
    test: /(unable to find definition of model|could not find a valid modelname|unknown subckt|unknown model|subcircuit\s+\S+\s+not found|no such subcircuit|cannot find model)\s*:?\s*([^|]*)/i,
    make: (m, ids, _d, tr) => {
      // "unknown subckt: xu1 a b c NOSUCH" quotes the instance line: the model is its last word, the part its first
      const words = (m[2] ?? '').trim().split(/\s+/).filter(Boolean);
      const line = /unknown subckt/i.test(m[1]);
      const name = (line ? words[words.length - 1] : words[0])?.replace(/[^\w.+-]/g, '');
      const part = line && words[0] ? partOfNgspiceName(words[0], ids) : null;
      const model = name || tr('a model the netlist uses', {});
      return { summary: tr('ngspice could not find model {model}{used}', { model, used: part ? tr(' (used by {part})', { part }) : '' }), parts: part ? [part] : [] };
    },
    cause: 'The netlist uses a model or subcircuit that is not defined: the library file does not have it, the name differs, or an include is missing.',
    tryThis: 'Assign the model again (Assign model), or check that its .lib file defines that name.',
  },
  {
    test: /(Error on line [^|]*|unknown parameter[^|]*|syntax error[^|]*)/i,
    make: (m, _ids, _d, tr) => ({ summary: tr('ngspice rejected the netlist: {detail}', { detail: m[1].trim().slice(0, 120) }), parts: [] }),
    cause: 'A vendor model uses syntax ngspice does not read, even after the BetterSPICE conversion.',
    tryThis: 'Pick another model of the same part (the library often has a PSpice and an LTspice version), or report the model file.',
  },
];

/** Summary of a failed run. `message` is the error text (the first Diag's message); `diags` the run's Diags, when
 *  known (the part and time fields of the first, the convergence-aids note). Null when the message is not an
 *  ngspice failure and is short enough to show as it is. */
export function summarizeEngineError(message: string, partIds: string[], diags: ErrorDiag[] = [], translate?: EngineErrorTranslate): EngineErrorSummary | null {
  const tr: EngineErrorTranslate = translate ?? ((english, params) => english.replace(/\{([A-Za-z0-9_]+)\}/g, (_, key: string) => String(params[key] ?? `{${key}}`)));
  const ng = /ngspice/i.test(message);
  const lines = message.split(/\s+\|\s+/).map(s => s.trim()).filter(Boolean);
  const first = diags.find(d => d.message === message) ?? diags[0];
  const retried = diags.find(d => d.code === 'W_CONVERGENCE_AIDS' && String(d.severity ?? '').toLowerCase() === 'error')?.message;
  for (const r of NGSPICE_FAILURES) {
    const m = r.test.exec(message);
    if (!m) continue;
    const { summary, parts } = r.make(m, partIds, first, tr);
    return { summary, cause: tr(r.cause, {}), tryThis: tr(r.tryThis, {}), parts, log: lines.length > 1 ? lines : null, fix: first?.fix && !/^See the message/.test(first.fix) ? tr(first.fix, {}) : undefined, retried: retried ? tr(retried, {}) : undefined };
  }
  if (!ng && lines.length <= 1 && message.length <= 300) return null;
  const head = (lines[0] ?? message).replace(/^ngspice \(accurate mode\) failed:\s*/i, '');
  return {
    summary: ng ? tr('ngspice failed: {detail}{more}', { detail: head.slice(0, 160), more: head.length > 160 ? '…' : '' }) : head.slice(0, 200) + (head.length > 200 ? '…' : ''),
    cause: ng ? tr('ngspice stopped with a message BetterSPICE does not recognise. The full log says what it was doing.', {}) : '',
    tryThis: ng ? tr('Check the parts the log names. Setup (F6) has the maximum step, integration method and start-from-initial-conditions settings.', {}) : '',
    parts: first?.parts ?? [],
    log: lines.length > 1 || message.length > 300 ? lines : null,
    fix: first?.fix && !/^See the message/.test(first.fix) ? tr(first.fix, {}) : undefined,
    retried: retried ? tr(retried, {}) : undefined,
  };
}
