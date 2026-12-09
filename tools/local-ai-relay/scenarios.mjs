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
            lib: 'C:/Soft/Cadence/PSpiceTI/tools/pspice/Library/cdn_psp_tipspice.lib',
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
    ...Object.values(SCENARIOS).map(s => ({ id: s.id, title: s.title, example: s.example })),
    ...Object.values(DRAW_SCENARIOS).map(s => ({ id: s.id, title: s.title, draw: true })),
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
export function analyzeWaveform(x, y, label = '') {
  if (!Array.isArray(x) || !Array.isArray(y) || x.length < 2 || x.length !== y.length) {
    throw new Error(`${label} 波形数据为空或采样点不完整`);
  }
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const v of y) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  const mid = (min + max) / 2;
  const crossings = [];
  for (let i = 1; i < y.length; i++) {
    if (y[i - 1] < mid && y[i] >= mid && y[i] !== y[i - 1]) {
      const k = (mid - y[i - 1]) / (y[i] - y[i - 1]);
      crossings.push(x[i - 1] + k * (x[i] - x[i - 1]));
    }
  }
  let freqHz = null;
  if (crossings.length >= 2) {
    const span = crossings[crossings.length - 1] - crossings[0];
    if (span > 0) freqHz = (crossings.length - 1) / span;
  }
  return {
    label,
    points: y.length,
    min,
    max,
    pp: max - min,
    mean: sum / y.length,
    freqHz,
    t0: x[0],
    t1: x[x.length - 1],
  };
}

/** 将统计结果格式化为中文一行。 */
export function formatMetric(s) {
  const f = s.freqHz === null ? '频率无法由过零点确定' : `频率 ${s.freqHz.toFixed(2)} Hz`;
  return `${s.label}：${f}，最小值 ${s.min.toFixed(3)} V，最大值 ${s.max.toFixed(3)} V，峰峰值 ${s.pp.toFixed(3)} V，平均值 ${s.mean.toFixed(3)} V（${s.points} 个显示采样点）`;
}

