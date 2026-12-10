/**
 * 本地 AI 转接使用的电路场景与 BetterSPICE 控制 API 客户端。
 * 这里不生成任何虚构测量值：所有统计都来自 get_waveform 返回的真实采样点。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** 三种波形发生电路；路径相对内置 examples 目录。 */
export const SCENARIOS = {
  555: {
    id: '555',
    title: '555 无稳态方波发生器',
    example: 'oscillators/555-astable.bsc',
    stop: '4m',
    maxStep: '200n',
    waveforms: [{ name: 'V(OUT)', label: '输出方波' }],
  },
  wien: {
    id: 'wien',
    title: '文氏桥正弦振荡器',
    example: 'oscillators/wien-bridge.bsc',
    // 保留足够长的起振过程；统计只取后段稳定波形。
    stop: '50m',
    maxStep: '1u',
    waveforms: [{ name: 'V(VOUT)', label: '正弦输出', from: 0.03 }],
  },
  triangle: {
    id: 'triangle',
    title: '运放三角波/方波函数发生器',
    example: 'oscillators/triangle-square-function-generator.bsc',
    stop: '4m',
    maxStep: '2u',
    waveforms: [
      { name: 'V(SQUARE)', label: '方波输出' },
      { name: 'V(TRIANGLE)', label: '三角波输出' },
    ],
  },
};

