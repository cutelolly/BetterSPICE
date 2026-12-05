/**
 * 动态英文 Toast / 常用短语的显示层翻译。
 *
 * 背景/约束：coreCommands.ts 与引擎仍生成英文消息，不能为了翻译改写其执行日志或测试契约。
 * 本模块只识别高频、结构稳定的消息；无法可靠解析的错误、路径、模型 issue 原样保留。
 * English 必须逐字返回输入，避免影响既有英文测试。
 */
import { formatMessage, locale } from './core';

/** 不含动态参数的常用按钮/提示短语；只收录可以安全逐字匹配的文本。 */
const FIXED: Readonly<Record<string, string>> = {
  Undo: 'toast.undo',
  'Open Diagnostics': 'toast.openDiagnostics',
  'Place now': 'toast.placeNow',
  'Close': 'common.close',
  'Cancel': 'common.cancel',
  'Done': 'common.done',
  'No problems. The circuit passed every pre-solve check.': 'diagnostics.empty',
};

/**
 * 翻译固定常用短语，未收录文本原样返回。
 *
 * 背景/约束：调用方可以用它处理 Toast action 等来自命令注册的标签；不会猜测长句或错误详情。
 *
 * @param text 原始英文短语，通常来自命令或组件。
 * @returns 中文环境且命中词表时返回译文；English、空字符串和未知文本均返回原文。
 * @example
 * translatePhrase('Undo'); // 中文环境 '撤销'
 * translatePhrase('Vendor model LM358 failed'); // 原样返回
 */
export function translatePhrase(text: string): string {
  if (locale.value !== 'zh') return text;
  const key = FIXED[text];
  return key ? formatMessage(locale.value, key) : text;
}

/**
 * 翻译高频 Toast，并保留文件名、路径和底层失败原因。
 *
 * 背景/约束：在 plainToastText() 之后调用；英文环境直接返回，保持既有文案和错误识别正则。
 * 识别失败时返回原文，不抛异常；只翻译 Saved 前缀和明确的数量句式，避免误伤模型/引擎消息。
 *
 * @param text 已经由 plainToastText 清理过的 Toast 文本。
 * @returns 命中的中文模板；否则返回原文本。
 * @example
 * translateToast('Saved LM358.lib'); // 中文环境 '已保存 LM358.lib'
 * translateToast('Copied 2 items'); // '已复制 2 个项目'
 * translateToast('Unexpected parser error at line 3'); // 原文
 */
export function translateToast(text: string): string {
  if (locale.value !== 'zh') return text;
  const saved = /^Saved (.+)$/.exec(text);
  if (saved) return formatMessage(locale.value, 'toast.saved', { name: saved[1] });
  const copied = /^Copied (\d+) items?$/.exec(text);
  if (copied) return formatMessage(locale.value, 'toast.copiedItems', { count: Number(copied[1]) });
  const activity = /^Cleared (\d+) (?:activity entry|activity entries)$/.exec(text);
  if (activity) return formatMessage(locale.value, 'toast.clearedActivity', { count: Number(activity[1]) });
  const consoleLines = /^Cleared (\d+) console lines?$/.exec(text);
  if (consoleLines) return formatMessage(locale.value, 'toast.clearedConsole', { count: Number(consoleLines[1]) });
  const rejected = /^That change was not made: ([\s\S]+)$/.exec(text);
  if (rejected) return formatMessage(locale.value, 'toast.thatChangeNotMade', { reason: rejected[1] });
  return translatePhrase(text);
}
