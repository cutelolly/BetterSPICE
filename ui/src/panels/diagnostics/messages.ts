/**
 * 诊断消息的只读显示层本地化。
 *
 * 背景：诊断对象由引擎和编辑器生成，英文 message/fix 还用于搜索、命中测试和自动修复判断。
 * 因此不能改写原对象；本模块仅在 Diagnostics 渲染时识别稳定的预检句式并翻译。
 */
import { locale } from '@/i18n/core';
import { tr, trf } from '@/i18n/tr';

/**
 * 翻译常见电路预检消息，同时保留器件 ID、网络名、引脚编号和数值。
 *
 * 用途：处理无地、悬空引脚/网络、电压源回路和电流源开路等固定模板。
 * 参数：`code` 为诊断代码，`text` 为英文 message 或 fix。
 * 返回：命中已知模板时返回当前语言译文；英文环境、空文本或无法可靠解析的引擎原文原样返回。
 * 异常：不抛异常，所有正则均为线性匹配；解析失败走原文回退。
 * 示例：`diagMsg('E_NO_GROUND', 'The circuit has no ground part, ...')` 在中文界面返回中文说明。
 */
export function diagMsg(code: string, text: string): string {
  if (!text || locale.value !== 'zh') return text;
  const fixed = tr(text);
  if (fixed !== text) return fixed;
  let m: RegExpExecArray | null;

  if (code === 'E_UNCONNECTED_PIN') {
    m = /^(\S+) pins ([\d, ]+) touch nothing\.$/.exec(text);
    if (m) return trf('{id} pins {pins} touch nothing.', { id: m[1], pins: m[2] });
    m = /^(\S+) pin ([\d, ]+) touches nothing\.$/.exec(text);
    if (m) return trf('{id} pin {pins} touches nothing.', { id: m[1], pins: m[2] });
    m = /^Draw a wire from (\S+) pin (\d+) to the circuit, or delete \1\.$/.exec(text);
    if (m) return trf('Draw a wire from {id} pin {pin} to the circuit, or delete {id}.', { id: m[1], pin: m[2] });
  }
  if (code === 'E_FLOATING_NET' || code === 'W_FLOATING_NET') {
    m = /^([\s\S]+) has no DC path to ground\. It is held at 0 V by gmin \(1e-12 S\)\.$/.exec(text);
    if (m) return trf('{net} has no DC path to ground. It is held at 0 V by gmin (1e-12 S).', { net: m[1] });
    m = /^([\s\S]+) has no DC path to ground\.$/.exec(text);
    if (m) return trf('{net} has no DC path to ground.', { net: m[1] });
    m = /^Add a resistor from this net to ground or connect (\S+) to the circuit\.$/.exec(text);
    if (m) return trf('Connect {id} to the circuit, or add a resistor from this net to ground.', { id: m[1] });
  }
  if (code === 'E_VSRC_SHORT') {
    m = /^(\S+) has both pins on the same net \(([\s\S]+)\), so its voltage is shorted\.$/.exec(text);
    if (m) return trf('{id} has both pins on the same net ({net}), so its voltage is shorted.', { id: m[1], net: m[2] });
    m = /^Move one end of (\S+) or remove the wire that shorts it\.$/.exec(text);
    if (m) return trf('Move one end of {id} or remove the wire that shorts it.', { id: m[1] });
  }
  if (code === 'E_VSRC_LOOP') {
    m = /^(\S+) closes a loop made only of voltage sources and inductors \(with ([\s\S]+)\)\.$/.exec(text);
    if (m) return trf('{id} closes a loop made only of voltage sources and inductors (with {others}).', { id: m[1], others: m[2] });
    m = /^Add a small series resistance \(e\.g\. 10 mΩ\) in the loop, or remove (\S+)\.$/.exec(text);
    if (m) return trf('Add a small series resistance (e.g. 10 mΩ) in the loop, or remove {id}.', { id: m[1] });
  }
  if (code === 'E_ISRC_OPEN') {
    m = /^(\S+) has no path for its current: pin (\d+) connects to nothing\.$/.exec(text);
    if (m) return trf('{id} has no path for its current: pin {pin} connects to nothing.', { id: m[1], pin: m[2] });
    m = /^Connect both pins of (\S+) to the circuit\.$/.exec(text);
    if (m) return trf('Connect both pins of {id} to the circuit.', { id: m[1] });
  }
  return text;
}
