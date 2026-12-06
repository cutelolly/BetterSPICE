// How big an ngspice transient is heading to be (desktop app). ngspice adds a point at every switching edge, so its points
// are not known before the run: the mains flyback example made 4.95 million where its stop time over its maximum step gives
// 90,000. While the run goes, bs_ngspice projects the whole run from the points so far (simulate_progress `memory`, from
// 3 % of the run on), and the run stops with E_MEMORY when that heads over the memory limit. This module turns the
// projection into the run notice's warning, and words the pre-run count honestly: a lower bound until a run of the
// circuit has measured how many points it really makes. No imports, so node --test runs it (ui/tests/run-memory.test.mjs).
import type { SimMemory } from '../../agent/desktop';

/** Where an ngspice transient is heading, when that is big. */
export interface MemoryWarning {
  /** points so far, and signals saved (the time axis not counted) */ points: number; signals: number;
  /** points of the whole run at this rate */ projected: number;
  /** bytes of the whole result, and of memory while it comes in */ bytes: number; need: number;
  /** the memory limit the run stops at (null: none known) and where it comes from */ limit: number | null; from: string;
  /** the setup's own count, stop / max step, and how many times that the run is heading for */ setupSteps: number; times: number;
  /** the projection is over the limit: the run is stopping */ over: boolean;
  /** the recent part of the run makes clearly more points per share than the part before it: the run can make more again,
   *  so the figures are said as "at least" */ rising: boolean;
  /** the share of the run done (0 to 1) */ frac: number;
}

/** The warning for a run heading for a big result, or null. Big: the whole result over `budget` values (the size the
 *  pre-run notice asks about, ALL_BUDGET) or its memory need over half the limit. `factor`: bytes of memory per byte of
 *  result when the progress does not give the need (MEM_FACTOR).
 *  `recent`: the whole run's points projected from the recent progress (estimate.ts projectRest over the polls of this
 *  run). bs_ngspice projects from the average so far, which a fast start-up flatters: the mains flyback example was
 *  "heading for about 432,768 points" at 18 % and made 4.95 million. The larger of the two is shown, "at least" while
 *  the points per share of the run still rise. The stop itself (E_MEMORY) stays bs_ngspice's. */
export function memoryWarning(m: SimMemory | null | undefined, setupSteps: number, budget: number, factor: number, recent?: { total: number; lowerBound: boolean } | null): MemoryWarning | null {
  const avg = m?.projected_points;
  if (!m || avg === undefined || !(avg > 0) || !isFinite(avg)) return null;
  const projected = recent && isFinite(recent.total) && recent.total > avg ? recent.total : avg;
  const rising = !!recent?.lowerBound;
  const bytes = (m.projected_bytes ?? avg * (m.signals + 1) * 8) * (projected / avg);
  const need = (m.projected_need !== undefined && m.projected_bytes ? m.projected_need / m.projected_bytes : factor) * bytes;
  const limit = m.limit ?? null;
  if (!(projected * m.signals > budget || (limit !== null && need > limit / 2))) return null;
  const over = limit !== null && m.projected_need !== undefined && m.projected_need > limit;
  return { points: m.points, signals: m.signals, projected, bytes, need, limit, from: m.limit_from ?? '', setupSteps, times: setupSteps > 0 ? projected / setupSteps : NaN, over, rising, frac: m.points / avg };
}

/** 界面格式化函数：与 trf 兼容，接收英文模板及命名参数并返回当前语言文本。 */
export type MemoryTextTranslate = (english: string, params: Record<string, string | number>) => string;

/** 2.7 GB, 240 MB, 12 kB；单位不属于翻译文本，任何语言均保持不变。 */
export const fmtBytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);
/**
 * 将点数写成适合警告正文的简短数量。
 * 用途：大数字使用“million”避免长数字占用提示空间。
 * 参数：n 为点数；translate 为可选的界面翻译函数，省略时保持英文以兼容 Node 回归测试。
 * 返回值：例如“5.0 million”；中文界面可返回“500 万”。
 * 异常：本函数不主动抛出异常；非有限数由调用方先过滤。
 * 示例：fmtCount(4.95e6) === '5.0 million'。
 */
