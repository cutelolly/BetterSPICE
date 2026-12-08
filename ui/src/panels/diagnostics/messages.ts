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
export function diagMsg(code: string, text: string, kind: 'message' | 'fix' = 'message'): string {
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
  // 梯形积分振荡：保留发生时间、首个器件和 Gear 步数，其余说明改为中文
  if (code === 'W_TRAP_GEAR') {
    if (kind === 'fix') return '无需处理。若想全程使用 Gear，请在「仿真 → 设置」（F6）中将积分方法改为 Gear。';
    m = /^Trapezoidal ringing detected at ([\d.]+ [A-Za-zµ]+)(?: \(first in (\S+)\))?: switched to Gear for (\d+) steps\./.exec(text);
    if (m) return `在 ${m[1]} 检测到梯形积分振荡${m[2] ? `（首次出现在 ${m[2]}）` : ''}：已切换到 Gear 运行 ${m[3]} 步。这是数值现象，不是电路问题；Gear 会抑制它，随后恢复梯形积分。`;
  }
  const zh = ZH[code];
  if (zh) return kind === 'fix' ? zh.fix : zh.say;
  return text;
}

/** 诊断说明与修复建议的中文文案；message 与 fix 分开，避免动态英文句式逐条解析。 */
const ZH: Record<string, { say: string; fix: string }> = {
  E_FLOATING_NET: { say: '该网络没有到地的直流路径，电压没有唯一解。', fix: '给该网络加一条到地的电阻，或把它连接到电路的其他部分。' },
  E_ISRC_OPEN: { say: '电流源没有电流通路，电压会无限升高。', fix: '将电流源的两个引脚都接入电路。' },
  E_MODEL: { say: '指定的模型无法按给定参数使用。', fix: '检查模型名称、参数和模型文件，必要时重新导入。' },
  E_NEWTON: { say: '牛顿迭代没有收敛，找不到稳态工作点。', fix: '给非线性器件加串联电阻、检查其参数，或减小时间步长。' },
  E_NO_GROUND: { say: '电路中没有地，电压缺少参考零点。', fix: '在主电源的负端放置接地符号。' },
  E_NUMERIC: { say: '数值计算失败，结果出现溢出或无效值。', fix: '检查极端参数、理想源和接近零的电阻。' },
  E_PARAM: { say: '参数超出了器件允许的范围。', fix: '按数据手册修正参数值。' },
  E_PARSE: { say: '网表或文件无法解析。', fix: '检查语法、编码和文件内容是否完整。' },
  E_SCRIPT: { say: '脚本执行出错。', fix: '查看脚本报错位置并修正。' },
  E_SINGULAR: { say: '矩阵奇异，某个网络的电压无法定义。', fix: '给该网络一条直流到地路径，或移除理想源构成的回路。' },
  E_TIMESTEP: { say: '时间步长缩小到求解器无法继续。', fix: '去除近乎瞬变的边沿，或在栅极串联小电阻。' },
  E_UNCONNECTED_PIN: { say: '有引脚没有连接。', fix: '补画导线，或删除该器件。' },
  E_VSRC_LOOP: { say: '电压源和电感构成回路，导致电压冲突。', fix: '在回路中串入一个小电阻，或移除其中一个器件。' },
  E_VSRC_SHORT: { say: '电压源两端接在同一网络，形成短路。', fix: '移开其中一端，或删除造成短路的导线。' },
  W_BYPASSED: { say: '该器件在当前分析中被旁路，没有参与计算。', fix: '确认是否需要启用它，或换用当前分析支持的模型。' },
  W_CONVERGENCE_AIDS: { say: '首次运行没有收敛，启用辅助设置后重新运行成功，结果来自第二次运行。', fix: '若希望始终采用这些设置，可在仿真设置中写入。' },
  W_DC_CYCLE: { say: '电路在直流工作点持续翻转，没有稳定的直流状态（例如振荡器）。', fix: '振荡器可忽略；其他电路请检查正反馈和初始状态。' },
  W_DIODE_ACROSS_SOURCE: { say: '二极管直接跨接在电源两端，电流没有限流。', fix: '串联限流电阻，或调整二极管连接。' },
  W_FLOATING_NET: { say: '该网络没有到地的直流路径，电压由微小电导维持在 0 V 附近。', fix: '为它增加一条真实的直流路径。' },
  W_FUSE_BLOWN: { say: '保险丝已经熔断。', fix: '排查过流原因后更换或复位保险丝。' },
  W_GMIN_SHUNT: { say: '某个网络没有直流路径，引擎用微小电导把它钳在 0 V 附近。', fix: '给该网络提供真实的直流通路。' },
  W_ISO_TIED: { say: '本应隔离的地被同一个网络连接在一起。', fix: '检查隔离地与主地之间的连接。' },
  W_NETS_JOINED: { say: '你画的导线把两个有名字的网络连成了一个。', fix: '检查命名网络之间的连接，删除多余的导线。' },
  W_LATCH_BOTH: { say: '锁存器的两个输出同时有效，状态不确定。', fix: '检查输入激励的时序和电平。' },
  W_LATCH_MARGIN: { say: '锁存器的建立或保持余量不足。', fix: '调整时钟或数据时序，留出足够余量。' },
  W_LEAKAGE_NODE: { say: '该节点的电压只由漏电决定，数值不可靠。', fix: '若该节点重要，请增加真实的漏电或负载路径。' },
  W_LIVE_GENERIC: { say: '厂商模型在实时视图中以近似方式运行。', fix: '需要精确结果时请运行完整仿真。' },
  W_LIVE_SETUP: { say: '实时视图使用梯形积分和微小电导，波形可能与完整仿真不同。', fix: '需要一致结果时，以完整仿真的结果为准。' },
  W_LOOP: { say: '环路增益结果需要谨慎解读，例如存在多个交越点或扫描范围内没有交越。', fix: '检查扫描范围和电路稳定性。' },
  W_MCU_BUS: { say: 'MCU 总线出现冲突或电平异常。', fix: '检查总线方向、上拉电阻和从机地址。' },
  W_MCU_PIN: { say: 'MCU 引脚的配置或电平异常。', fix: '检查引脚模式、外部驱动和电压。' },
  W_NO_MODEL: { say: '该器件没有可用模型，正在使用通用等效模型。', fix: '为该器件指定模型，或导入厂商模型。' },
  W_NOISE_MODEL: { say: '该器件缺少噪声模型，噪声结果不完整。', fix: '补充噪声参数，或换用带噪声模型的器件。' },
  W_OVER_CURRENT: { say: '器件电流超过其额定值。', fix: '降低电流，或选用额定值更高的器件。' },
  W_OVER_POWER: { say: '器件功率超过其额定值。', fix: '降低功耗，或加强散热。' },
  W_OVER_VOLTAGE: { say: '器件电压超过其额定值。', fix: '降低电压，或选用耐压更高的器件。' },
  W_PARAM: { say: '器件参数存在问题，或与器件规格不一致。', fix: '检查参数取值并对照器件规格。' },
  W_PARAM_KEY: { say: '器件带有它不认识的参数名，该设置被忽略。', fix: '改用器件支持的参数名。' },
  W_PART_SHORTED: { say: '器件两端接在同一个网络上，被导线短接。', fix: '检查连接，移除造成短路的导线。' },
  W_PREDICTOR: { say: '牛顿预测步没有收敛，已从精确起点重新计算，结果不受影响。', fix: '无需处理。' },
  W_PZ: { say: '零极点分析结果与交流响应不一致，或存在不受支持的器件。', fix: '检查结果是否可信，或改用其他分析方法。' },
  W_RATING: { say: '器件运行超出其额定值。', fix: '核对并降低工作条件。' },
  W_SUPPLY: { say: '电源电压超出芯片允许的范围。', fix: '调整电源电压，或选用合适的器件。' },
  W_TEMP: { say: '电路温度设置无效，器件使用各自的默认温度。', fix: '设置范围内的温度。' },
  W_TIMING: { say: '时序检查没有通过。', fix: '调整时钟、延迟或负载。' },
  W_TRAP_GEAR: { say: '梯形积分在刚性节点产生振荡，引擎已在该处执行若干 Gear 步。', fix: '无需处理。若想全程使用 Gear，请在「仿真 → 设置」（F6）中将积分方法改为 Gear。' },
  W_TRAP_RINGING: { say: '梯形积分在刚性节点产生数值振荡，结果已改用 Gear 重新运行。', fix: '检查波形；需要时把积分方法改为 Gear。' },
  W_UART: { say: 'UART 发送或接收出现丢弃或错误。', fix: '检查波特率、缓冲区和连线。' },
  W_UNPHYSICAL: { say: '结果远超真实电路可能达到的范围。', fix: '检查回路是否缺少限流电阻，或存在理想源直接跨接。' },
  W_EVENT: { say: '事件器件的电流或电压异常。', fix: '更换器件，或降低电流。' },
  W_OP: { say: 'JS 实时引擎没有找到工作点，所有节点从 0 V 开始。', fix: '使用 WASM 引擎或运行完整仿真来获得起始值。' },
  W_CONVERT: { say: '模型已为 ngspice 做了转换。', fix: '无需处理；需要原始模型时可运行桌面版。' },
  W_SAVE_PROBES: { say: '只保留了被探测的信号。', fix: '需要全部数据时，在仿真设置中关闭该选项。' },
};

/** 中文界面下该诊断是否已有整段中文文案（此时不再重复显示同义的英文解释）。 */
export function hasZhDiag(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(ZH, code);
}
