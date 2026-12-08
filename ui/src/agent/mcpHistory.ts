// 本窗口实际经过 agent bridge 的 JSON-RPC 调用历史，仅保存在内存中。
// 与桌面诊断日志分开：这里记录请求/响应摘要，不声称包含 MCP 服务端的全部通信。
import { signal } from '@preact/signals';
import { redactLogSecrets } from './mcpLogs';

export interface McpHistoryEntry {
  id: number;
  time: number;
  author: string;
  method: string;
  params: string;
  result?: string;
  error?: string;
  ms?: number;
  status: 'pending' | 'ok' | 'error';
}

const MAX_ENTRIES = 200;
const MAX_TEXT = 12000;
export const mcpHistory = signal<McpHistoryEntry[]>([]);
let nextId = 1;

const SENSITIVE_KEY = /(?:token|authorization|api[_-]?key|secret|password|credential)/i;

/** 将任意 JSON-RPC 数据压缩成有节点和长度上限的展示摘要，避免完整电路/波形进入历史。 */
function summarize(value: unknown): string {
  let nodes = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (++nodes > 500) return '[truncated: too many nodes]';
    if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const text = redactLogSecrets(v);
      return text.length > 1200 ? `${text.slice(0, 1200)}… [${text.length} chars]` : text;
    }
    if (typeof v !== 'object') return String(v);
    if (depth >= 4) return '[truncated: depth]';
    if (Array.isArray(v)) {
      return v.slice(0, 20).map(x => walk(x, depth + 1)).concat(v.length > 20 ? [`… ${v.length - 20} more items`] : []);
    }
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(v as Record<string, unknown>).slice(0, 40)) {
      if (SENSITIVE_KEY.test(key)) out[key] = '[REDACTED]';
      else if (/^(?:values|series|all|t|doc|wires|parts)$/.test(key) && child && typeof child === 'object') {
        if (Array.isArray(child)) out[key] = `[${child.length} items omitted from history]`;
        else out[key] = '[object omitted from history]';
      } else out[key] = walk(child, depth + 1);
    }
    return out;
  };
  try {
    const text = JSON.stringify(walk(value, 0), null, 2);
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… [truncated]` : text;
  } catch {
    return '[unserializable value]';
  }
}

export function beginMcpInteraction(req: { method: string; author: string; params: unknown }): number {
  const id = nextId++;
  const entry: McpHistoryEntry = {
    id,
    time: Date.now(),
    author: redactLogSecrets(String(req.author || 'unknown').slice(0, 80)),
    method: String(req.method || 'unknown').slice(0, 120),
    params: summarize(req.params ?? {}),
    status: 'pending',
  };
  const list = [...mcpHistory.value, entry];
  mcpHistory.value = list.length > MAX_ENTRIES ? list.slice(-MAX_ENTRIES) : list;
  return id;
}

export function finishMcpInteraction(id: number, ok: boolean, payload: unknown, ms: number): void {
  mcpHistory.value = mcpHistory.value.map(entry => entry.id !== id ? entry : {
    ...entry,
    status: ok ? 'ok' : 'error',
    ms: Math.max(0, Math.round(ms)),
    ...(ok ? { result: summarize(payload) } : { error: summarize(payload) }),
  });
}

export function clearMcpHistory(): void { mcpHistory.value = []; }

export function mcpHistoryToText(entries: McpHistoryEntry[]): string {
  return entries.map(e => {
    const head = `[${new Date(e.time).toLocaleString()}] ${e.author} ${e.method} ${e.status}${e.ms != null ? ` ${e.ms} ms` : ''}`;
    return `${head}\nparams: ${e.params}${e.error ? `\nerror: ${e.error}` : ''}${e.result ? `\nresult: ${e.result}` : ''}`;
  }).join('\n\n');
}
