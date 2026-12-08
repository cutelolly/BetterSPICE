// AI 工作区的工具清单与执行层。
// MCP 原生工具复用窗口 bridge 的同一实现（含 MCP 历史与 Take over 拦截）；
// 另有两个本地扩展工具：受控文件读取与 MCP 交互历史。
import { isDesktop, tauriInvoke } from './desktop';
import { runBridgeMethod } from './bridge';
import { mcpHistory, mcpHistoryToText } from './mcpHistory';
import { redactLogSecrets } from './mcpLogs';
import type { ChatToolDefinition } from './aiChat';
import { toolCategoryOf, type ToolCategory } from './aiPermissions';

export interface AiToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  category: ToolCategory;
  /** mcp：与本地 MCP 同名同实现；local：AI 工作区扩展。 */
  source: 'mcp' | 'local';
}

export interface ToolExecution {
  ok: boolean;
  /** 回填给模型的文本（已截断、已脱敏）。 */
  text: string;
  ms: number;
}

const MAX_RESULT = 12000;

/** 浏览器或旧桌面构建没有 mcp_tools 命令时的降级清单：名称与分类仍与 MCP 一致。 */
const STATIC_MCP: { name: string; description: string }[] = [
  { name: 'open_circuit', description: 'Open a .bsc circuit file, or start a new circuit from a document.' },
  { name: 'get_circuit', description: 'The open circuit: parts, wires, labels, probes, simulation settings and modules.' },
  { name: 'save_circuit', description: 'Save the open circuit to a path or its current file.' },
  { name: 'apply', description: 'Apply a batch of document operations as one undo step.' },
  { name: 'add_part', description: 'Add a part by type at a grid point.' },
  { name: 'add_wire', description: 'Add a wire between two grid points.' },
  { name: 'set_param', description: 'Set a part parameter, variant, id or pins.' },
  { name: 'delete', description: 'Delete elements by id.' },
  { name: 'move', description: 'Move elements by grid units.' },
  { name: 'select', description: 'Select elements in the user view.' },
  { name: 'view_focus', description: 'Pan and zoom the user view to parts or points.' },
  { name: 'view_set', description: 'Set the zoom and center of the user view.' },
  { name: 'open_panel', description: 'Open a panel such as inspector, diagnostics, scope or bode.' },
  { name: 'set_mode', description: 'Switch the view mode: schematic, analysis or split.' },
  { name: 'show_trace', description: 'Show a probe trace in the scope.' },
  { name: 'annotate', description: 'Pin a note on the canvas at a grid point.' },
  { name: 'run_live', description: 'Start or resume the live simulation.' },
  { name: 'pause', description: 'Pause the live simulation.' },
  { name: 'simulate', description: 'Run op, tran, ac, dc, noise, pz or loopgain on the open circuit.' },
  { name: 'tolerance', description: 'Monte Carlo or worst-case tolerance analysis.' },
  { name: 'temp_sweep', description: 'Run an analysis per temperature or supply/temperature corner.' },
  { name: 'measure', description: 'Evaluate named measurements with pass/fail limits.' },
  { name: 'get_measurements', description: 'Min, max, mean, RMS, peak-peak and final value of each signal.' },
  { name: 'get_energy', description: 'Where the power of the live simulation goes.' },
  { name: 'get_waveform', description: 'Samples of one signal of the last run.' },
  { name: 'get_diags', description: 'Diagnostics with codes, messages and fixes.' },
  { name: 'screenshot', description: 'PNG of the schematic.' },
  { name: 'list_parts', description: 'Parts in the library, with an optional text query.' },
  { name: 'create_part', description: 'Define a custom part from a .bspart definition.' },
  { name: 'create_symbol', description: 'Define a custom schematic symbol.' },
  { name: 'place_part', description: 'Place a library part by part number or file name.' },
  { name: 'parts_list', description: 'User parts library and bundled parts.' },
  { name: 'parts_get', description: 'One library item with its full definition.' },
  { name: 'model_info', description: 'Key figures of a vendor SPICE model.' },
  { name: 'symbols_list', description: 'Custom symbols in the document and libraries.' },
  { name: 'list_examples', description: 'Example circuits with paths, names and categories.' },
  { name: 'open_example', description: 'Open an example circuit by path, file name or name.' },
  { name: 'import_file', description: 'Import a KiCad, EasyEDA, LTspice or Multisim schematic or a SPICE netlist.' },
  { name: 'run_analysis', description: 'Run an analysis in the Analysis view the user sees.' },
  { name: 'get_report', description: 'Build the circuit report as a self-contained HTML file.' },
  { name: 'verify_circuit', description: 'Run the circuit in BetterSPICE and ngspice and compare.' },
  { name: 'get_events', description: 'Events since the last call: circuit changes, selection, view and simulation state.' },
];

