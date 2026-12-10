// How fast the live view really runs, in words: circuit time per real second, set against the timebase asked for.
// One source for the toolbar note, its tooltip and the banner (owner, 3 Dec: "how fast the sim is actually running,
// it was not clear"). The numbers are the measured rate (state/sim.ts liveRate) and the timebase (speed).
import { eng } from './format';
import { trf } from '@/i18n/tr';

/** rate / timebase as a short multiplier: 0.16×, 0.5×, 1× (never a rounded-up 1× for a view that is behind). */
export function speedRatio(rate: number, sp: number): string {
  if (!(rate > 0) || !(sp > 0)) return '–';
  const r = rate / sp;
  if (r >= 0.995 && r < 1.005) return '1×';
  if (r < 1) {
    // rounded down, so a view that is behind never reads as 1×
    const d = r < 0.01 ? Number(r.toPrecision(2)) : Math.floor(r * 100) / 100;
    return String(d) + '×';
  }
  return r.toPrecision(2) + '×';
}

/**
 * 生成实际运行速度的完整说明。
 *
 * 背景：1.1.0 要求工具栏、提示和横幅共用同一速率口径。中文分支不能只在组件外层翻译，
 * 否则嵌入提示的长句仍为英文；因此在此唯一来源中按完整模板本地化，英文测试继续匹配原文。
 *
 * @param rate 每秒实际推进的仿真时间（秒/真实秒）。
 * @param sp 设定时基（秒/真实秒），必须大于零才有比率意义。
 * @returns 当前语言的完整速度说明，包含实际速率、倍率和设定时基。
 * @throws 本函数不主动抛出异常；非法数值由 eng 与 speedRatio 显示占位文本。
 * @example
 * runSpeedLong(162e-6, 1e-3); // 英文：162 µs of circuit time per real second, 0.16× the 1 ms/s timebase
 */
export function runSpeedLong(rate: number, sp: number): string {
  return trf('{rate} of circuit time per real second, {ratio} the {timebase}/s timebase', { rate: eng(rate, 's', 3), ratio: speedRatio(rate, sp), timebase: eng(sp, 's', 3) });
}

/**
 * 生成工具栏和横幅使用的短速度文本。
 *
 * 背景：发布说明要求直接显示“0.21× speed”；中文界面使用完整短语词条，倍率与单位保持不变。
 *
 * @param rate 每秒实际推进的仿真时间。
 * @param sp 设定时基。
 * @returns 例如 `0.16× speed`；中文缺译时回退英文原文。
 * @throws 本函数不主动抛出异常。
 * @example
 * runSpeedShort(162e-6, 1e-3); // '0.16× speed'
 */
export function runSpeedShort(rate: number, sp: number): string {
  return trf('{ratio} speed', { ratio: speedRatio(rate, sp) });
}

/** What the banner needs to tell the step story: the raised max step `d`, the circuit's own `b`, the mean step really
 *  taken `mean` (state/sim.ts liveMeanDt, 0 = not measured) and whether the view is behind the timebase. */
export interface StepFacts { raised: boolean; behind: boolean; d: number; b: number; mean: number; rate: number; sp: number }

/** Balanced or Fast has raised the max step, the view is still behind, and the steps really taken stay far below that
 *  max (a quarter of it or less): the circuit's switching edges set the step, so raising the max buys nothing. */
export function edgeBound(s: StepFacts): boolean {
  return s.raised && s.behind && s.mean > 0 && s.mean < s.d / 4;
}

/**
 * 生成横幅中的步长说明子句（首字母不大写、句末不加句号）。
 *
 * 背景：若电路边沿迫使实际步长远低于允许的最大步长，应显示实际平均步长，避免把
 * Balanced/Fast 的最大步长误认为真实步长；其他情况显示提高后的步长及电路原始步长。
 * 文案在本函数内按完整模板本地化，调用方只负责大写首字母和拼接。
 *
 * @param s 实时步长、平均步长、速率及是否落后的事实集合。
 * @param qualityLabel 实时质量名称；保留参数以兼容既有调用方，当前文案不直接嵌入。
 * @returns 当前语言的步长子句；未提高最大步长时返回空字符串。
 * @throws 本函数不主动抛出异常；数值格式化错误由 eng 处理。
 * @example
 * stepClause(facts, 'Balanced'); // 'step 50 µs (circuit 200 ns)'
 */
export function stepClause(s: StepFacts, _qualityLabel: string): string {
  if (edgeBound(s)) return trf('step {time}', { time: eng(s.mean, 's', 2) });
  if (s.raised) return trf('step {step} (circuit {base})', { step: eng(s.d, 's', 3), base: eng(s.b, 's', 3) });
  return '';
}

/** The status bar's step: the mean step really taken (state/sim.ts liveMeanDt) when it is clearly below the max step the
 *  live view allows, with that max beside it ("40 ns (max 50 µs)"); else the max step alone. `title` names both. */
export function statusStep(d: number, mean: number): { text: string; title: string } {
  if (!(d > 0)) return { text: eng(d, 's'), title: '' };
  if (mean > 0 && mean < 0.8 * d) {
    return {
      text: trf('{mean} (max {max})', { mean: eng(mean, 's', 3), max: eng(d, 's', 3) }),
      title: trf("Mean step really taken over the last half second: {mean}. The live view's max step is {max}; the circuit's edges, sources and error control keep the steps shorter.", { mean: eng(mean, 's', 3), max: eng(d, 's', 3) }),
    };
  }
  return { text: eng(d, 's'), title: trf("The live view's max step {max}; the steps taken are about as long.", { max: eng(d, 's', 3) }) };
}
