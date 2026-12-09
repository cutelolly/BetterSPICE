// Tools > AI 服务设置：向导和模型助手共享的连接、密钥与附加提示词配置。
import { useEffect, useRef, useState } from 'preact/hooks';
import { aiSettingsReturn, dialog, openDialog, showToast } from '@/state/ui';
import { aiSettingsOut, popOut } from '@/panels/scope/popout';
import { tr, trf } from '@/i18n/tr';
import { testAiConnection } from '@/agent/aiChat';
import { assistantErrorText } from './errors';
import {
  AI_INSTRUCTIONS_MAX, AI_LIMITS, CONTEXT_INPUT_PRESETS, RESPONSE_TOKEN_PRESETS, REASONING_EFFORTS,
  REASONING_EFFORT_LABELS,
  aiPrefsSnapshot, aiService, defaultAiInstructions,
  forgetAiApiKey, refreshAiSecretStatus, saveAiService, validateAiPrefs,
  type AiServicePrefs, type ReasoningEffort,
} from './aiSettings';
import { TOOL_CATEGORIES, type ToolAccess, type ToolCategory } from '@/agent/aiPermissions';
import './ai-service.css';

const TOOL_CATEGORY_LABELS: Record<ToolCategory, string> = {
  read: 'Read circuit and results',
  simulate: 'Run simulations and analyses',
  modify: 'Edit the circuit and view',
  files: 'Read project files',
  write: 'Save and import files',
};