/** 定位 PSpice for TI 的加密测试模型库；路径属于本机环境，不写进可移植场景。 */
export function resolvePspiceLibrary() {
  const configured = process.env.BSPICE_PSPICE_LIB;
  if (configured && fs.existsSync(configured)) return path.resolve(configured);
  const executable = process.env.BSPICE_PSPICE;
  if (executable) {
    // BSPICE_PSPICE 指向 <安装根>/tools/bin/pspice.exe，模型库位于 <安装根>/tools/pspice/Library。
    const candidate = path.resolve(path.dirname(executable), '../pspice/Library/cdn_psp_tipspice.lib');
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('PSpice 场景需要设置 BSPICE_PSPICE_LIB 指向 cdn_psp_tipspice.lib，或设置 BSPICE_PSPICE 指向 pspice.exe。');
}

/**
 * 从零绘制场景：每个步骤对应一次工具调用。
 *
 * 坐标按 BetterSPICE 的 20 格网格推算：两脚器件引脚位于放置中心水平或垂直 ±2 格，
 * 接地符号的引脚就在放置点。这里的坐标是显式设计好的，不依赖界面点击。
 */
export const DRAW_SCENARIOS = {
  rc: {
    id: 'rc',
    title: 'RC 低通滤波器',
    summary: 'V1（5 V、1 kHz 正弦）→ R1 1 kΩ → VOUT → C1 100 nF → 地',
    analysisLabel: '瞬态仿真 5 ms（最大步长 1 µs）',
    probeSignal: 'V(VOUT)',
    steps: [
      ['open_circuit', () => ({ json: { bsc: 1, name: 'AI 绘制：RC 低通滤波器', parts: [], wires: [] } })],
      ['add_part', () => ({ type: 'vsin', id: 'V1', at: [10, 10], p: { amp: 5, freq: 1000 } })],
      ['add_part', () => ({ type: 'res', id: 'R1', at: [20, 8], p: { r: 1000 } })],
      ['add_part', () => ({ type: 'cap', id: 'C1', at: [30, 10], rot: 90, p: { c: 100e-9 } })],
      ['add_part', () => ({ type: 'gnd', id: 'GND1', at: [30, 14] })],
      // V1 正端（10,8）到 R1 左端（18,8）
      ['add_wire', () => ({ a: [10, 8], b: [18, 8] })],
      // R1 右端（22,8）到 C1 上端（30,8），中间是输出节点 VOUT
      ['add_wire', () => ({ a: [22, 8], b: [30, 8] })],
      // 公共地母线：V1 负端（10,12）到 C1 下端（30,12）
      ['add_wire', () => ({ a: [10, 12], b: [30, 12] })],
      // C1 下端（30,12）接到接地符号（30,14）
      ['add_wire', () => ({ a: [30, 12], b: [30, 14] })],
      // 给输出节点命名并加电压探针，使结果视图直接显示 V(VOUT) 曲线
      ['apply', () => ({ ops: [
        { op: 'label', name: 'VOUT', at: [26, 8] },
        { op: 'probe', probe: { label: 'VOUT', kind: 'v', at: [26, 8] } },
      ] })],
      ['run_analysis', () => ({ analysis: 'tran', stop: '5m', maxStep: '1u' })],
      // 用引擎信号名读取探针波形：验证 run_analysis 之后的探针别名解析（修复前会报 No signal）
      ['get_waveform', () => ({ name: 'V(VOUT)', maxPoints: 500 })],
      // 再读取本轮分析的全部测量值，形成交叉核对
      ['get_measurements', () => ({})],
    ],
  },
  divider: {
    id: 'divider',
    title: '电阻分压器',
    summary: 'V1 10 V 直流 → R1 1 kΩ → VOUT → R2 3 kΩ → 地',
    analysisLabel: '直流工作点分析',
    probeSignal: 'V(VOUT)',
    steps: [
      ['open_circuit', () => ({ json: { bsc: 1, name: 'AI 绘制：电阻分压器', parts: [], wires: [] } })],
      ['add_part', () => ({ type: 'vdc', id: 'V1', at: [10, 10], p: { v: 10 } })],
      ['add_part', () => ({ type: 'res', id: 'R1', at: [20, 8], p: { r: 1000 } })],
      ['add_part', () => ({ type: 'res', id: 'R2', at: [32, 8], p: { r: 3000 } })],
      ['add_part', () => ({ type: 'gnd', id: 'GND1', at: [38, 8] })],
      ['add_wire', () => ({ a: [10, 8], b: [18, 8] })],
      ['add_wire', () => ({ a: [22, 8], b: [30, 8] })],
      ['add_wire', () => ({ a: [34, 8], b: [38, 8] })],
      ['add_wire', () => ({ a: [10, 12], b: [38, 12] })],
      ['add_wire', () => ({ a: [38, 8], b: [38, 12] })],
      ['apply', () => ({ ops: [
        { op: 'label', name: 'VOUT', at: [26, 8] },
        { op: 'probe', probe: { label: 'VOUT', kind: 'v', at: [26, 8] } },
      ] })],
      ['run_analysis', () => ({ analysis: 'op' })],
      ['get_measurements', () => ({})],
    ],
  },
  rectifier: {
    id: 'rectifier',
    title: '二极管半波整流 + 两级 RC 滤波',
    summary: 'V1（5 V、1 kHz 正弦）→ D1 半波整流 → R1 1 kΩ / C1 100 nF → R2 1 kΩ / C2 100 nF → VOUT',
    analysisLabel: '瞬态仿真 5 ms（最大步长 1 µs）',
    probeSignal: 'V(VOUT)',
    steps: [
      ['open_circuit', () => ({ json: { bsc: 1, name: 'AI 绘制：整流滤波电路', parts: [], wires: [] } })],
      ['add_part', () => ({ type: 'vsin', id: 'V1', at: [10, 10], p: { amp: 5, freq: 1000 } })],
      ['add_part', () => ({ type: 'diode', id: 'D1', at: [16, 8] })],
      ['add_part', () => ({ type: 'res', id: 'R1', at: [26, 8], p: { r: 1000 } })],
      ['add_part', () => ({ type: 'cap', id: 'C1', at: [30, 10], rot: 90, p: { c: 100e-9 } })],
      ['add_part', () => ({ type: 'res', id: 'R2', at: [40, 8], p: { r: 1000 } })],
      ['add_part', () => ({ type: 'cap', id: 'C2', at: [46, 10], rot: 90, p: { c: 100e-9 } })],
      ['add_part', () => ({ type: 'gnd', id: 'GND1', at: [46, 14] })],
      // V1 正端（10,8）→ D1 阳极（14,8）；阴极（18,8）→ R1 左端（24,8）
      ['add_wire', () => ({ a: [10, 8], b: [14, 8] })],
      ['add_wire', () => ({ a: [18, 8], b: [24, 8] })],
      // R1 右端（28,8）→ C1 上端（30,8）→ R2 左端（38,8）
      ['add_wire', () => ({ a: [28, 8], b: [30, 8] })],
      ['add_wire', () => ({ a: [30, 8], b: [38, 8] })],
      // R2 右端（42,8）→ C2 上端（46,8），中间是输出节点 VOUT
      ['add_wire', () => ({ a: [42, 8], b: [46, 8] })],
      // 公共地母线，接两个滤波电容下端与接地符号
      ['add_wire', () => ({ a: [10, 12], b: [46, 12] })],
      ['add_wire', () => ({ a: [46, 12], b: [46, 14] })],
      ['apply', () => ({ ops: [
        { op: 'label', name: 'VOUT', at: [44, 8] },
        { op: 'probe', probe: { label: 'VOUT', kind: 'v', at: [44, 8] } },
      ] })],
      ['run_analysis', () => ({ analysis: 'tran', stop: '5m', maxStep: '1u' })],
      ['get_waveform', () => ({ name: 'V(VOUT)', maxPoints: 500 })],
      ['get_measurements', () => ({})],
    ],
  },
  pspice: {
    id: 'pspice',
    title: 'TI 加密模型二极管 + PSpice for TI 联合仿真',
    summary: 'VIN 5 V/1 kHz → D1（TI 加密模型 BYV28-150，PSpice for TI 解密）→ RL 1 kΩ → VOUT',
    analysisLabel: '瞬态仿真 5 ms（PSpice for TI 运行）',
    probeSignal: 'V(OUT)',
    steps: [
      // 加密厂商模型无法由内置引擎求解：整条电路交给本机 PSpice for TI 运行。
      ['open_circuit', () => ({ json: {
        bsc: 1, name: 'AI 绘制：TI 加密模型整流（PSpice for TI）',
        parts: [
          { id: 'VIN', type: 'vsin', pins: [[0, 0], [0, 4]], p: { amp: 5, freq: 1000 } },
          { id: 'D1', type: 'subckt', pins: [[0, 0], [8, 0]], p: {
            model: 'BYV28-150',
            lib: resolvePspiceLibrary(),
          } },
          { id: 'RL', type: 'res', pins: [[8, 0], [0, 4]], p: { r: 1000 } },
          { id: 'G', type: 'gnd', pins: [[0, 4]] },
        ],
        wires: [],
        labels: [{ name: 'IN', at: [0, 0] }, { name: 'OUT', at: [8, 0] }],
        probes: [{ label: 'VOUT', kind: 'v', at: [8, 0] }],
      } })],
      ['run_analysis', () => ({ analysis: 'tran', stop: '5m', maxStep: '1u' })],
      ['get_waveform', () => ({ name: 'V(OUT)', maxPoints: 500 })],
      ['get_measurements', () => ({})],
    ],
  },
};

/** 返回场景摘要，供 /health 使用。 */
export function listScenarios() {
  return [
    ...Object.values(SCENARIOS).map(scenario => ({ id: scenario.id, title: scenario.title, example: scenario.example })),
    ...Object.values(DRAW_SCENARIOS).map(scenario => ({ id: scenario.id, title: scenario.title, draw: true })),
  ];
}

/** 从常见位置读取控制 API 令牌。 */
export function readAgentToken(explicit = '') {
  if (process.env.BSPICE_AGENT_TOKEN) return process.env.BSPICE_AGENT_TOKEN.trim();
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const candidates = [
    explicit,
    path.join(os.homedir(), '.bspice', 'agent-token'),
    path.join(appData, 'BetterSPICE', 'agent-token'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8').trim();
      if (text) return text;
    } catch { /* 尝试下一个位置。 */ }
  }
  return '';
}

/** 计算最小值、最大值、峰峰值、平均值与上升过零频率。 */
export function analyzeWaveform(timeValues, voltageValues, label = '') {
  if (!Array.isArray(timeValues) || !Array.isArray(voltageValues) || timeValues.length < 2 || timeValues.length !== voltageValues.length) {
    throw new Error(`${label} 波形数据为空或采样点不完整`);
  }
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const voltage of voltageValues) {
    if (typeof voltage !== 'number' || !Number.isFinite(voltage)) continue;
    if (voltage < min) min = voltage;
    if (voltage > max) max = voltage;
    sum += voltage;
  }
  const midpoint = (min + max) / 2;
  const crossings = [];
  for (let sampleIndex = 1; sampleIndex < voltageValues.length; sampleIndex++) {
    const previousVoltage = voltageValues[sampleIndex - 1];
    const currentVoltage = voltageValues[sampleIndex];
    if (previousVoltage < midpoint && currentVoltage >= midpoint && currentVoltage !== previousVoltage) {
      const interpolationRatio = (midpoint - previousVoltage) / (currentVoltage - previousVoltage);
      const previousTime = timeValues[sampleIndex - 1];
      const currentTime = timeValues[sampleIndex];
      crossings.push(previousTime + interpolationRatio * (currentTime - previousTime));
    }
  }
  let freqHz = null;
  if (crossings.length >= 2) {
    const timeSpan = crossings[crossings.length - 1] - crossings[0];
    if (timeSpan > 0) freqHz = (crossings.length - 1) / timeSpan;
  }
  return {
    label,
    points: voltageValues.length,
    min,
    max,
    pp: max - min,
    mean: sum / voltageValues.length,
    freqHz,
    t0: timeValues[0],
    t1: timeValues[timeValues.length - 1],
  };
}