const EXTRA_TOOLS: AiToolInfo[] = [
  {
    name: 'read_text_file',
    description: 'Read one project text file (.bsc, .json, .bspart, .bssym, .cir, .net, .sp, .log, .txt, .md, .csv), at most 256 KiB. Desktop only.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute file path.' } }, required: ['path'] },
    category: 'files',
    source: 'local',
  },
  {
    name: 'mcp_history',
    description: 'Recent MCP/tool interactions handled by this window: method, status, duration, redacted parameters and result summaries.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Entries to return, newest first. Default 20.' },
        query: { type: 'string', description: 'Optional text filter.' },
        status: { type: 'string', enum: ['all', 'ok', 'error', 'pending'] },
      },
    },
    category: 'read',
    source: 'local',
  },
];

let cached: AiToolInfo[] | null = null;

/** 读取 MCP 工具清单并追加本地扩展工具；桌面端以 Rust 注册的清单为准。 */
export async function loadAiTools(force = false): Promise<AiToolInfo[]> {
  if (cached && !force) return cached;
  const base: AiToolInfo[] = [];
  if (isDesktop()) {
    try {
      const result = await tauriInvoke<{ tools?: unknown[] }>('mcp_tools');
      for (const raw of Array.isArray(result?.tools) ? result.tools : []) {
        const t = raw as { name?: unknown; description?: unknown; inputSchema?: unknown };
        if (typeof t.name !== 'string' || !t.name.trim()) continue;
        base.push({
          name: t.name.trim(),
          description: typeof t.description === 'string' ? t.description.slice(0, 4000) : '',
          inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema as Record<string, unknown> : { type: 'object', additionalProperties: true },
          category: toolCategoryOf(t.name),
          source: 'mcp',
        });
      }
    } catch {
      // 旧桌面构建没有 mcp_tools：用与 MCP 同名的静态清单继续工作。
    }
  }
  if (!base.length) {
    for (const t of STATIC_MCP) {
      base.push({
        name: t.name,
        description: t.description,
        inputSchema: { type: 'object', additionalProperties: true },
        category: toolCategoryOf(t.name),
        source: 'mcp',
      });
    }
  }
  cached = [...base, ...EXTRA_TOOLS];
  return cached;
}

export function toolCategory(name: string): ToolCategory {
  return cached?.find(t => t.name === name)?.category ?? toolCategoryOf(name);
}

/** 转成 OpenAI tools 定义；描述与 JSON Schema 原样来自 MCP。 */
export function toChatTools(tools: readonly AiToolInfo[]): ChatToolDefinition[] {
  return tools.map(t => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

function truncate(text: string): string {
  const clean = redactLogSecrets(text);
  return clean.length > MAX_RESULT ? `${clean.slice(0, MAX_RESULT)}\n… [truncated ${clean.length - MAX_RESULT} characters]` : clean;
}

/** 执行一次工具调用；错误也作为结果返回，让模型能调整，不中断整个对话。 */
export async function executeAiTool(name: string, args: Record<string, unknown>, author = 'ai:chat'): Promise<ToolExecution> {
  const started = performance.now();
  try {
    if (name === 'read_text_file') {
      if (!isDesktop()) return { ok: false, text: 'read_text_file needs the desktop app.', ms: Math.round(performance.now() - started) };
      const path = typeof args.path === 'string' ? args.path : '';
      if (!path.trim()) return { ok: false, text: 'read_text_file needs a path.', ms: Math.round(performance.now() - started) };
      const text = await tauriInvoke<string>('ai_read_text', { path });
      return { ok: true, text: truncate(text), ms: Math.round(performance.now() - started) };
    }
    if (name === 'mcp_history') {
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const query = typeof args.query === 'string' ? args.query.trim().toLocaleLowerCase() : '';
      const status = typeof args.status === 'string' ? args.status : 'all';
      const list = mcpHistory.peek()
        .filter(e => status === 'all' || e.status === status)
        .filter(e => !query || `${e.method} ${e.author} ${e.params} ${e.result ?? ''} ${e.error ?? ''}`.toLocaleLowerCase().includes(query))
        .slice(-limit);
      return { ok: true, text: truncate(list.length ? mcpHistoryToText(list) : 'No matching MCP interactions.'), ms: Math.round(performance.now() - started) };
    }
    const result = await runBridgeMethod(name, args, author);
    return { ok: true, text: truncate(JSON.stringify(result ?? null, null, 2)), ms: Math.round(performance.now() - started) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, text: truncate(`Tool ${name} failed: ${message}`), ms: Math.round(performance.now() - started) };
  }
}

/** 测试与设置页展示：清空缓存后重新读取。 */
export function resetToolCache(): void { cached = null; }
