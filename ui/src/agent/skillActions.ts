// 技能白名单动作的执行层。只读取电路/分析状态或调用已有界面命令，不接受任意脚本、shell 或电路修改。
import * as C from '@/state/circuit';
import * as S from '@/state/sim';
import { activity, dialog, openDialog } from '@/state/ui';
import { runCommand } from '@/shell/commands';
import { partTypeName } from '@/panels/inspector/params';
import {
  analysisBusy, analysisError, analysisKind, analysisResult, lastRun, preRun, runCurrentAnalysis,
} from '@/panels/analysis/state';
import { revealResults } from '@/shell/reveal';
import type { AiSkill } from './skills';
import { tr, trf } from '@/i18n/tr';
import { aiChatReturn } from '@/state/ui';

export interface SkillActionOutcome {
  /** 显示在对话中的本地执行记录。 */
  text: string;
  /** 随提示词一起发给 AI 的最小上下文。 */
  context?: string;
  /** 工作区据此切换到 MCP 历史页。 */
  showMcp?: boolean;
}

function scalar(value: unknown): string | number | boolean | null | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 160 ? `${value.slice(0, 157)}...` : value;
  return undefined;
}

/** 当前图纸的有限摘要。主动使用电路类 AI 技能时才会随请求发送。 */
export function circuitContext(): string {
  const d = C.doc.peek();
  const selected = new Set(C.selection.peek());
  const parts = d.parts.slice(0, 100).map(p => {
    const params = Object.entries(p.p ?? {})
      .filter(([key, value]) => !/^(?:pinmap|equiv|symbol|shape|points|lib|file)$/i.test(key))
      .slice(0, 16)
      .flatMap(([key, value]) => {
        const v = scalar(value);
        return v === undefined ? [] : [`${key}=${String(v)}`];
      });
    return {
      id: p.id,
      type: p.type,
      name: partTypeName(p.type),
      ...(p.variant ? { variant: p.variant } : {}),
      ...(selected.has(p.id) ? { selected: true } : {}),
      ...(params.length ? { params } : {}),
    };
  });
  const diags = S.diags.peek().slice(0, 30).map(x => ({ severity: x.severity, code: x.code, message: x.message.slice(0, 500), parts: x.parts.slice(0, 12) }));
  return JSON.stringify({
    document: { name: d.name, parts: d.parts.length, wires: d.wires.length, labels: d.labels?.length ?? 0, probes: d.probes?.length ?? 0, sheets: d.sheets?.length ?? 0 },
    analysisSettings: d.sim ? {
      ...(d.sim.simulate ? { transient: { stop: scalar(d.sim.simulate.stop), maxStep: scalar(d.sim.simulate.maxStep) } } : {}),
      ...(d.sim.op ? { operatingPoint: d.sim.op } : {}),
    } : {},
    parts,
    truncated: d.parts.length > parts.length,
    diagnostics: diags,
    selectedIds: [...selected].slice(0, 40),
    note: 'Coordinates, complete SPICE source, full parameter maps and waveform arrays are intentionally omitted.',
  }, null, 2);
}

/** 当前分析结果的有限摘要，不复制完整波形。 */
export function analysisContext(): string {
  const busy = analysisBusy.peek();
  const pending = preRun.peek();
  const error = analysisError.peek();
  const run = lastRun.peek();
  const r = analysisResult.peek();
  let result: Record<string, unknown> | null = null;
  if (r) {
    if (r.kind === 'op') {
      result = { kind: r.kind, elapsedMs: Math.round(r.elapsedMs), rows: r.op.rows.slice(0, 60) };
    } else if (r.kind === 'ac') {
      result = { kind: r.kind, elapsedMs: Math.round(r.elapsedMs), traces: r.bode.series.slice(0, 30).map(s => ({ name: s.name, unit: 'dB / deg' })), points: r.bode.f.length };
    } else if ('waves' in r && r.waves) {
      result = {
        kind: r.kind,
        elapsedMs: Math.round(r.elapsedMs),
        points: r.waves.t.length,
        traces: r.waves.series.slice(0, 30).map(s => {
          const values = s.values;
          let min = Infinity, max = -Infinity;
          for (let i = 0; i < values.length; i++) { const v = Number(values[i]); if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); } }
          return { name: s.name, unit: s.unit, ...(Number.isFinite(min) ? { min, max } : {}) };
        }),
        ...(r.missing?.length ? { missing: r.missing.slice(0, 30) } : {}),
        ...(r.note ? { note: r.note.slice(0, 500) } : {}),
      };
    } else {
      result = { kind: r.kind, elapsedMs: Math.round(r.elapsedMs), note: 'This specialised result has no compact numeric summary in the chat yet. Inspect its analysis view.' };
    }
  }
  return JSON.stringify({ selectedKind: analysisKind.peek(), busy, awaitingLongRunConfirmation: !!pending, error, lastRun: run ? { kind: run.kind, at: run.at, durationMs: Math.round(run.ms), description: run.desc } : null, result }, null, 2);
}