/** 将统计结果格式化为中文一行。 */
export function formatMetric(analysis) {
  const frequencyText = analysis.freqHz === null ? '频率无法由过零点确定' : `频率 ${analysis.freqHz.toFixed(2)} Hz`;
  return `${analysis.label}：${frequencyText}，最小值 ${analysis.min.toFixed(3)} V，最大值 ${analysis.max.toFixed(3)} V，峰峰值 ${analysis.pp.toFixed(3)} V，平均值 ${analysis.mean.toFixed(3)} V（${analysis.points} 个显示采样点）`;
}

/** 保存波形 CSV，便于用户在表格软件中复核。 */
export function saveWaveformCsv(outputDir, scenarioId, label, waveform) {
  fs.mkdirSync(outputDir, { recursive: true });
  const safeLabel = label.replace(/[\\/:*?"<>|\s]+/g, '-');
  const filePath = path.join(outputDir, `${scenarioId}-${safeLabel}.csv`);
  const lines = ['t_s,v'];
  for (let sampleIndex = 0; sampleIndex < waveform.x.length; sampleIndex++) {
    lines.push(`${waveform.x[sampleIndex]},${waveform.y[sampleIndex]}`);
  }
  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
  return filePath;
}

/** BetterSPICE 控制 API 的最小 JSON-RPC 客户端。 */
export class AppClient {
  constructor({ host = '127.0.0.1', port = 47801, token = '', timeoutMs = 180000 } = {}) {
    this.url = `ws://${host}:${port}/?token=${encodeURIComponent(token)}&agent=Local%20AI%20Relay`;
    this.timeoutMs = timeoutMs;
    this.nextRequestId = 1;
    this.pendingRequests = new Map();
    this.webSocket = null;
  }

  /** 建立连接；失败时给出可操作的中文错误。 */
  async connect() {
    if (this.webSocket) return;
    const webSocket = new WebSocket(this.url);
    this.webSocket = webSocket;
    webSocket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      const pendingRequest = this.pendingRequests.get(message.id);
      if (!pendingRequest) return;
      this.pendingRequests.delete(message.id);
      clearTimeout(pendingRequest.timer);
      if (message.error) pendingRequest.reject(new Error(`${message.error.code ?? ''} ${message.error.message || '控制 API 返回错误'}`.trim()));
      else pendingRequest.resolve(message.result);
    });
    webSocket.addEventListener('close', () => {
      for (const pendingRequest of this.pendingRequests.values()) {
        clearTimeout(pendingRequest.timer);
        pendingRequest.reject(new Error('控制 API 连接已关闭'));
      }
      this.pendingRequests.clear();
      this.webSocket = null;
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 BetterSPICE 控制 API 超时')), 8000);
      webSocket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      webSocket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('无法连接 BetterSPICE 控制 API，请确认应用已启动并开启 MCP/控制 API')); }, { once: true });
    });
  }

  /** 调用一个控制 API 方法。 */
  async rpc(method, params = {}) {
    await this.connect();
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`${method} 执行超时（${Math.round(this.timeoutMs / 1000)} 秒）`));
      }, this.timeoutMs);
      this.pendingRequests.set(requestId, { resolve, reject, timer });
      this.webSocket.send(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }));
    });
  }

  close() { try { this.webSocket?.close(); } catch { /* 忽略关闭异常。 */ } this.webSocket = null; }
}