export const fmtCount = (n: number, translate?: MemoryTextTranslate): string => n >= 1e6
  ? translate ? translate('{value} million', { value: (n / 1e6).toFixed(1) }) : `${(n / 1e6).toFixed(1)} million`
  : Math.round(n).toLocaleString('en-US');

/**
 * 生成内存预警的标题与详情。
 * 用途：把运行规模、已完成比例、结果大小、内存需求和上限组织成两句可读提示。
 * 背景：默认输出必须与既有英文回归测试逐字一致；界面传入 trf 后才切换为当前语言。
 * 参数：w 为 memoryWarning() 的投影结果；translate 为可选的 trf 兼容函数。
 * 返回值：head 是首句规模预警，detail 是进度、内存及上限说明。
 * 异常：不主动捕获格式化异常；调用方需保证 w 来自有效投影。
 * 示例：memoryWarningText(w) 返回英文；memoryWarningText(w, trf) 返回中文界面文案。
 */
export function memoryWarningText(w: MemoryWarning, translate?: MemoryTextTranslate): { head: string; detail: string } {
  const t: MemoryTextTranslate = translate ?? ((english, params) => english.replace(/\{([A-Za-z0-9_]+)\}/g, (_, key: string) => String(params[key] ?? `{${key}}`)));
  const times = isFinite(w.times) && w.times >= 1.5
    ? t(', {rising}{times} times the {steps} steps its stop time over its maximum step gives', { rising: w.rising ? t('at least ', {}) : '', times: Math.round(w.times), steps: fmtCount(w.setupSteps, t) })
    : '';
  const q = w.rising ? t('at least', {}) : t('about', {});
  const head = t('This run is heading for {q} {points} points of {signals} signals{times}.', { q, points: fmtCount(w.projected, t), signals: w.signals, times });
  const so = t('It has made {points} in the first {percent} % of the way.', { points: fmtCount(w.points, t), percent: Math.max(1, Math.round(w.frac * 100)) })
    + (w.rising
      ? t(' Each part of the run makes more points than the part before, so it can be more.', {})
      : t(' The figure is projected from the recent progress and moves as the run goes.', {}));
  const limit = w.limit === null ? '' : w.over
    ? t(' That is over the limit of {limit} ({from}), so the run stops now and keeps nothing.', { limit: fmtBytes(w.limit), from: w.from })
    : w.need > w.limit
      ? t(' At this rate it heads over the limit of {limit} ({from}) and stops before the end, keeping nothing.', { limit: fmtBytes(w.limit), from: w.from })
      : t(' The limit is {limit} ({from}). If the run heads over it, it stops and keeps nothing.', { limit: fmtBytes(w.limit), from: w.from });
  return {
    head,
    detail: so + t(' That is {q} {bytes} of results and {need} of memory while they come in.', { q, bytes: fmtBytes(w.bytes), need: fmtBytes(w.need) }) + limit
      + t(' ngspice adds a point at every switching edge, so the setup alone cannot tell.', {}),
  };
}

/** The pre-run count of an ngspice transient: stop / max step, times the points per step this circuit's last run made
 *  (`ratio`, measured) when there is one. Without one the count is a lower bound: a switching circuit makes far more. */
export function preRunPoints(steps: number, ngspice: boolean, ratio?: number): { steps: number; lowerBound: boolean; ratio?: number } {
  if (!ngspice) return { steps, lowerBound: false };
  if (ratio !== undefined && ratio > 0 && isFinite(ratio)) return { steps: steps * Math.max(1, ratio), lowerBound: false, ratio };
  return { steps, lowerBound: true };
}