/** 保存波形 CSV，便于用户在表格软件中复核。 */
export function saveWaveformCsv(outputDir, scenarioId, label, wave) {
  fs.mkdirSync(outputDir, { recursive: true });
  const safe = label.replace(/[\\/:*?"<>|\s]+/g, '-');
  const file = path.join(outputDir, `${scenarioId}-${safe}.csv`);
  const lines = ['t_s,v'];
  for (let i = 0; i < wave.x.length; i++) lines.push(`${wave.x[i]},${wave.y[i]}`);
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return file;
}

/** BetterSPICE 控制 API 的最小 JSON-RPC 客户端。 */
export class AppClient {
  constructor({ host = '127.0.0.1', port = 47801, token = '', timeoutMs = 180000 } = {}) {
    this.url = `ws://${host}:${port}/?token=${encodeURIComponent(token)}&agent=Local%20AI%20Relay`;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }

  /** 建立连接；失败时给出可操作的中文错误。 */
  async connect() {
    if (this.ws) return;
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(`${msg.error.code ?? ''} ${msg.error.message || '控制 API 返回错误'}`.trim()));
      else entry.resolve(msg.result);
    });
    ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) { clearTimeout(entry.timer); entry.reject(new Error('控制 API 连接已关闭')); }
      this.pending.clear();
      this.ws = null;
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 BetterSPICE 控制 API 超时')), 8000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('无法连接 BetterSPICE 控制 API，请确认应用已启动并开启 MCP/控制 API')); }, { once: true });
    });
  }

  /** 调用一个控制 API 方法。 */
  async rpc(method, params = {}) {
    await this.connect();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 执行超时（${Math.round(this.timeoutMs / 1000)} 秒）`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  close() { try { this.ws?.close(); } catch { /* 忽略关闭异常。 */ } this.ws = null; }
}

/** 从对话历史中取最后一条用户文本。 */
function lastUserText(messages) {
  for (let i = (messages?.length || 0) - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) return m.content.map(c => c?.text || '').join('\n');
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

/** 电压数值格式化：4 位小数，绝对值较大时保留 1 位小数。 */
function fmtVolt(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(4);
}

/**
 * 从零绘制场景的最终答复：只引用当前轮次工具返回的真实数据，解析失败时明确说明，不编造数值。
 */
function buildDrawFinal(def, turn) {
  const parsed = turn.filter(m => m?.role === 'tool').map(m => parseToolJson(m.content)).filter(v => v && typeof v === 'object');
  const lines = [`已从零绘制${def.title}（${def.summary}），并执行${def.analysisLabel}。`];
  const analysisRes = parsed.find(v => v && typeof v.points === 'number' && (Array.isArray(v.signals) || v.measurements));
  if (analysisRes) {
    const ms = typeof analysisRes.elapsedMs === 'number' ? `，耗时约 ${Math.round(analysisRes.elapsedMs)} ms` : '';
    lines.push(`- 分析结果：${analysisRes.points} 个计算点${ms}，结果已显示在分析视图。`);
  }
  const measurements = (parsed.find(v => v?.last?.measurements)?.last?.measurements) || analysisRes?.measurements || {};
  const key = Object.prototype.hasOwnProperty.call(measurements, def.probeSignal) ? def.probeSignal : Object.keys(measurements)[0];
  const s = key ? measurements[key] : null;
  if (s) {
    lines.push(`- ${key}：最小值 ${fmtVolt(s.min)} V，最大值 ${fmtVolt(s.max)} V，峰峰值 ${fmtVolt(s.pp)} V，平均值 ${fmtVolt(s.mean)} V${s.rms !== undefined ? `，RMS ${fmtVolt(s.rms)} V` : ''}。`);
  }
  const wave = parsed.map(tryParseWaveform).find(Boolean);
  if (wave) {
    const st = analyzeWaveform(wave.x, wave.y, def.probeSignal);
    lines.push(`- 波形：${st.points} 个采样点，${st.freqHz === null ? '无法由过零点确定频率' : `上升过零频率约 ${st.freqHz.toFixed(2)} Hz`}。`);
  }
  if (!analysisRes && !s) lines.push('- 未能从工具结果中解析到仿真数值，请在分析视图与波形面板查看实际结果。');
  lines.push('以上数值全部来自工具返回的真实仿真数据。');
  return { content: lines.join('\n') };
}

/**
 * 从零绘制场景的状态机：按步骤顺序逐个发出工具调用。
 * 已完成调用数取自本轮 role=tool 的记录数，与 UI 的工具循环一一对应。
 */
function buildDrawReply(def, turn, call) {
  const finished = turn.filter(m => m?.role === 'tool').length;
  if (finished < def.steps.length) {
    const [name, argsFn] = def.steps[finished];
    return { content: '', tool_calls: [call(name, argsFn(), 0)] };
  }
  return buildDrawFinal(def, turn);
}

/**
 * 本地模型的工具调用状态机。
 * UI 每轮会把 assistant(tool_calls) 与 tool 结果一起带回，因此只需根据已完成的工具决定下一步。
 * 返回 { content } 或 { tool_calls }，结构与 OpenAI chat.completion.message 一致。
 */
export function buildLocalModelReply(messages) {
  const all = messages || [];
  const text = lastUserText(all);
  // 只处理最后一条用户消息之后的本轮工具记录，避免上一轮的同名工具让新任务被误判为已完成。
  let turnStart = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i]?.role === 'user') { turnStart = i; break; }
  }
  const turn = all.slice(turnStart);
  const calls = [];
  const nameById = new Map();
  for (const m of turn) {
    if (m?.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const c of m.tool_calls) {
      calls.push(c);
      nameById.set(c.id, c.function?.name || '');
    }
  }
  const done = new Set();
  const failed = new Map();
  const resultByName = new Map();
  for (const m of turn) {
    if (m?.role !== 'tool') continue;
    const name = nameById.get(m.tool_call_id) || m.name || '';
    done.add(name);
    const raw = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    if (!resultByName.has(name)) resultByName.set(name, []);
    resultByName.get(name).push(raw);
    // 工具失败时立即结束，避免本地规则模型反复重试同一个失败调用。
    if (/tool .* failed|^\s*Error\b|"error"\s*:\s*"/i.test(raw)) failed.set(name, raw.slice(0, 500));
  }
  const call = (name, args, index = 0) => ({
    id: `call_local_${calls.length + 1}_${index}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  });

  if (failed.size) {
    const [name, detail] = [...failed.entries()][0];
    return { content: `执行中止：工具 ${name} 返回错误。\n${detail}\n请确认 BetterSPICE 已打开、控制 API 已启用后重试。` };
  }

  // 从零绘制场景优先：本地模型按固定步骤真正调用 add_part / add_wire / run_analysis 等工具。
  const draw = DRAW_SCENARIOS[detectDrawScenario(text)];
  if (draw) return buildDrawReply(draw, turn, call);

  const scenario = detectScenario(text);
  if (!scenario) {
    return { content: '本地测试模型支持两类请求：\n1. 从零绘制：例如「画一个 RC 低通滤波器，用 1kHz 正弦做瞬态仿真」或「画一个 10V、1k/3k 的电阻分压器」；\n2. 打开内置示例并仿真：555 方波、文氏桥正弦波、三角波/方波函数发生器。' };
  }
  const def = SCENARIOS[scenario];

  if (!done.has('open_example')) {
    return { content: '', tool_calls: [call('open_example', { path: def.example, newTab: true })] };
  }
  if (!done.has('simulate')) {
    return { content: '', tool_calls: [call('simulate', { analysis: 'tran', stop: def.stop, maxStep: def.maxStep })] };
  }
  const alreadyAsked = name => calls.some(c => {
    if (c.function?.name !== 'get_waveform') return false;
    try { return JSON.parse(c.function.arguments || '{}').name === name; } catch { return false; }
  });
  const pendingWaves = def.waveforms.filter(item => !alreadyAsked(item.name));
  // 仿真完成后一次性请求测量摘要和全部波形，减少模型往返次数。
  const batch = [];
  if (!done.has('get_measurements') && !calls.some(c => c.function?.name === 'get_measurements')) batch.push(call('get_measurements', {}, batch.length));
  for (const item of pendingWaves) {
    const args = { name: item.name, maxPoints: 64 };
    if (item.from !== undefined) args.from = item.from;
    batch.push(call('get_waveform', args, batch.length));
  }
  if (batch.length) return { content: '', tool_calls: batch };

  // 所有工具已完成：仅从真实工具结果中提取数值；解析失败时不编造测量值。
  const lines = [`已完成 ${def.title}：示例已在当前窗口打开，瞬态仿真已执行，波形已读取。`];
  const rawResults = turn.filter(m => m?.role === 'tool' && nameById.get(m.tool_call_id) === 'get_waveform');
  let parsedCount = 0;
  for (const m of rawResults) {
    const wave = tryParseWaveform(m.content);
    if (!wave) continue;
    const stats = analyzeWaveform(wave.x, wave.y, wave.name || '输出');
    lines.push(`- ${formatMetric(stats)}`);
    parsedCount++;
  }
  // 测量接口包含频率、峰峰值等统计；直接引用文本，避免从少量降采样点误算频率。
  const measurementTexts = resultByName.get('get_measurements') || [];
  for (const text of measurementTexts) {
    const summary = summarizeMeasurements(text);
    if (summary) lines.push(summary);
  }
  const simText = (resultByName.get('simulate') || []).join('\n');
  const pointMatch = simText.match(/"points"\s*:\s*(\d+)/);
  if (pointMatch) lines.push(`- 本次仿真共生成 ${pointMatch[1]} 个计算点。`);
  if (!parsedCount) lines.push('- 波形采样点较多时窗口可能截断了回填文本；可在界面示波器中查看完整曲线。');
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
      for (const r of inner.slice(0, 4)) {
        if (r && r.value !== undefined) parts.push(`${label ? label + ' ' : ''}${r.name || r.label || r.type || ''}=${r.value}${r.unit || ''}`);
      }
    } else if (typeof inner === 'object') {
      for (const [k, v] of Object.entries(inner)) {
        if (['label', 'name', 'signal', 'id', 'results', 'values'].includes(k)) continue;
        if (typeof v === 'number' || typeof v === 'string') parts.push(`${label ? label + ' ' : ''}${k}=${v}`);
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
  function walk(v) {
    if (!v || typeof v !== 'object' || seen.has(v)) return null;
    seen.add(v);
    if (Array.isArray(v.x) && Array.isArray(v.y) && v.x.length === v.y.length) {
      return { x: v.x, y: v.y, name: typeof v.name === 'string' ? v.name : '' };
    }
    for (const key of Object.keys(v)) {
      const found = walk(v[key]);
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
export async function runLocalDrawingScenario({ scenario, appHost, appPort, token, outputDir }) {
  const def = SCENARIOS[scenario];
  if (!def) throw new Error(`未知场景：${scenario}`);
  const client = new AppClient({ host: appHost, port: appPort, token });
  const diags = [];
  const metrics = [];
  const files = [];
  try {
    await client.rpc('ping');
    await client.rpc('open_example', { path: def.example, newTab: true });
    const sim = await client.rpc('simulate', { analysis: 'tran', stop: def.stop, maxStep: def.maxStep });
    for (const d of Array.isArray(sim.diags) ? sim.diags : []) {
      if (d && (d.severity === 'error' || d.level === 'error')) diags.push(d.message || d.code || String(d));
    }
    for (const item of def.waveforms) {
      const params = { name: item.name, maxPoints: 6000 };
      if (item.from !== undefined) params.from = item.from;
      const wave = await client.rpc('get_waveform', params);
      const stats = analyzeWaveform(wave.x, wave.y, item.label);
      metrics.push(formatMetric(stats));
      files.push(saveWaveformCsv(outputDir, def.id, item.label, wave));
    }
    return { title: def.title, metrics, diags, files, outputDir };
  } finally {
    client.close();
  }
}