/** 从对话历史中取最后一条用户文本。 */
function lastUserText(messages) {
  for (let messageIndex = (messages?.length || 0) - 1; messageIndex >= 0; messageIndex--) {
    const message = messages[messageIndex];
    if (message?.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content;
    if (Array.isArray(message.content)) return message.content.map(contentPart => contentPart?.text || '').join('\n');
  }
  return '';
}

/** 根据用户选择识别场景；无法识别时返回空字符串。 */
export function detectScenario(text) {
  if (/文氏|正弦|wien/i.test(text)) return 'wien';
  if (/三角|square|triangle/i.test(text)) return 'triangle';
  if (/555|方波|astable/i.test(text)) return '555';
  return '';
}

/** 识别“从零绘制”类请求；返回 DRAW_SCENARIOS 的键，无法识别时返回空字符串。 */
export function detectDrawScenario(text) {
  if (/pspice|联合仿真|厂商模型|加密/i.test(text)) return 'pspice';
  if (/分压|voltage\s*divider/i.test(text)) return 'divider';
  if (/整流|检波|rectif/i.test(text)) return 'rectifier';
  if (/低通|rc\s*滤波|滤波|low-?pass|filter/i.test(text)) return 'rc';
  return '';
}

/** 从工具回填文本中宽松解析 JSON；不是 JSON 或已被截断时返回 null。 */
function parseToolJson(content) {
  if (content && typeof content === 'object') return content;
  if (typeof content !== 'string') return null;
  try { return JSON.parse(content); } catch { return null; }
}

function formatVoltage(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.abs(value) >= 100 ? value.toFixed(1) : value.toFixed(4);
}

/**
 * 从零绘制场景的最终答复：只引用当前轮次工具返回的真实数据，解析失败时明确说明，不编造数值。
 */
function buildDrawFinal(scenario, turn) {
  const toolPayloads = [];
  for (const message of turn) {
    if (message?.role !== 'tool') continue;
    const payload = parseToolJson(message.content);
    if (payload && typeof payload === 'object') toolPayloads.push(payload);
  }
  const lines = [`已从零绘制${scenario.title}（${scenario.summary}），并执行${scenario.analysisLabel}。`];
  const analysisResult = toolPayloads.find(payload => typeof payload.points === 'number' && (Array.isArray(payload.signals) || payload.measurements));
  if (analysisResult) {
    const elapsedText = typeof analysisResult.elapsedMs === 'number' ? `，耗时约 ${Math.round(analysisResult.elapsedMs)} ms` : '';
    lines.push(`- 分析结果：${analysisResult.points} 个计算点${elapsedText}，结果已显示在分析视图。`);
  }
  const measurements = toolPayloads.find(payload => payload?.last?.measurements)?.last?.measurements || analysisResult?.measurements || {};
  const measurementKey = Object.prototype.hasOwnProperty.call(measurements, scenario.probeSignal) ? scenario.probeSignal : Object.keys(measurements)[0];
  const measurement = measurementKey ? measurements[measurementKey] : null;
  if (measurement) {
    lines.push(`- ${measurementKey}：最小值 ${formatVoltage(measurement.min)} V，最大值 ${formatVoltage(measurement.max)} V，峰峰值 ${formatVoltage(measurement.pp)} V，平均值 ${formatVoltage(measurement.mean)} V${measurement.rms !== undefined ? `，RMS ${formatVoltage(measurement.rms)} V` : ''}。`);
  }
  const waveform = toolPayloads.map(tryParseWaveform).find(Boolean);
  if (waveform) {
    const waveformStats = analyzeWaveform(waveform.x, waveform.y, scenario.probeSignal);
    lines.push(`- 波形：${waveformStats.points} 个采样点，${waveformStats.freqHz === null ? '无法由过零点确定频率' : `上升过零频率约 ${waveformStats.freqHz.toFixed(2)} Hz`}。`);
  }
  if (!analysisResult && !measurement) lines.push('- 未能从工具结果中解析到仿真数值，请在分析视图与波形面板查看实际结果。');
  lines.push('以上数值全部来自工具返回的真实仿真数据。');
  return { content: lines.join('\n') };
}

/**
 * 从零绘制场景的状态机：按步骤顺序逐个发出工具调用。
 * 已完成调用数取自本轮 role=tool 的记录数，与 UI 的工具循环一一对应。
 */
function buildDrawReply(scenario, turn, callTool) {
  const completedToolCalls = turn.filter(message => message?.role === 'tool').length;
  if (completedToolCalls < scenario.steps.length) {
    const [toolName, createArguments] = scenario.steps[completedToolCalls];
    return { content: '', tool_calls: [callTool(toolName, createArguments(), 0)] };
  }
  return buildDrawFinal(scenario, turn);
}

/**
 * 本地模型的工具调用状态机。
 * UI 每轮会把 assistant(tool_calls) 与 tool 结果一起带回，因此只需根据已完成的工具决定下一步。
 * 返回 { content } 或 { tool_calls }，结构与 OpenAI chat.completion.message 一致。
 */
export function buildLocalModelReply(messages) {
  const allMessages = messages || [];
  const userText = lastUserText(allMessages);
  // 只处理最后一条用户消息之后的本轮工具记录，避免上一轮的同名工具让新任务被误判为已完成。
  let turnStart = 0;
  for (let messageIndex = allMessages.length - 1; messageIndex >= 0; messageIndex--) {
    if (allMessages[messageIndex]?.role === 'user') { turnStart = messageIndex; break; }
  }
  const turnMessages = allMessages.slice(turnStart);
  const assistantToolCalls = [];
  const toolNameByCallId = new Map();
  for (const message of turnMessages) {
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (const toolCall of message.tool_calls) {
      assistantToolCalls.push(toolCall);
      toolNameByCallId.set(toolCall.id, toolCall.function?.name || '');
    }
  }
  const completedTools = new Set();
  const failedTools = new Map();
  const resultsByToolName = new Map();
  for (const message of turnMessages) {
    if (message?.role !== 'tool') continue;
    const toolName = toolNameByCallId.get(message.tool_call_id) || message.name || '';
    completedTools.add(toolName);
    const rawResult = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');
    if (!resultsByToolName.has(toolName)) resultsByToolName.set(toolName, []);
    resultsByToolName.get(toolName).push(rawResult);
    // 工具失败时立即结束，避免本地规则模型反复重试同一个失败调用。
    if (/tool .* failed|^\s*Error\b|"error"\s*:\s*"/i.test(rawResult)) failedTools.set(toolName, rawResult.slice(0, 500));
  }
  const callTool = (toolName, toolArguments, callIndex = 0) => ({
    id: `call_local_${assistantToolCalls.length + 1}_${callIndex}`,
    type: 'function',
    function: { name: toolName, arguments: JSON.stringify(toolArguments) },
  });

  if (failedTools.size) {
    const [toolName, detail] = [...failedTools.entries()][0];
    return { content: `执行中止：工具 ${toolName} 返回错误。\n${detail}\n请确认 BetterSPICE 已打开、控制 API 已启用后重试。` };
  }

  // 从零绘制场景优先：本地模型按固定步骤真正调用 add_part / add_wire / run_analysis 等工具。
  const drawingScenario = DRAW_SCENARIOS[detectDrawScenario(userText)];
  if (drawingScenario) return buildDrawReply(drawingScenario, turnMessages, callTool);

  const scenarioId = detectScenario(userText);
  if (!scenarioId) {
    return { content: '本地测试模型支持两类请求：\n1. 从零绘制：例如「画一个 RC 低通滤波器，用 1kHz 正弦做瞬态仿真」或「画一个 10V、1k/3k 的电阻分压器」；\n2. 打开内置示例并仿真：555 方波、文氏桥正弦波、三角波/方波函数发生器。' };
  }
  const scenario = SCENARIOS[scenarioId];

  if (!completedTools.has('open_example')) {
    return { content: '', tool_calls: [callTool('open_example', { path: scenario.example, newTab: true })] };
  }
  if (!completedTools.has('simulate')) {
    return { content: '', tool_calls: [callTool('simulate', { analysis: 'tran', stop: scenario.stop, maxStep: scenario.maxStep })] };
  }
  const alreadyRequested = waveformName => assistantToolCalls.some(toolCall => {
    if (toolCall.function?.name !== 'get_waveform') return false;
    try { return JSON.parse(toolCall.function.arguments || '{}').name === waveformName; } catch { return false; }
  });
  const pendingWaveforms = scenario.waveforms.filter(waveformSpec => !alreadyRequested(waveformSpec.name));
  // 仿真完成后一次性请求测量摘要和全部波形，减少模型往返次数。
  const toolBatch = [];
  if (!completedTools.has('get_measurements') && !assistantToolCalls.some(toolCall => toolCall.function?.name === 'get_measurements')) {
    toolBatch.push(callTool('get_measurements', {}, toolBatch.length));
  }
  for (const waveformSpec of pendingWaveforms) {
    const waveformArguments = { name: waveformSpec.name, maxPoints: 64 };
    if (waveformSpec.from !== undefined) waveformArguments.from = waveformSpec.from;
    toolBatch.push(callTool('get_waveform', waveformArguments, toolBatch.length));
  }
  if (toolBatch.length) return { content: '', tool_calls: toolBatch };

  // 所有工具已完成：仅从真实工具结果中提取数值；解析失败时不编造测量值。
  const lines = [`已完成 ${scenario.title}：示例已在当前窗口打开，瞬态仿真已执行，波形已读取。`];
  const waveformMessages = turnMessages.filter(message => message?.role === 'tool' && toolNameByCallId.get(message.tool_call_id) === 'get_waveform');
  let parsedWaveformCount = 0;
  for (const message of waveformMessages) {
    const waveform = tryParseWaveform(message.content);
    if (!waveform) continue;
    const analysis = analyzeWaveform(waveform.x, waveform.y, waveform.name || '输出');
    lines.push(`- ${formatMetric(analysis)}`);
    parsedWaveformCount++;
  }
  // 测量接口包含频率、峰峰值等统计；直接引用文本，避免从少量降采样点误算频率。
  const measurementTexts = resultsByToolName.get('get_measurements') || [];
  for (const text of measurementTexts) {
    const summary = summarizeMeasurements(text);
    if (summary) lines.push(summary);
  }
  const simulationText = (resultsByToolName.get('simulate') || []).join('\n');
  const pointMatch = simulationText.match(/"points"\s*:\s*(\d+)/);
  if (pointMatch) lines.push(`- 本次仿真共生成 ${pointMatch[1]} 个计算点。`);
  if (!parsedWaveformCount) lines.push('- 波形采样点较多时窗口可能截断了回填文本；可在界面示波器中查看完整曲线。');
  lines.push('以上统计来自工具返回的真实波形数据。');
  return { content: lines.join('\n') };
}

/** 从 get_measurements 的 JSON 中提取已启用测量项，生成简短真实摘要。 */
function summarizeMeasurements(content) {
  let value = content;
  try { value = typeof value === 'string' ? JSON.parse(value) : value; } catch { return ''; }
  const rows = Array.isArray(value?.measurements) ? value.measurements
    : Array.isArray(value?.items) ? value.items
      : Array.isArray(value) ? value : [];
  const parts = [];
  for (const row of rows.slice(0, 12)) {
    if (!row || typeof row !== 'object') continue;
    const label = row.label || row.name || row.signal || row.id || '';
    const inner = row.results || row.values || row;
    if (Array.isArray(inner)) {
      for (const result of inner.slice(0, 4)) {
        if (result && result.value !== undefined) parts.push(`${label ? label + ' ' : ''}${result.name || result.label || result.type || ''}=${result.value}${result.unit || ''}`);
      }
    } else if (typeof inner === 'object') {
      for (const [fieldName, fieldValue] of Object.entries(inner)) {
        if (['label', 'name', 'signal', 'id', 'results', 'values'].includes(fieldName)) continue;
        if (typeof fieldValue === 'number' || typeof fieldValue === 'string') parts.push(`${label ? label + ' ' : ''}${fieldName}=${fieldValue}`);
      }
    }
  }
  return parts.length ? `- 界面测量：${parts.slice(0, 10).join('，')}` : '';
}

/** 从工具返回文本中递归寻找 {x,y} 波形对象；找不到时返回 null。 */
function tryParseWaveform(content) {
  let value = content;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch {
      const start = value.indexOf('{');
      const end = value.lastIndexOf('}');
      if (start < 0 || end <= start) return null;
      try { value = JSON.parse(value.slice(start, end + 1)); } catch { return null; }
    }
  }
  const seen = new Set();
  function walk(valueNode) {
    if (!valueNode || typeof valueNode !== 'object' || seen.has(valueNode)) return null;
    seen.add(valueNode);
    if (Array.isArray(valueNode.x) && Array.isArray(valueNode.y) && valueNode.x.length === valueNode.y.length) {
      return { x: valueNode.x, y: valueNode.y, name: typeof valueNode.name === 'string' ? valueNode.name : '' };
    }
    for (const key of Object.keys(valueNode)) {
      const found = walk(valueNode[key]);
      if (found) return found;
    }
    return null;
  }
  return walk(value);
}

/**
 * 按场景顺序执行：打开示例 → 瞬态仿真 → 读取波形并保存。
 * 该函数用于命令行自检和 HTTP 直连测试；真实 AI 对话走 server.mjs 的工具调用状态机。
 */
export async function runLocalDrawingScenario({ scenario: scenarioId, appHost, appPort, token, outputDir }) {
  const scenario = SCENARIOS[scenarioId];
  if (!scenario) throw new Error(`未知场景：${scenarioId}`);
  const client = new AppClient({ host: appHost, port: appPort, token });
  const diagnostics = [];
  const metrics = [];
  const files = [];
  try {
    await client.rpc('ping');
    await client.rpc('open_example', { path: scenario.example, newTab: true });
    const simulation = await client.rpc('simulate', { analysis: 'tran', stop: scenario.stop, maxStep: scenario.maxStep });
    for (const diagnostic of Array.isArray(simulation.diags) ? simulation.diags : []) {
      if (diagnostic && (diagnostic.severity === 'error' || diagnostic.level === 'error')) {
        diagnostics.push(diagnostic.message || diagnostic.code || String(diagnostic));
      }
    }
    for (const waveformSpec of scenario.waveforms) {
      const waveformParams = { name: waveformSpec.name, maxPoints: 6000 };
      if (waveformSpec.from !== undefined) waveformParams.from = waveformSpec.from;
      const waveform = await client.rpc('get_waveform', waveformParams);
      const analysis = analyzeWaveform(waveform.x, waveform.y, waveformSpec.label);
      metrics.push(formatMetric(analysis));
      files.push(saveWaveformCsv(outputDir, scenario.id, waveformSpec.label, waveform));
    }
    return { title: scenario.title, metrics, diagnostics, diags: diagnostics, files, outputDir };
  } finally {
    client.close();
  }
}
