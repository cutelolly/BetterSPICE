// AI 工具调用循环：模型请求工具 → 界面确认并执行 → 结果回填 → 继续生成。
// 最多执行用户配置的轮数；最后一轮不再提供工具，让模型基于结果收尾。
import {
  requestAiChat, type ChatRequestOptions, type ChatToolCall, type ChatToolDefinition,
  type ChatTurn, type ChatUsage,
} from './aiChat';
import type { FetchLike, LlmSettings } from '@/panels/model-assistant/llm';

export interface ToolLoopOptions {
  settings: LlmSettings;
  /** 会话轮次（可被本函数追加 assistant(tool_calls) 与 tool 消息）。 */
  turns: ChatTurn[];
  context?: string;
  maxTokens: number;
  contextWindowInput?: number;
  reasoningEffort?: ChatRequestOptions['reasoningEffort'];
  temperature?: number | null;
  topP?: number | null;
  topK?: number | null;
  tools: ChatToolDefinition[];
  /** 允许的工具轮数；0 表示普通聊天。 */
  maxRounds: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  /** 界面负责权限确认、执行与消息写入；返回回填给模型的文本。 */
  onTool: (call: ChatToolCall) => Promise<string>;
  onRound?: (round: number, result: { content: string; usage?: ChatUsage }) => void;
}

export interface ToolLoopOutcome {
  content: string;
  truncated?: boolean;
  usage?: ChatUsage;
  usageTotal?: ChatUsage;
  rounds: number;
  toolCalls: number;
  /** 服务不支持 tools 时自动降级为普通聊天；重复调用时提前停止。 */
  fallback?: 'tools-unsupported' | 'repeated-tool-call';
}

export function addUsage(a: ChatUsage | undefined, b: ChatUsage | undefined): ChatUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    prompt: a.prompt + b.prompt,
    completion: a.completion + b.completion,
    total: a.total + b.total,
    ...(a.reasoning !== undefined || b.reasoning !== undefined ? { reasoning: (a.reasoning ?? 0) + (b.reasoning ?? 0) } : {}),
  };
}

/** 服务拒绝 tools 参数的常见表现：HTTP 400/422 且消息提到 tools/function。 */
function toolsUnsupported(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /HTTP\s+(400|422)/i.test(message) && /(tools?|functions?|tool_choice)/i.test(message);
}

export async function runToolLoop(opts: ToolLoopOptions): Promise<ToolLoopOutcome> {
  const useTools = opts.tools.length > 0 && opts.maxRounds > 0;
  const maxRounds = useTools ? Math.max(0, Math.floor(opts.maxRounds)) : 0;
  let usageTotal: ChatUsage | undefined;
  let lastContent = '';
  let lastUsage: ChatUsage | undefined;
  let truncated: boolean | undefined;
  let toolCalls = 0;
  /** 相同工具与参数最多连续执行 3 次；超过视为模型陷入循环，提前停止以保护额度。 */
  const repeatCounts = new Map<string, number>();

  const request = (round: number) => requestAiChat(
    opts.settings,
    opts.turns,
    opts.context,
    opts.fetchImpl ?? fetch,
    opts.signal,
    120_000,
    opts.maxTokens,
    {
      ...(useTools && round < maxRounds ? { tools: opts.tools } : {}),
      reasoningEffort: opts.reasoningEffort,
      temperature: opts.temperature,
      topP: opts.topP,
      topK: opts.topK,
      contextWindowInput: opts.contextWindowInput,
    },
  );

  for (let round = 0; round <= maxRounds; round++) {
    let result;
    try {
      result = await request(round);
    } catch (e) {
      if (round === 0 && useTools && toolsUnsupported(e)) {
        // 降级只发生一次：不携带 tools 的普通请求，并明确告知界面。
        const plain = await requestAiChat(
          opts.settings, opts.turns, opts.context, opts.fetchImpl ?? fetch, opts.signal,
          120_000, opts.maxTokens,
          { reasoningEffort: opts.reasoningEffort, temperature: opts.temperature, topP: opts.topP, topK: opts.topK, contextWindowInput: opts.contextWindowInput },
        );
        return {
          content: plain.content,
          ...(plain.truncated ? { truncated: true } : {}),
          ...(plain.usage ? { usage: plain.usage, usageTotal: plain.usage } : {}),
          rounds: 0,
          toolCalls: 0,
          fallback: 'tools-unsupported',
        };
      }
      throw e;
    }

    usageTotal = addUsage(usageTotal, result.usage);
    lastUsage = result.usage;
    if (result.content) lastContent = result.content;
    truncated = result.truncated;
    opts.onRound?.(round, { content: result.content, usage: result.usage });

    const calls = result.toolCalls ?? [];
    if (!calls.length) {
      return {
        content: result.content || lastContent,
        ...(truncated ? { truncated: true } : {}),
        ...(lastUsage ? { usage: lastUsage } : {}),
        ...(usageTotal ? { usageTotal } : {}),
        rounds: round,
        toolCalls,
      };
    }

    // 下一轮必须原样回传 assistant 的 tool_calls，并为每个调用提供 tool 结果。
    opts.turns.push({ role: 'assistant', content: result.content ?? '', tool_calls: calls });
    for (const call of calls) {
      const signature = `${call.function.name}:${call.function.arguments}`;
      const repeated = (repeatCounts.get(signature) ?? 0) + 1;
      repeatCounts.set(signature, repeated);
      if (repeated > 3) {
        opts.turns.push({
          role: 'tool',
          content: 'Stopped: the model repeated the same tool call more than three times.',
          tool_call_id: call.id,
          name: call.function.name,
        });
        return {
          content: lastContent,
          ...(truncated ? { truncated: true } : {}),
          ...(lastUsage ? { usage: lastUsage } : {}),
          ...(usageTotal ? { usageTotal } : {}),
          rounds: round,
          toolCalls,
          fallback: 'repeated-tool-call',
        };
      }
      toolCalls++;
      let text: string;
      try {
        text = await opts.onTool(call);
      } catch (e) {
        text = `Tool ${call.function.name} failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      opts.turns.push({ role: 'tool', content: text, tool_call_id: call.id, name: call.function.name });
    }
  }

  // 达到轮数上限：返回已获得的内容，由界面提示还有未执行的调用。
  return {
    content: lastContent,
    ...(truncated ? { truncated: true } : {}),
    ...(lastUsage ? { usage: lastUsage } : {}),
    ...(usageTotal ? { usageTotal } : {}),
    rounds: maxRounds,
    toolCalls,
  };
}