function diagnosticsText(): string {
  const list = S.diags.peek();
  if (!list.length) return tr('No circuit errors or warnings.');
  const errors = list.filter(d => d.severity === 'error').length;
  const lines = list.slice(0, 12).map(d => `- [${d.severity}] ${d.code}: ${d.message}${d.fix ? `\n  ${tr('Suggested fix')}: ${d.fix}` : ''}`);
  const more = list.length > 12 ? `\n${tr('Only the first 12 diagnostics are shown.')}` : '';
  return `${trf('{total} diagnostics, including {errors} errors.', { total: String(list.length), errors: String(errors) })}${more}\n${lines.join('\n')}`;
}

async function runSimulation(kind: 'op' | 'tran'): Promise<string> {
  const kindLabel = kind === 'op' ? tr('Operating point') : tr('Transient');
  if (C.doc.peek().parts.length === 0) return tr('The circuit is empty. Simulation was not started. Place and connect parts first.');
  if (analysisBusy.peek()) {
    revealResults();
    return tr('A simulation is already running, so it was not started again. The analysis view is open for progress or cancellation.');
  }
  const previousRunAt = lastRun.peek()?.at ?? 0;
  analysisKind.value = kind;
  revealResults();
  await runCurrentAnalysis();
  if (preRun.peek()) return tr('The long-run or large-data confirmation is open in the analysis view. Choose run, reduce retained data or cancel. The simulation has not started until you confirm.');
  if (analysisError.peek()) return trf('{kind} analysis did not start or did not finish: {error}', { kind: kindLabel, error: analysisError.peek() ?? '' });
  const run = lastRun.peek();
  if (run && run.at > previousRunAt && !analysisBusy.peek()) {
    return trf('{kind} analysis completed in about {ms} ms. Results are updated in the analysis view.', { kind: kindLabel, ms: String(Math.round(run.ms)) });
  }
  if (analysisBusy.peek()) return trf('{kind} analysis is still running in the background. Check the analysis view for progress.', { kind: kindLabel });
  return tr('The analysis ended or was cancelled without a confirmed new result. Check the analysis status and diagnostics.');
}

/** 执行白名单动作。未知动作只返回错误说明，不做任何动态分发。 */
export async function runSkillAction(skill: AiSkill): Promise<SkillActionOutcome> {
  switch (skill.action) {
    case 'none':
      return { text: '' };
    case 'circuit.summary':
    case 'circuit.explain': {
      const context = circuitContext();
      return { text: `${tr('Current circuit summary read.')}\n\n${context}`, context };
    }
    case 'analysis.results': {
      const context = analysisContext();
      return { text: `${tr('Latest analysis status:')}\n\n${context}`, context };
    }
    case 'diagnostics.show': {
      runCommand('view.diagnostics');
      const context = JSON.stringify({ diagnostics: S.diags.peek().slice(0, 40) }, null, 2);
      return { text: diagnosticsText(), context };
    }
    case 'activity.show':
      runCommand('view.activity');
      return { text: trf('Activity opened. This window currently keeps {count} activity records.', { count: String(activity.value.length) }) };
    case 'mcp.show':
      return { text: tr('MCP interaction history opened. It contains only calls handled by this window bridge. Use the desktop log tab for service logs.'), showMcp: true };
    case 'sim.op':
      return { text: await runSimulation('op'), context: analysisContext() };
    case 'sim.tran':
      return { text: await runSimulation('tran'), context: analysisContext() };
    case 'wizard.open':
      if (dialog.value === 'aiChat') aiChatReturn.value = true;
      openDialog('wizard');
      return { text: tr('Part wizard opened. Close it to return to the AI workspace.') };
    case 'model.assistant':
      if (dialog.value === 'aiChat') aiChatReturn.value = true;
      (await import('@/panels/model-assistant/ModelAssistant')).openModelAssistant();
      return { text: tr('Model assistant opened. Search similar models, compare parameters and save derived models. Close it to return to the AI workspace.') };
    default:
      return { text: tr('This skill uses an unsupported action. Nothing was executed. Edit the skill and choose another action.') };
  }
}

/** 发送给通用聊天的上下文：提示词技能默认带电路摘要，本地动作结果再追加最新分析状态。 */
export function promptContext(outcome?: SkillActionOutcome): string {
  const parts = [circuitContext(), outcome?.context].filter(Boolean);
  return parts.join('\n\n');
}
