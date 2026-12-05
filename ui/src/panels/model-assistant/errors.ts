/**
 * 模型助手底层中文校验消息的显示层本地化。
 *
 * 背景/约束：derivative.ts、llm.ts 和既有单元测试使用稳定中文错误作为失败契约，不能为了 i18n
 * 直接改写这些异常。本模块只在组件展示前识别完整或带命名参数的已知句式；未知错误、网络底层
 * 原因、MPN、参数键和枚举值原样保留。英文界面因此不会大面积出现中文，同时诊断信息不丢失。
 */
import { formatMessage, locale } from '@/i18n/core';

/** 不含动态参数的完整中文消息到词典键的映射；匹配顺序不影响这些精确文本。 */
const FIXED: Readonly<Record<string, string>> = {
  '没有识别出可修改的参数；请从参数表选择键并使用“参数=数值”。': 'assistant.errorNoChangeRequest',
  '参数是自由文本、曲线或复杂数据，不能由模型助手修改。': 'assistant.errorComplexParam',
  '参数是枚举，必须使用允许的字符串值。': 'assistant.errorEnumType',
  '参数必须是有限数值。': 'assistant.errorFinite',
  '新型号不能为空。': 'assistant.errorMpnRequired',
  '新型号最长 64 个字符。': 'assistant.errorMpnLength',
  '新型号只能以字母或数字开头，并包含字母、数字、点、下划线、加号或连字符；不得包含路径片段。': 'assistant.errorMpnChars',
  '通用子电路的引脚顺序尚未完成映射；请选择有标准器件符号的相似模型。': 'assistant.errorSubckt',
  '至少修改一个参数后才能另存派生模型；若只需复制型号，请使用零件库复制功能。': 'assistant.errorNoDerivativeChanges',
  '可选 AI 服务未启用。': 'assistant.errorLlmDisabled',
  '请填写 1–128 字符的 AI 模型名称。': 'assistant.errorLlmModel',
  'API Key 过长。': 'assistant.errorApiKeyLength',
  'AI 服务地址不是有效 URL。': 'assistant.errorUrlInvalid',
  'AI 服务必须使用 HTTPS；仅本机 localhost 允许 HTTP。': 'assistant.errorUrlProtocol',
  'AI 服务地址不得包含用户名、密码、查询串或片段；密钥只填写在 API Key 字段。': 'assistant.errorUrlParts',
  'AI 响应为空或超过 64 KiB，已拒绝。': 'assistant.errorEmptyResponse',
  'AI 未返回合法 JSON；已保留本地参数编辑，不应用其建议。': 'assistant.errorInvalidJson',
  'AI 响应根必须是对象。': 'assistant.errorRootObject',
  'AI 建议的 changes 数组缺失或超出数量限制。': 'assistant.errorChangesLimit',
  'AI 建议包含非对象条目。': 'assistant.errorChangeObject',
  'AI 建议包含非法参数键。': 'assistant.errorChangeKey',
  'AI 建议不是有限数值。': 'assistant.errorNonFinite',
  'AI 服务没有可读取的响应体。': 'assistant.errorNoBody',
  'AI 响应超过 64 KiB，已拒绝。': 'assistant.errorBodyTooLarge',
  'AI 服务响应不是合法 JSON。': 'assistant.errorResponseJson',
  'AI 响应缺少 choices[0].message.content。': 'assistant.errorMissingContent',
  'AI 请求超过 20 秒已取消；本地检索和参数编辑仍可使用。': 'assistant.errorTimeout',
  '已取消 AI 请求；本地参数编辑仍保留。': 'assistant.errorCancelled',
};

