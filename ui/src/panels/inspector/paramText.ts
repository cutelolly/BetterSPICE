// 参数定义中少量由器件名拼接的标签/说明，在显示边界按固定句式本地化。
// 普通定义仍以英文原句作为短语键；这里不修改 params/devparams 的模型键、默认值或测试数据。
import { tr, trf } from '@/i18n/tr';

/**
 * 翻译参数及实时读数标签，包括器件名、寄存器地址和引脚名拼接出的程序生成文本。
 *
 * 背景/约束：tempco() 的 what 来自 Resistance / Capacitance / Inductance 等固定器件名；
 * ext-readouts.ts 还会生成 Register 0x1F、Duty cycle PB1、Period OUT 等动态标签。
 * 不能把每个地址、引脚名和组合逐条写入词典，因此只匹配这些已知固定句式。引脚名与
 * 十六进制地址作为占位符原样保留，其余文本仍走 tr()。
 *
 * @param label 参数定义或实时读数中的英文标签，也可能是器件/引脚等数据。
 * @returns 当前语言标签；未知字符串保持 tr() 的原文回退。
 * @throws 不主动抛出异常；正则不匹配时安全回退。
 * @example
 * localizeParamLabel('Resistance temperature coefficient 1'); // 中文：电阻温度系数 1
 * localizeParamLabel('Register 0x1F'); // 中文：寄存器 0x1F
 */
export function localizeParamLabel(label: string): string {
  let m: RegExpExecArray | null;
  if ((m = /^(.*) temperature coefficient ([12])$/.exec(label))) {
    return trf('{what} temperature coefficient {number}', { what: tr(m[1]), number: m[2] });
  }
  if ((m = /^Register 0x([0-9A-F]{2})$/.exec(label))) {
    return trf('Register 0x{register}', { register: m[1] });
  }
  if ((m = /^Duty cycle (.+)$/.exec(label))) return trf('Duty cycle {pin}', { pin: m[1] });
  if ((m = /^Period (.+)$/.exec(label))) return trf('Period {pin}', { pin: m[1] });
  return tr(label);
}

/**
 * 翻译参数说明中的动态器件名与容差分析后缀。
 *
 * 背景/约束：pct()/abs() 会把调用方的固定说明与 “Used by the Tolerance analysis…” 拼接，
 * kfaf()/tempco() 也会插入器件类型。这里仅拆分并翻译这些已知模板，保留 SPICE 参数名、
 * 公式、数值和用户文本；未识别的整句交给 tr()，不会按片段盲目替换。
 *
 * @param note 参数定义中的英文说明。
 * @returns 当前语言说明；空字符串原样返回，未知模板回退 tr(note)。
 * @throws 不主动抛出异常；正则不匹配时安全回退。
 * @example
 * localizeParamNote('The spread of the tolerance. Used by the Tolerance analysis. 0 or empty: exact.');
 */
export function localizeParamNote(note: string): string {
  let m: RegExpExecArray | null;
  if ((m = /^Flicker \(1\/f\) noise of (.*) in the Noise analysis: KF · I\^AF \/ f\. 0 means none\.$/.exec(note))) {
    return trf('Flicker (1/f) noise of {what} in the Noise analysis: KF · I^AF / f. 0 means none.', { what: tr(m[1]) });
  }
  if ((m = /^Linear term: (.*) × \(1 \+ TC1 ΔT \+ TC2 ΔT²\), ΔT = Temperature − Model temperature \(the SPICE TC1\)\. 0 means none\.$/.exec(note))) {
    return trf('Linear term: {what} × (1 + TC1 ΔT + TC2 ΔT²), ΔT = Temperature − Model temperature (the SPICE TC1). 0 means none.', { what: tr(m[1]) });
  }
  if ((m = /^Used by the Tolerance analysis\. Left empty it counts as (.+) %\. 0 means exact\.$/.exec(note))) {
    return trf('Used by the Tolerance analysis. Left empty it counts as {pct} %. 0 means exact.', { pct: m[1] });
  }
  if ((m = /^(.*) Used by the Tolerance analysis\. 0 or empty: exact\.$/.exec(note))) {
    return trf('{note} Used by the Tolerance analysis. 0 or empty: exact.', { note: tr(m[1]) });
  }
  if ((m = /^(.*) Used by the Tolerance analysis as the limit \(3 sigma\) the part is spread across\. 0 or empty: exact\.$/.exec(note))) {
    return trf('{note} Used by the Tolerance analysis as the limit (3 sigma) the part is spread across. 0 or empty: exact.', { note: tr(m[1]) });
  }
  return tr(note);
}
