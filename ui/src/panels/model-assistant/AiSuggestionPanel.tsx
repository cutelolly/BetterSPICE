// 向导内共享的 AI 参数建议区：只请求和预览，用户点击应用后才由调用方修改参数。
import { useEffect, useRef, useState } from 'preact/hooks';
import { tr } from '@/i18n/tr';
import { assistantErrorText } from './errors';
import { requestLlmSuggestions, type LlmCandidateSummary, type LlmSuggestion } from './llm';
import { aiService, currentLlmSettings, loadAiService } from './aiSettings';
import { openAiServiceSettings } from './AiServiceSettingsDialog';
import type { ChangeParamDef } from './derivative';
import './ai-suggestion.css';

interface Props {
  /** 器件身份摘要；切换器件时由调用方提供新的 key，旧响应立即失效。 */
  partKey: string;
  summary: Omit<LlmCandidateSummary, 'query'>;
  defs: ChangeParamDef[];
  /** 将已通过 schema/范围校验的建议交给调用方；只有点击“应用建议”才调用。 */
  onApply: (suggestion: LlmSuggestion) => string[] | void;
  /** 向导的局部错误（例如应用后无法被当前模型读取）。 */
  applyError?: string;
  compact?: boolean;
}

export function AiSuggestionPanel({ partKey, summary, defs, onApply, applyError, compact = true }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [suggestion, setSuggestion] = useState<LlmSuggestion | null>(null);
  const [applied, setApplied] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const summaryRef = useRef(summary);
  summaryRef.current = summary;

  useEffect(() => {
    mounted.current = true;
    void loadAiService();
    return () => {
      mounted.current = false;
      generation.current++;
      controllerRef.current?.abort();
    };
  }, []);

  // 切换器件或参数集合时，旧建议和在途响应都不能作用到新器件。
  useEffect(() => {
    generation.current++;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setBusy(false);
    setSuggestion(null);
    setError('');
    setApplied(false);
  }, [partKey]);

  function cancel() {
    generation.current++;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setBusy(false);
  }

  async function request() {
    if (!defs.length) { setError(tr('This part has no parameters that AI can change.')); return; }
    if (!aiService.prefs.value.enabled) { setError(tr('Enable the AI service in AI service settings first.')); return; }
    if (!aiService.prefs.value.baseUrl.trim() || !aiService.prefs.value.model.trim()) {
      setError(tr('Set the AI service URL and model in AI service settings first.')); return;
    }
    cancel();
    const gen = generation.current;
    const key = partKey;
    setBusy(true); setError(''); setSuggestion(null); setApplied(false);
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const result = await requestLlmSuggestions(
        currentLlmSettings(),
        { ...summaryRef.current, query: query.trim() || 'Suggest safe parameter values for this part; leave unchanged values out of changes.' },
        defs, fetch, controller.signal,
      );
      if (!mounted.current || gen !== generation.current || key !== partKey || controller.signal.aborted) return;
      if (!result.changes.length) {
        setSuggestion(null);
        setError(tr('The AI returned no parameter changes. Add a more specific requirement and try again.'));
      } else setSuggestion(result);
    } catch (e) {
      if (!mounted.current || gen !== generation.current || controller.signal.aborted) return;
      setError(assistantErrorText(e instanceof Error ? e.message : String(e)));
    } finally {
      if (mounted.current && gen === generation.current) setBusy(false);
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }

  function apply() {
    if (!suggestion) return;
    const problem = onApply(suggestion);
    if (problem?.length) { setError(problem.join('\n')); return; }
    setApplied(true);
    setSuggestion(null);
  }

  const enabled = aiService.prefs.value.enabled;
  const model = aiService.prefs.value.model;

  return (
    <details class={'fgrp ai-suggest' + (compact ? ' compact' : '')} open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{tr('AI modify model')}<span className="ai-suggest-badge">{tr('optional')}</span></summary>
      <div class="ai-suggest-body">
        <p class="wiz-p">{tr('Describe the wanted change. AI returns suggestions only; nothing is written until you review and apply them.')}</p>
        <div class="ai-suggest-row">
          <input class="input" value={query} maxLength={500} onInput={e => setQuery(e.currentTarget.value)}
            placeholder={tr('Example: set the output to 5 V and keep the quiescent current low')}
            aria-label={tr('AI model-change requirement')}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void request(); } }} />
          <button type="button" class="btn2 pri sm" disabled={busy || !defs.length} onClick={() => void request()}>{busy ? tr('Requesting…') : tr('Get AI suggestions')}</button>
          {busy && <button type="button" class="btn2 sm" onClick={cancel}>{tr('Cancel request')}</button>}
        </div>
        <div class="ai-suggest-status">
          <span class={enabled ? 'ai-on' : 'ai-off'}>{enabled ? tr('AI service enabled') : tr('AI service off')}{model ? ` · ${model}` : ''}</span>
          <button type="button" class="linklike" onClick={openAiServiceSettings}>{tr('AI service settings…')}</button>
        </div>
        {!enabled && <p class="wiz-p muted">{tr('Local datasheet fitting and manual parameter editing still work without AI.')}</p>}
        {!!suggestion?.changes.length && <div class="ai-suggest-result" role="status">
          <div class="table-wrap">
            <table class="data-table"><thead><tr><th>{tr('Parameter')}</th><th>{tr('Suggested value')}</th></tr></thead>
              <tbody>{suggestion.changes.map(c => <tr key={c.key}><td><code>{c.key}</code></td><td>{String(c.value)}</td></tr>)}</tbody></table>
          </div>
          {suggestion.rationale && <p class="wiz-p">{suggestion.rationale}</p>}
          <button type="button" class="btn2 pri sm" onClick={apply}>{tr('Apply suggestions to the wizard')}</button>
        </div>}
        {applied && <p class="fmsg ok" role="status">{tr('Suggestions applied. Review them in the parameter table before saving.')}</p>}
        {(error || applyError) && <div class="fmsg err" role="alert" style={{ whiteSpace: 'pre-wrap' }}>{error || applyError}</div>}
      </div>
    </details>
  );
}