/** 带命名捕获组的已知句式；捕获组名与词典占位符一一对应，避免按空格切分含空格的枚举值。 */
const PATTERNS: ReadonlyArray<{ pattern: RegExp; key: string }> = [
  { pattern: /^无法唯一确定参数“(?<phrase>.+?)”；请使用界面中的参数键=值形式。$/, key: 'assistant.errorAmbiguousParam' },
  { pattern: /^参数 (?<key>\S+) 的单位“(?<unit>.+?)”无法安全换算。$/, key: 'assistant.errorUnit' },
  { pattern: /^参数 (?<key>\S+) 不在当前器件的可编辑参数表中。$/, key: 'assistant.errorUnknownParam' },
  { pattern: /^参数 (?<key>\S+) 是自由文本、曲线或复杂数据，不能由模型助手修改。$/, key: 'assistant.errorComplexParam' },
  { pattern: /^参数 (?<key>\S+) 只允许：(?<values>.+)。$/, key: 'assistant.errorAllowedValues' },
  { pattern: /^参数 (?<key>\S+) 是枚举，必须使用允许的字符串值。$/, key: 'assistant.errorEnumType' },
  { pattern: /^参数 (?<key>\S+) 必须是有限数值。$/, key: 'assistant.errorFinite' },
  { pattern: /^参数 (?<key>\S+)=(?<value>\S+) 小于最小值 (?<min>\S+)。$/, key: 'assistant.errorMin' },
  { pattern: /^参数 (?<key>\S+)=(?<value>\S+) 大于最大值 (?<max>\S+)。$/, key: 'assistant.errorMax' },
  { pattern: /^参数 (?<key>\S+) 必须大于 (?<limit>\S+)。$/, key: 'assistant.errorGreaterThan' },
  { pattern: /^参数 (?<key>\S+) 必须大于等于 (?<limit>\S+)。$/, key: 'assistant.errorAtLeast' },
  { pattern: /^参数 (?<key>\S+) 必须小于等于 (?<limit>\S+)。$/, key: 'assistant.errorAtMost' },
  { pattern: /^参数 (?<key>\S+) 必须是整数。$/, key: 'assistant.errorInteger' },
  { pattern: /^型号 (?<name>.+?) 已存在；请使用新的唯一名称，避免覆盖或混淆。$/, key: 'assistant.errorMpnExists' },
  { pattern: /^参数 (?<key>\S+) 未能写入，请检查定义。$/, key: 'assistant.errorWriteParam' },
  { pattern: /^AI 对参数 (?<key>\S+) 给出了重复建议。$/, key: 'assistant.errorDuplicateKey' },
  { pattern: /^AI 建议 (?<key>\S+) 的值必须是数字或受控字符串。$/, key: 'assistant.errorChangeValue' },
  { pattern: /^AI 建议 (?<key>\S+) 不是有限数值。$/, key: 'assistant.errorNonFinite' },
  { pattern: /^AI 服务返回 HTTP (?<status>\d+)；未应用任何建议。$/, key: 'assistant.errorHttp' },
];

/**
 * 将一条已知中文错误转换为当前语言；未知文本原样返回。
 *
 * 背景/约束：此函数只做展示层匹配，不重新执行解析、不推断参数是否合法。AI 聚合校验错误会去掉
 * 固定前缀后逐条递归映射，再以空格连接；递归仅作用于已经剥离前缀的内容，不会无限循环。
 *
 * @param text 捕获到的 Error.message、校验错误或其他展示文本；非字符串由调用方先 String()。
 * @returns 当前语言下的已知模板；中文模式基本保持原句，英文模式返回英文，未知内容保持原文。
 * @throws 不主动抛异常；异常正则均为固定字面量，词典缺键时由 formatMessage 回退英文或返回键名。
 * @example
 * assistantErrorText('参数 vset 必须是有限数值。');
 * // English  locale: 'Parameter vset must be a finite number.'
 * // Chinese  locale: '参数 vset 必须是有限数值。'
 */
export function assistantErrorText(text: string): string {
  const direct = FIXED[text];
  if (direct) return formatMessage(locale.value, direct);
  const aggregate = /^AI 建议未通过参数校验：(?<reasons>[\s\S]+)$/.exec(text);
  if (aggregate?.groups) {
    const reasons = aggregate.groups.reasons.split(/(?=参数 \S+|AI )/).map(assistantErrorText).join(' ');
    return formatMessage(locale.value, 'assistant.errorValidationPrefix', { reasons });
  }
  for (const rule of PATTERNS) {
    const match = rule.pattern.exec(text);
    if (match?.groups) return formatMessage(locale.value, rule.key, match.groups);
  }
  return text;
}
