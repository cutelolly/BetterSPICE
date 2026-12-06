/**
 * 向导英文校验消息的只读显示层翻译。
 *
 * 背景/约束：build.ts、curves.ts 和 verify.ts 是可被 Node 测试直接加载的纯逻辑模块，
 * 其英文 text/err 还用于自动化断言、字段定位和步骤判断，不能在生成时改写。本模块只在
 * Preact 渲染前转换这些消息；无法可靠解析的模型/引擎异常、SPICE 原文和用户输入保持原样。
 */
import { locale } from '@/i18n/core';
import { tr, trf } from '@/i18n/tr';

/**
 * 将一条向导校验或曲线解析消息转换为当前界面语言。
 *
 * 用途：翻译固定校验句以及带行号、引脚名、数值、单位和字段名的稳定模板。
 * 背景：英文原句是内部契约，因此这里采用纯函数转换，不修改传入字符串或校验对象。
 * 参数：`text` 为 build/curves/verify 产生的英文消息，也允许直接传入引擎异常。
 * 返回：中文环境且命中已知句式时返回译文；English、空文本和未识别文本原样返回。
 * 异常：不抛异常；正则不匹配时安全回退原文。
 * 示例：`wizMsg('Pin row 2 has no pin number.')` 在中文环境返回中文提示。
 */