export function AiServiceSettingsDialog({ popout }: { popout?: boolean }) {
  const [draft, setDraft] = useState<AiServicePrefs>(() => aiPrefsSnapshot());
  // 仅保存本次输入的临时草稿；已有密钥只显示“存在”，永不回填到输入框。
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState(aiService.secretStatus.value);
  const [testState, setTestState] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [testDetail, setTestDetail] = useState('');
  const [testStopped, setTestStopped] = useState(false);
  const [saved, setSaved] = useState(false);
  const testAbort = useRef<AbortController | null>(null);
  const statusRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(true);
  const hasStoredKey = (status.stored || !!aiService.apiKey.value) && !apiKey;
  const testing = testState === 'testing';
  const working = busy || testing;

  useEffect(() => {
    mounted.current = true;
    void refreshAiSecretStatus().then(next => { if (mounted.current) setStatus(next); });
    return () => { mounted.current = false; testAbort.current?.abort(); };
  }, []);

  useEffect(() => {
    // 独立窗口里的 Esc 关闭窗口；弹窗的键盘事件不经过主窗口快捷键。
    if (!popout) return;
    const win = rootRef.current?.ownerDocument.defaultView;
    if (!win) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); closeAiServiceSettings(); }
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [popout, busy]);

  useEffect(() => {
    // 状态区在长表单底部；保存后自动测试或手动测试时确保结果立即可见。
    if (testState !== 'idle' || testStopped) statusRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [testState, testDetail, testStopped]);

  function patch(value: Partial<AiServicePrefs>) {
    setDraft(old => ({ ...old, ...value }));
    setSaved(false);
    setTestState('idle');
    setTestDetail('');
    setTestStopped(false);
    setErrors([]);
  }

  /** 空数值按截图约定回落到最佳默认值，再交给校验与保存。 */
  function normalizedDraft(): AiServicePrefs {
    return {
      ...draft,
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
      displayName: draft.displayName.trim(),
      contextWindowInput: draft.contextWindowInput || AI_LIMITS.contextInput.default,
      maxResponseTokens: draft.maxResponseTokens || AI_LIMITS.responseTokens.default,
      toolCallRounds: draft.toolCallRounds || AI_LIMITS.toolRounds.default,
    };
  }

  function prefsForRequest(): AiServicePrefs {
    return normalizedDraft();
  }

  function validateForTest(): boolean {
    const candidate = { ...normalizedDraft(), enabled: true };
    const problems = validateAiPrefs(candidate);
    if (apiKey.length > 4096) problems.push('API Key 过长。');
    if (problems.length) {
      setErrors(problems.map(assistantErrorText));
      setTestState('idle');
      setTestDetail('');
      setTestStopped(false);
      return false;
    }
    return true;
  }

  /**
   * 发送一条不含电路和附加提示词的最小对话，验证 URL、模型、密钥和响应格式。
   * 手动测试使用表单中的新密钥；保存后的自动测试使用已提交到共享配置的密钥。
   */
  async function testConnection(useSavedKey = false) {
    if (!validateForTest()) return;
    testAbort.current?.abort();
    const controller = new AbortController();
    testAbort.current = controller;
    const started = performance.now();
    setTestState('testing');
    setTestDetail('');
    setTestStopped(false);
    setErrors([]);
    try {
      const candidate = prefsForRequest();
      const settings = useSavedKey
        ? { ...candidate, apiKey: aiService.apiKey.value }
        : { ...candidate, apiKey: apiKey || aiService.apiKey.value, instructions: '' };
      const result = await testAiConnection(settings, fetch, controller.signal, candidate.maxResponseTokens);
      if (!mounted.current || testAbort.current !== controller) return;
      const elapsed = Math.max(1, Math.round(performance.now() - started));
      const model = result.model || candidate.model;
      setTestState('success');
      setTestDetail(trf('Connected to {model} in {ms} ms. The service returned a valid response.', { model, ms: elapsed }));
    } catch (e) {
      if (!mounted.current || testAbort.current !== controller) return;
      if (e instanceof Error && e.message === tr('AI request cancelled.')) {
        setTestState('idle');
        setTestDetail('');
        setTestStopped(true);
        return;
      }
      setTestState('error');
      setTestDetail(assistantErrorText(e instanceof Error ? e.message : String(e)));
    } finally {
      if (testAbort.current === controller) testAbort.current = null;
    }
  }

  async function save() {
    const candidate = normalizedDraft();
    const problems = validateAiPrefs(candidate);
    if (apiKey.length > 4096) problems.push('API Key 过长。');
    if (problems.length) { setErrors(problems.map(assistantErrorText)); return; }
    setBusy(true); setErrors([]); setSaved(false);
    setTestState('idle'); setTestDetail(''); setTestStopped(false);
    let shouldTest = false;
    try {
      const next = { ...candidate };
      // 浏览器/旧桌面没有安全后端时，不允许界面产生“记住但实际没保存”的误解。
      if (next.rememberKey && !status.persistent) next.rememberKey = false;
      const nextStatus = await saveAiService({ prefs: next, apiKey });
      setStatus(nextStatus);
      // 原文已提交到共享内存或系统安全存储；设置表单不再保留可检查的输入值。
      setApiKey('');
      setSaved(true);
      showToast(tr('AI service settings saved.'));
      // 未启用的本地配置没有可测试的对话服务，保持原来的快速保存并返回。
      if (!next.enabled) { closeAiServiceSettings(); return; }
      shouldTest = true;
    } catch (e) {
      setErrors([assistantErrorText(e instanceof Error ? e.message : String(e))]);
    } finally {
      setBusy(false);
      // 先结束“保存中”，再进入独立的连接测试状态。
      if (shouldTest) void testConnection(true);
    }
  }

  async function clearKey() {
    setBusy(true); setErrors([]);
    setTestState('idle'); setTestDetail(''); setTestStopped(false);
    try {
      setStatus(await forgetAiApiKey());
      setApiKey('');
      setSaved(false);
      showToast(tr('Saved AI API Key removed from this device.'));
    } catch (e) {
      setErrors([assistantErrorText(e instanceof Error ? e.message : String(e))]);
    } finally { setBusy(false); }
  }

  const backendText = status.backend === 'dpapi'
    ? tr('Windows DPAPI encrypted storage for this user')
    : status.backend === 'private-file'
      ? tr('Private local file, readable only by this user account')
      : status.backend === 'session'
        ? tr('Browser session only; the key is cleared on refresh')
        : tr('Persistent key storage is unavailable in this build');

  return (
    <div ref={rootRef} class={popout ? 'ai-settings-popout' : 'backdrop ai-settings-backdrop'} onMouseDown={e => { if (!popout && e.target === e.currentTarget && !busy) closeAiServiceSettings(); }}>
      <div class="dlg ai-settings" role="dialog" aria-modal={popout ? undefined : 'true'} aria-labelledby="ai-settings-title" data-testid="ai-service-settings">
        <div class="dlg-h">
          <h2 id="ai-settings-title">{tr('AI service settings')}</h2>
          <span class="pill">{tr('AI chat, part wizard and model assistant')}</span>
        </div>
        <div class="ai-settings-body" aria-busy={working}>
          <p class="wiz-p">{tr('Use an OpenAI-compatible Chat Completions endpoint for parameter suggestions and circuit-aware chat. Requests are disabled by default and are sent only when you ask for a suggestion, send a message or test the connection.')}</p>

          <label class="ai-set-check">
            <input type="checkbox" checked={draft.enabled} disabled={working} onChange={e => patch({ enabled: (e.currentTarget as HTMLInputElement).checked })} />
            <span><b>{tr('Enable AI chat and parameter suggestions')}</b><small>{tr('When off, AI chat requests and parameter suggestions are unavailable. Local skills, circuit editing, datasheet fields and manual parameter editing remain available.')}</small></span>
          </label>

          <div class="ai-set-grid">
            <label><span>{tr('AI service URL')}</span>
              <input class="input" value={draft.baseUrl} spellcheck={false} disabled={working} placeholder="https://host/v1 或 http://127.0.0.1:port/v1"
                onInput={e => patch({ baseUrl: e.currentTarget.value })} aria-label={tr('AI service URL')} />
              <small>{tr('HTTPS required except localhost; do not include credentials, query strings or # fragments.')}</small>
            </label>
            <label><span>{tr('AI model name')}</span>
              <input class="input" value={draft.model} maxLength={128} spellcheck={false} disabled={working} placeholder="model-name"
                onInput={e => patch({ model: e.currentTarget.value })} aria-label={tr('AI model name')} />
            </label>
            <label><span>{tr('Model display name')}</span>
              <input class="input" value={draft.displayName} maxLength={64} spellcheck={false} disabled={working} placeholder={draft.model || tr('Defaults to the model ID')}
                onInput={e => patch({ displayName: e.currentTarget.value })} aria-label={tr('Model display name')} />
              <small>{tr('Shown in the model list. Left empty, the model ID is shown.')} {draft.displayName.length}/64</small>
            </label>
            <label class="ai-set-key"><span>{tr('AI API Key')}</span>
              <input class="input ai-key-input" type="password" autoComplete="new-password" autoCapitalize="off" spellcheck={false}
                data-secret="ai-api-key" value={apiKey} disabled={working}
                placeholder={hasStoredKey ? tr('A saved key exists; leave empty to keep it') : tr('API Key (optional for a local server)')}
                onInput={e => { setApiKey(e.currentTarget.value); setSaved(false); setTestState('idle'); setTestDetail(''); }}
                aria-label={tr('AI API Key')} />
              <small>{tr('The key is hidden and cannot be displayed after entry. Leave empty to keep using the saved key; enter a new value to replace it.')}</small>
              <small>{backendText}{status.stored ? ` · ${tr('a saved key exists')}` : ''}</small>
            </label>
          </div>

          <label class="ai-set-check">
            <input type="checkbox" checked={draft.rememberKey} disabled={!status.persistent || working}
              onChange={e => patch({ rememberKey: e.currentTarget.checked })} />
            <span><b>{tr('Remember API Key on this device')}</b><small>{status.persistent
              ? tr('Stored separately from ordinary settings with OS-user protection. Uncheck and save to remove it.')
              : tr('Not available here. The key stays in page memory until refresh; it is never written to localStorage.')}</small></span>
          </label>

          <div class="ai-set-group">
            <h3>{tr('Advanced configuration')}</h3>

            <div class="ai-set-row">
              <span>{tr('Context window (tokens)')}</span>
              <div class="ai-set-preset-line">
                <label><b>{tr('Input')}</b>
                  <input class="input" type="number" min={AI_LIMITS.contextInput.min} max={AI_LIMITS.contextInput.max} step={1000}
                    value={draft.contextWindowInput || ''} placeholder={tr('Leave empty for the default')} disabled={working}
                    onInput={e => patch({ contextWindowInput: Number(e.currentTarget.value) })} aria-label={tr('Context input window')} />
                </label>
                <div class="ai-set-presets">
                  {CONTEXT_INPUT_PRESETS.map(v => <button type="button" key={v} class={'ai-preset' + (draft.contextWindowInput === v ? ' on' : '')} disabled={working} onClick={() => patch({ contextWindowInput: v })}>{v >= 1000000 ? '1M' : `${v / 1000}k`}</button>)}
                </div>
              </div>
              <div class="ai-set-preset-line">
                <label><b>{tr('Output')}</b>
                  <input class="input" type="number" min={AI_LIMITS.responseTokens.min} max={AI_LIMITS.responseTokens.max} step={64}
                    value={draft.maxResponseTokens || ''} placeholder={tr('Leave empty for the default')} disabled={working}
                    onInput={e => patch({ maxResponseTokens: Number(e.currentTarget.value) })} aria-label={tr('Response token limit')} />
                </label>
                <div class="ai-set-presets">
                  {RESPONSE_TOKEN_PRESETS.map(v => <button type="button" key={v} class={'ai-preset' + (draft.maxResponseTokens === v ? ' on' : '')} disabled={working} onClick={() => patch({ maxResponseTokens: v })}>{v >= 1000 ? `${Math.round(v / 1000)}k` : String(v)}</button>)}
                </div>
              </div>
              <small class="muted">{tr('Input trims the history sent to the model; output is the response limit for chat, skills and connection tests. Reasoning models may consume part of the output budget before visible content.')}</small>
            </div>

            <label class="ai-set-row"><span>{tr('Tool call rounds')}</span>
              <input class="input ai-set-number" type="number" min={AI_LIMITS.toolRounds.min} max={AI_LIMITS.toolRounds.max} step={1}
                value={draft.toolCallRounds || ''} disabled={working}
                onInput={e => patch({ toolCallRounds: Number(e.currentTarget.value) })} aria-label={tr('Tool call rounds')} />
              <small class="muted">{tr('How many tool calls one answer may chain. Higher values allow longer analyses but cost more tokens.')}</small>
            </label>

            <div class="ai-set-row"><span>{tr('Image input')}</span>
              <div class="ai-set-inline">
                <label class="ai-set-radio"><input type="radio" name="ai-image-input" checked={draft.supportsImages} disabled={working} onChange={() => patch({ supportsImages: true })} />{tr('Supported')}</label>
                <label class="ai-set-radio"><input type="radio" name="ai-image-input" checked={!draft.supportsImages} disabled={working} onChange={() => patch({ supportsImages: false })} />{tr('Not supported')}</label>
              </div>
              <small class="muted">{tr('Describes the model capability. This chat currently sends text only.')}</small>
            </div>

            <label class="ai-set-row"><span>{tr('Reasoning mode')}</span>
              <select class="input" value={draft.reasoningEffort} disabled={working} onChange={e => patch({ reasoningEffort: e.currentTarget.value as ReasoningEffort })} aria-label={tr('Reasoning mode')}>
                {REASONING_EFFORTS.map(v => <option value={v} key={v}>{v === 'default' ? tr('Default (do not send reasoning_effort)') : tr(REASONING_EFFORT_LABELS[v])}</option>)}
              </select>
              <small class="muted">{tr('Sent as reasoning_effort only when not default. The chat toolbar can switch the effort for the current conversation.')}</small>
            </label>

            <div class="ai-set-row"><span>{tr('Sampling parameters')}</span>
              <div class="ai-set-sampling">
                <label><b>Temperature</b>
                  <input class="input" type="number" min={AI_LIMITS.temperature.min} max={AI_LIMITS.temperature.max} step={0.1}
                    value={draft.temperature ?? ''} placeholder={tr('Empty: service default')} disabled={working}
                    onInput={e => patch({ temperature: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })} />
                </label>
                <label><b>Top P</b>
                  <input class="input" type="number" min={AI_LIMITS.topP.min} max={AI_LIMITS.topP.max} step={0.05}
                    value={draft.topP ?? ''} placeholder={tr('Empty: service default')} disabled={working}
                    onInput={e => patch({ topP: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })} />
                </label>
                <label><b>Top K</b>
                  <input class="input" type="number" min={AI_LIMITS.topK.min} max={AI_LIMITS.topK.max} step={1}
                    value={draft.topK ?? ''} placeholder={tr('Empty: service default')} disabled={working}
                    onInput={e => patch({ topK: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })} />
                </label>
              </div>
            </div>
          </div>

          <div class="ai-set-group">
            <h3>{tr('Tool permissions')}</h3>
            <label class="ai-set-check">
              <input type="checkbox" checked={draft.toolPermissions.enabled} disabled={working}
                onChange={e => patch({ toolPermissions: { ...draft.toolPermissions, enabled: e.currentTarget.checked } })} />
              <span><b>{tr('Allow the AI to run local tools')}</b><small>{tr('Read-only queries run automatically; simulations, circuit edits, file reads and saving ask first. Calls and results appear in MCP history.')}</small></span>
            </label>
            <div class="ai-set-perms">
              {TOOL_CATEGORIES.map(category => (
                <div class="ai-set-perm" key={category}>
                  <span>{tr(TOOL_CATEGORY_LABELS[category])}</span>
                  <select class="input" value={draft.toolPermissions[category]} disabled={working}
                    aria-label={tr(TOOL_CATEGORY_LABELS[category])}
                    onChange={e => patch({ toolPermissions: { ...draft.toolPermissions, [category]: e.currentTarget.value as ToolAccess } })}>
                    {category !== 'files' && category !== 'write' && <option value="auto">{tr('Run automatically')}</option>}
                    <option value="confirm">{tr('Ask every time')}</option>
                    <option value="off">{tr('Disabled')}</option>
                  </select>
                </div>
              ))}
            </div>
          </div>

          <label class="ai-set-prompt"><span>{tr('Additional model-change instructions')}</span>
            <textarea class="input" rows={6} maxLength={AI_INSTRUCTIONS_MAX} value={draft.instructions} disabled={working}
              onInput={e => patch({ instructions: e.currentTarget.value })} aria-label={tr('Additional model-change instructions')} />
            <small>{tr('Applied to every suggestion request. The fixed JSON format, parameter whitelist and value validation cannot be overridden.')} {draft.instructions.length}/{AI_INSTRUCTIONS_MAX}</small>
          </label>

          <div class="ai-set-actions">
            <button type="button" class="btn2 sm" disabled={working} onClick={() => patch({ instructions: defaultAiInstructions() })}>{tr('Restore default instructions')}</button>
            {status.stored && <button type="button" class="btn2 sm danger" disabled={working} onClick={() => void clearKey()}>{tr('Remove saved API Key')}</button>}
          </div>
          <p class="wiz-p muted">{tr('Model-change suggestions send only the current request, a short model description and editable parameter definitions, not circuits or complete SPICE files. AI chat sends the optional limited circuit summary and recent conversation. The API Key stays in the Authorization header and is never placed in the request body.')}</p>
          {(saved || testState !== 'idle' || testStopped) && (
            <div ref={statusRef} class={'ai-conn-state ' + testState} role={testState === 'error' ? 'alert' : 'status'} data-testid="ai-connection-status">
              <span class="ai-conn-dot" aria-hidden="true" />
              <div>
                <b>{testState === 'testing'
                  ? tr('Testing AI connection…')
                  : testState === 'success'
                    ? tr('AI connection successful')
                    : testState === 'error'
                      ? tr('AI connection test failed')
                      : saved ? tr('AI service settings saved.') : testStopped ? tr('Connection test stopped') : tr('Connection test')}</b>
                {testDetail && <span>{testDetail}</span>}
                {saved && <small>{tr('Service URL, model and preferences saved; API key storage follows the remember option above.')}</small>}
              </div>
            </div>
          )}
          {!!errors.length && <div class="error" role="alert">{errors.join('\n')}</div>}
        </div>
        <div class="dlg-f ai-set-footer">
          <span class="grow" />
          <button class="btn2" disabled={working} onClick={() => void testConnection()} data-testid="test-ai-connection">
            {testing ? tr('Testing…') : tr('Test connection')}
          </button>
          <button class="btn2" disabled={busy} onClick={() => { if (testing) testAbort.current?.abort(); else closeAiServiceSettings(); }}>
            {testing ? tr('Stop test') : testState === 'success' || saved ? tr('Close') : tr('Cancel')}
          </button>
          <button class="btn2 pri" data-primary disabled={working} onClick={() => void save()}>{busy ? tr('Saving…') : saved ? tr('Save again') : tr('Save settings')}</button>
        </div>
      </div>
    </div>
  );
}

/** 打开 AI 服务设置：优先放进独立窗口，避免长表单在主窗口里遮挡画布和 AI 面板。 */
export function openAiServiceSettings() {
  if (popOut('aiSettings') !== null) return;
  // 浏览器拦截弹窗时才回退到主窗口模态；记录底层向导/助手，关闭后恢复。
  if (dialog.value !== 'aiSettings') aiSettingsReturn.value = dialog.value;
  openDialog('aiSettings');
}
export function closeAiServiceSettings() {
  // 独立窗口直接关闭，pagehide 会清理 popouts 状态。
  const out = aiSettingsOut.peek();
  if (out) { out.win.close(); return; }
  const back = aiSettingsReturn.value;
  aiSettingsReturn.value = null;
  openDialog(back);
}