export function wizMsg(text: string): string {
  if (!text || locale.value !== 'zh') return text;
  const fixed = tr(text);
  if (fixed !== text) return fixed;

  let m = /^"([\s\S]*)" is not a number \(examples: ([\s\S]+)\)$/.exec(text);
  if (m) return trf('"{value}" is not a number (examples: {examples})', { value: m[1], examples: m[2] });
  m = /^"([\s\S]*)": this axis has no unit\. Type the number only$/.exec(text);
  if (m) return trf('"{value}": this axis has no unit. Type the number only', { value: m[1] });
  m = /^"([\s\S]*)" is not (.+)\. Type the value in (.+) \(prefixes like m, µ, k are fine\)$/.exec(text);
  if (m) return trf('"{value}" is not {unit}. Type the value in {unit} (prefixes like m, µ, k are fine)', { value: m[1], unit: m[2] });
  m = /^(\w+) ([\s\S]+) is outside ([\s\S]+) to ([\s\S]+) \(the sanity range of the part standard, check the sign and the prefix\)$/.exec(text);
  if (m) return trf('{column} {value} is outside {min} to {max} (the sanity range of the part standard, check the sign and the prefix)', { column: tr(m[1]), value: m[2], min: m[3], max: m[4] });
  m = /^condition ([A-Za-z0-9_]+): ([\s\S]+)$/.exec(text);
  if (m) return trf('condition {key}: {reason}', { key: m[1], reason: wizMsg(m[2]) });
  m = /^datasheet page "([^"]+)" must be a whole number from 1$/.exec(text);
  if (m) return trf('datasheet page "{page}" must be a whole number from 1', { page: m[1] });

  m = /^Row (\d+): ([xy]) is empty$/.exec(text);
  if (m) return trf('Row {row}: {axis} is empty', { row: m[1], axis: m[2] });
  m = /^Row (\d+), ([xy]): ([\s\S]+) is not above zero, and the ([xy]) axis is logarithmic$/.exec(text);
  if (m) return trf('Row {row}, {axis}: {value} is not above zero, and the {axis2} axis is logarithmic', { row: m[1], axis: m[2], value: m[3], axis2: m[4] });
  m = /^Row (\d+), ([xy]): ([\s\S]+)$/.exec(text);
  if (m) return trf('Row {row}, {axis}: {reason}', { row: m[1], axis: m[2], reason: wizMsg(m[3]) });
  m = /^Rows (\d+) and (\d+) have the same x \(([\s\S]+)\)\. The file needs strictly increasing x, so give each x one y$/.exec(text);
  if (m) return trf('Rows {a} and {b} have the same x ({x}). The file needs strictly increasing x, so give each x one y', { a: m[1], b: m[2], x: m[3] });

  m = /^Pin row (\d+) has no pin number\.$/.exec(text);
  if (m) return trf('Pin row {row} has no pin number.', { row: m[1] });
  m = /^Pin number "([^"]+)" is used twice\. Every package pin needs its own number\.$/.exec(text);
  if (m) return trf('Pin number "{pin}" is used twice. Every package pin needs its own number.', { pin: m[1] });
  m = /^Pin ([\s\S]+) has no function: pick its device pin, or "nc" when it is not connected\.$/.exec(text);
  if (m) return trf('Pin {pins} has no function: pick its device pin, or "nc" when it is not connected.', { pins: m[1] });
  m = /^No package pin is mapped to the device pin(s?) ([\s\S]+)( \(the custom symbol needs every one\))?\.$/.exec(text);
  if (m) return trf('No package pin is mapped to the device pins {pins}{custom}.', { pins: m[2], custom: m[3] ? tr(' (the custom symbol needs every one)') : '' });
  m = /^Every device pin \(([\s\S]+)\) has a package pin$/.exec(text);
  if (m) return trf('Every device pin ({pins}) has a package pin', { pins: m[1] });
  m = /^Several package pins share ([\s\S]+): they are tied together in the model \(fine for four source pins, but for a dual part map one unit and mark the other unit's pins nc\)\.$/.exec(text);
  if (m) return trf("Several package pins share {pins}: they are tied together in the model (fine for four source pins, but for a dual part map one unit and mark the other unit's pins nc).", { pins: m[1] });
  m = /^([\s\S]+) (are not pins|is not a pin) of the ([\s\S]+) model: kept in the file, left open in the simulation\.$/.exec(text);
  if (m) return trf('{pins} {verb} of the {type} model: kept in the file, left open in the simulation.', { pins: m[1], verb: m[2] === 'are not pins' ? tr('are not pins') : tr('is not a pin'), type: m[3] });
  m = /^([\s\S]+) has (\d+) pins( \(([\s\S]+)\))?, but the pin table lists (\d+)\.$/.exec(text);
  if (m) return trf('{pkg} has {expected} pins{note}, but the pin table lists {actual}.', { pkg: m[1], expected: m[2], note: m[3] ? ' (' + tr(m[4]) + ')' : '', actual: m[5] });
  m = /^([\s\S]+) is not a usual package for (an? )?([\s\S]+): check the datasheet\.$/.exec(text);
  if (m) return trf('{pkg} is not a usual package for {type}: check the datasheet.', { pkg: m[1], type: tr(m[3]) });
  m = /^Pin ([\s\S]+) is in the pin table but not on the symbol: press "Sync symbol"\.$/.exec(text);
  if (m) return trf('Pin {pins} is in the pin table but not on the symbol: press "Sync symbol".', { pins: m[1] });
  m = /^Symbol pin ([\s\S]+) has another name than the pin table: press "Sync symbol"\.$/.exec(text);
  if (m) return trf('Symbol pin {pins} has another name than the pin table: press "Sync symbol".', { pins: m[1] });

  m = /^Model parameter ([^:]+): ([\s\S]+)$/.exec(text);
  if (m) return trf('Model parameter {key}: {reason}', { key: m[1], reason: wizMsg(m[2]) });
  m = /^SPICE model: (\d+) of (\d+) subcircuit nodes have no package pin\.$/.exec(text);
  if (m) return trf('SPICE model: {missing} of {total} subcircuit nodes have no package pin.', { missing: m[1], total: m[2] });
  m = /^SPICE model: node mapped to package pin ([\s\S]+), which the pin table does not have\.$/.exec(text);
  if (m) return trf('SPICE model: node mapped to package pin {pins}, which the pin table does not have.', { pins: m[1] });
  m = /^SPICE model nodes mapped to package pins \(([\s\S]+)\)$/.exec(text);
  if (m) return trf('SPICE model nodes mapped to package pins ({pins})', { pins: m[1] });
  m = /^The saved file would not load: ([\s\S]+)$/.exec(text);
  if (m) return trf('The saved file would not load: {reason}', { reason: m[1] });
  m = /^(.+) (\S+) is (not below|above) (.+) (\S+): ([\s\S]+)\. Check the values and the columns\.$/.exec(text);
  if (m) return trf('{a} {av} is {op} {b} {bv}: {why}. Check the values and the columns.', { a: tr(m[1]), av: m[2], op: m[3] === 'not below' ? tr('not below') : tr('above'), b: tr(m[4]), bv: m[5], why: tr(m[6]) });
  m = /^A buck converter cannot make ([\s\S]+) from ([\s\S]+): its output stays below the input\.$/.exec(text);
  if (m) return trf('A buck converter cannot make {vout} from {vin}: its output stays below the input.', { vout: m[1], vin: m[2] });
  m = /^A boost converter makes ([\s\S]+) from up to ([\s\S]+): its output is above the input\.$/.exec(text);
  if (m) return trf('A boost converter makes {vout} from up to {vin}: its output is above the input.', { vout: m[1], vin: m[2] });

  // 字段名/曲线名: 原因。前缀来自模板数据，只翻译已有词条，不猜测型号或引脚名。
  m = /^([A-Za-z0-9_+\-./() ]{1,90}): ([\s\S]+)$/.exec(text);
  if (m && !/^(SPICE model|condition|Model parameter)/.test(m[1])) return `${tr(m[1])}：${wizMsg(m[2])}`;
  return text;
}
