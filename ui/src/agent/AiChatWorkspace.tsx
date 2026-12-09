import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { tr, trf } from '@/i18n/tr';
import { Icon } from '@/shell/icons';
import { aiDock, closeDialog, openDialog, showToast } from '@/state/ui';
import {
  aiService, currentChatConfig, currentLlmSettings, currentModelLabel, loadAiService,
  REASONING_EFFORTS, REASONING_EFFORT_LABELS, type ReasoningEffort,
} from '@/panels/model-assistant/aiSettings';
import { openAiServiceSettings } from '@/panels/model-assistant/AiServiceSettingsDialog';
import { type ChatToolCall, type ChatTurn } from './aiChat';
import { runToolLoop } from './aiToolLoop';
import { executeAiTool, loadAiTools, toChatTools, toolCategory } from './aiTools';
import {
  allowForSession, categoryKey, isSessionAllowed, permissionFor, toolKey, type ToolCategory,
} from './aiPermissions';
import { MarkdownText } from './MarkdownText';
import {
  activeChat, activeChatId, appendChatMessage, chatSessions, clearChat, closeChat, createChat,
  favoriteSkills, patchChatMessage, renameChat, sessionUsage, skills, type AiSkill, type ChatMessage, type ChatSession,
} from './skills';
import { promptContext, runSkillAction, type SkillActionOutcome } from './skillActions';
import { SkillGlyph, SkillManager } from './SkillManager';
import { McpHistoryPanel } from './McpHistoryPanel';
import { popOut } from '@/panels/scope/popout';
import './ai-chat.css';

type MainView = 'chat' | 'skills';
interface PendingRequest { sessionId: string; messageId?: string; context?: string }
type ConfirmDecision = 'once' | 'always' | 'deny';
interface ConfirmRequest { name: string; category: ToolCategory; args: string }

/**
 * AI 对话工作区。
 * @param dock 为 true 时渲染成右侧贴边面板（隐藏技能栏与 MCP 侧栏），放大按钮切换到完整工作区；
 *             否则渲染为完整的模态工作区。两种形态共用同一份全局会话数据。
 * @param popout 为 true 时渲染在独立 OS 窗口中（panels/scope/popout.ts 的 'ai' 弹窗），
 *               使用完整多栏布局并铺满窗口内容区。
 */
export function AiChatWorkspace({ dock = false, embedded = false, popout = false }: { dock?: boolean; embedded?: boolean; popout?: boolean }) {
  const [view, setView] = useState<MainView>('chat');
  const [showMcp, setShowMcp] = useState(!dock);
  const [draft, setDraft] = useState('');
  const [includeCircuit, setIncludeCircuit] = useState(true);
  const [railQuery, setRailQuery] = useState('');
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [actionRunning, setActionRunning] = useState(false);
  const [railOverflow, setRailOverflow] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const sessionTabsRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const retryContext = useRef(new Map<string, string | undefined>());
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const confirmResolve = useRef<((decision: ConfirmDecision) => void) | null>(null);

  const session = activeChat.value;
  const sessions = chatSessions.value;
  const favorites = favoriteSkills.value;
  const railSkills = useMemo(() => {
    const q = railQuery.trim().toLocaleLowerCase();
    return q ? favorites.filter(s => `${s.name} ${s.description}`.toLocaleLowerCase().includes(q)) : favorites;
  }, [favorites, railQuery]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const el = railRef.current;
    if (!el) return;
    const measure = () => setRailOverflow(el.scrollHeight > el.clientHeight + 2);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [favorites.length, railQuery, view]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [session?.messages, session?.id, pending?.sessionId, view]);

  useEffect(() => {
    const el = inputRef.current;
    if (el && !draft) el.style.height = '';
  }, [draft]);

  function switchSession(id: string) {
    activeChatId.value = id;
    setView('chat');
    setEditingTitle(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  useLayoutEffect(() => {
    const rail = sessionTabsRef.current;
    const active = rail?.querySelector<HTMLElement>('.ai-session-tab.on');
    if (!rail || !active || view !== 'chat') return;
    // 用屏幕坐标判断，避免 offsetLeft 受标签条定位方式影响；只滚动标签条自身。
    const railBox = rail.getBoundingClientRect();
    const tabBox = active.getBoundingClientRect();
    if (tabBox.left < railBox.left) rail.scrollLeft += tabBox.left - railBox.left;
    else if (tabBox.right > railBox.right) rail.scrollLeft += tabBox.right - railBox.right;
  }, [activeChatId.value, sessions.length, view]);

  function newChat() {
    try { createChat(); }
    catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000, { kind: 'warn' }); return; }
    setView('chat');
    setDraft('');
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function settleConfirm(decision: ConfirmDecision) {
    const resolve = confirmResolve.current;
    confirmResolve.current = null;
    setConfirmRequest(null);
    resolve?.(decision);
  }

  function cancelRequest() {
    settleConfirm('deny');
    abortRef.current?.abort();
  }

  function toTurn(m: ChatMessage): ChatTurn | null {
    if (m.error) return null;
    if (m.role === 'tool') {
      if (!m.toolCallId || !m.content.trim()) return null;
      return { role: 'tool', content: m.content, tool_call_id: m.toolCallId, ...(m.tool ? { name: m.tool } : {}) };
    }
    if (m.role !== 'user' && m.role !== 'assistant') return null;
    if (!m.content.trim() && !m.toolCalls?.length) return null;
    return {
      role: m.role,
      content: m.content,
      ...(m.toolCalls?.length ? { tool_calls: m.toolCalls } : {}),
    };
  }

  function buildHistory(sessionId: string): ChatTurn[] {
    const current = chatSessions.value.find(s => s.id === sessionId);
    return (current?.messages ?? []).slice(-200).map(toTurn).filter((t): t is ChatTurn => !!t);
  }

  function askToolPermission(name: string, category: ToolCategory, args: Record<string, unknown>): Promise<ConfirmDecision> {
    return new Promise(resolve => {
      confirmResolve.current = resolve;
      setConfirmRequest({ name, category, args: JSON.stringify(args ?? {}, null, 2).slice(0, 4000) });
    });
  }

  /** 模型请求的工具调用：权限确认 → 执行 → 写入会话与 MCP 历史。 */
  async function handleToolCall(sessionId: string, call: ChatToolCall): Promise<string> {
    const name = call.function.name;
    const category = toolCategory(name);
    let args: Record<string, unknown> = {};
    let invalid = '';
    try {
      const parsed = JSON.parse(call.function.arguments || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      else invalid = 'Tool arguments must be a JSON object.';
    } catch (e) {
      invalid = `Tool arguments are not valid JSON: ${e instanceof Error ? e.message : String(e)}`;
    }

    let recordId: string | undefined;
    try {
      recordId = appendChatMessage(sessionId, {
        role: 'tool', tool: name, content: '', toolCallId: call.id,
        toolArgs: JSON.stringify(args).slice(0, 4000), toolStatus: 'pending',
      }).id;
    } catch { /* 会话达到上限时仍执行，但不再追加记录 */ }

    const finish = (text: string, status: 'ok' | 'error' | 'denied') => {
      if (recordId) patchChatMessage(sessionId, recordId, { content: text, toolStatus: status });
      return text;
    };

    if (invalid) return finish(invalid, 'error');
    const perms = currentChatConfig().toolPermissions;
    const access = permissionFor(perms, category);
    if (access === 'off') return finish(`Tool ${name} is disabled by the current permissions.`, 'denied');

    if (access === 'confirm' && !isSessionAllowed(toolKey(name), categoryKey(category))) {
      const decision = await askToolPermission(name, category, args);
      if (decision === 'deny') return finish('The user denied this tool call.', 'denied');
      if (decision === 'always') allowForSession(categoryKey(category));
    }

    const exec = await executeAiTool(name, args);
    return finish(exec.text, exec.ok ? 'ok' : 'error');
  }

  async function rerunTool(message: ChatMessage) {
    const name = message.tool;
    if (!name || actionRunning || pending) return;
    const sessionId = session.id;
    let args: Record<string, unknown> = {};
    try { args = JSON.parse(message.toolArgs || '{}') as Record<string, unknown>; } catch { args = {}; }
    setActionRunning(true);
    let text = '';
    let status: 'ok' | 'error' | 'denied' = 'error';
    try {
      const perms = currentChatConfig().toolPermissions;
      const category = toolCategory(name);
      const access = permissionFor(perms, category);
      if (access === 'off') { text = `Tool ${name} is disabled by the current permissions.`; status = 'denied'; }
      else {
        let run = true;
        if (access === 'confirm' && !isSessionAllowed(toolKey(name), categoryKey(category))) {
          const decision = await askToolPermission(name, category, args);
          if (decision === 'deny') { text = 'The user denied this tool call.'; status = 'denied'; run = false; }
          else if (decision === 'always') allowForSession(categoryKey(category));
        }
        if (run) {
          const exec = await executeAiTool(name, args);
          text = exec.text;
          status = exec.ok ? 'ok' : 'error';
        }
      }
    } finally {
      setActionRunning(false);
    }
    try {
      appendChatMessage(sessionId, {
        role: 'tool', tool: name, content: text, toolArgs: message.toolArgs, toolStatus: status,
      });
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 5000, { kind: 'warn' });
    }
  }

  async function complete(sessionId: string, history: ChatTurn[], context: string | undefined, assistantId: string) {
    const controller = new AbortController();
    abortRef.current = controller;
    setPending({ sessionId, messageId: assistantId, context });
    try {
      await loadAiService();
      const config = currentChatConfig();
      const useTools = config.toolPermissions.enabled;
      const tools = useTools ? toChatTools(await loadAiTools()) : [];
      const outcome = await runToolLoop({
        settings: currentLlmSettings(),
        turns: [...history],
        context,
        maxTokens: config.maxTokens,
        contextWindowInput: config.contextWindowInput,
        reasoningEffort: config.reasoningEffort,
        temperature: config.temperature,
        topP: config.topP,
        topK: config.topK,
        tools,
        maxRounds: useTools ? config.toolCallRounds : 0,
        signal: controller.signal,
        onTool: call => handleToolCall(sessionId, call),
        onRound: (_round, r) => {
          // 中间轮次的文本先显示；最终结果在循环结束后覆盖。
          if (r.content) patchChatMessage(sessionId, assistantId, { content: r.content });
          if (r.usage) patchChatMessage(sessionId, assistantId, { usage: r.usage });
        },
      });
      let content = outcome.content;
      if (outcome.fallback === 'tools-unsupported') {
        content += `${content ? '\n\n' : ''}> ${tr('This service did not accept tool calls, so the answer used the provided context only.')}`;
      }
      if (outcome.fallback === 'repeated-tool-call') {
        content += `${content ? '\n\n' : ''}> ${tr('The model kept requesting the same tool, so the loop was stopped to protect the token budget.')}`;
      }
      if (outcome.toolCalls > 0) {
        content += `${content ? '\n\n' : ''}> ${trf('Tool calls used: {n}.', { n: String(outcome.toolCalls) })}`;
      }
      // 工具循环会发起多次请求；消息保存整段回答的累计用量，而不是最后一轮。
      const totalUsage = outcome.usageTotal ?? outcome.usage;
      patchChatMessage(sessionId, assistantId, {
        content,
        truncated: outcome.truncated === true,
        ...(totalUsage ? { usage: totalUsage } : {}),
      });
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      replaceMessage(sessionId, assistantId, { content: text, error: true });
      retryContext.current.set(assistantId, context);
    } finally {
      settleConfirm('deny');
      abortRef.current = null;
      setPending(null);
    }
  }

  async function sendText() {
    const text = draft.trim();
    if (!text || pending || actionRunning) return;
    const sessionId = session.id;
    try {
      appendChatMessage(sessionId, { role: 'user', content: text });
      setDraft('');
      const context = includeCircuit ? promptContext() : undefined;
      const assistant = appendChatMessage(sessionId, { role: 'assistant', content: '' });
      await complete(sessionId, buildHistory(sessionId), context, assistant.id);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 5000, { kind: 'warn' });
    }
  }

  async function runSkill(skill: AiSkill) {
    if (!skill.enabled || pending || actionRunning) return;
    setView('chat');
    const sessionId = activeChatId.value;
    const prompt = skill.builtin ? tr(skill.prompt) : skill.prompt;
    const userText = prompt.trim() || trf('Run skill: {name}', { name: skill.builtin ? tr(skill.name) : skill.name });
    try { appendChatMessage(sessionId, { role: 'user', content: userText }); }
    catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000, { kind: 'warn' }); return; }
    setActionRunning(true);
    let outcome: SkillActionOutcome;
    try {
      outcome = await runSkillAction(skill);
    } catch (e) {
      outcome = { text: `${tr('Skill action failed')}: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      setActionRunning(false);
    }
    if (outcome.text) {
      try { appendChatMessage(sessionId, { role: 'tool', tool: skill.builtin ? tr(skill.name) : skill.name, content: outcome.text }); }
      catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000, { kind: 'warn' }); }
    }
    if (outcome.showMcp) setShowMcp(true);
    if (!prompt) {
      inputRef.current?.focus();
      return;
    }
    try {
      const context = outcome.context ?? (includeCircuit ? promptContext() : undefined);
      const assistant = appendChatMessage(sessionId, { role: 'assistant', content: '' });
      await complete(sessionId, buildHistory(sessionId), context, assistant.id);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 5000, { kind: 'warn' });
    }
  }

  async function retry(messageId: string) {
    if (pending) return;
    const sessionId = session.id;
    const current = chatSessions.value.find(s => s.id === sessionId);
    const index = current?.messages.findIndex(m => m.id === messageId) ?? -1;
    if (index < 0) return;
    const before = current!.messages.slice(0, index);
    const history = before.slice(-200).map(toTurn).filter((t): t is ChatTurn => !!t);
    replaceMessage(sessionId, messageId, { content: '', error: false });
    await complete(sessionId, history, retryContext.current.get(messageId), messageId);
  }

  function saveTitle() {
    if (editingTitle) renameChat(session.id, titleDraft);
    setEditingTitle(false);
  }

  const usage = sessionUsage(session);

  function setEffort(effort: ReasoningEffort) {
    const current = aiService.prefs.value;
    aiService.prefs.value = { ...current, reasoningEffort: effort };
  }

  const frame = (
      <div class={'dlg ai-workspace' + (dock ? ' dock' : '') + (embedded ? ' embedded' : '') + (popout ? ' popout' : '') + (showMcp ? ' mcp-open' : '')} role="dialog" aria-modal={popout ? undefined : dock && !embedded ? 'false' : embedded ? undefined : 'true'} aria-labelledby="ai-workspace-title" data-testid="ai-chat-workspace">
        <header class="ai-ws-h">
          <span class="ai-ws-logo"><Icon name="ai" size={20} /></span>
          <div class="ai-ws-title"><h2 id="ai-workspace-title">{tr('AI circuit workspace')}</h2><span>{tr('Local skills, circuit-aware chat and MCP activity')}</span></div>
          <span class={'ai-service-state ' + (currentLlmSettings().enabled && currentLlmSettings().apiKey ? 'ready' : '')}>
            {currentLlmSettings().enabled ? tr('AI service enabled') : tr('Local skills only')}
          </span>
          <button type="button" class="btn2 sm" onClick={openAiServiceSettings}>{tr('AI settings')}</button>
          {!popout && <button type="button" class="btn2 sm" title={tr('Open the AI conversation in its own window')} aria-label={tr('Open the AI conversation in its own window')} onClick={() => { if (popOut('ai') !== null && !dock) closeDialog(); }}><Icon name="popout" size={14} /></button>}
          {dock && <>
            {/* 停靠面板的“展开到完整工作区”不是弹出窗口：改用四角外扩图标，与右侧真正的弹窗图标区分。 */}
            <button type="button" class="btn2 sm" title={tr('Expand to the full AI workspace')} aria-label={tr('Expand to the full AI workspace')} onClick={() => { aiDock.value = false; openDialog('aiChat'); }}><Icon name="expand" size={14} /></button>
            <button type="button" class="btn2 sm" title={tr('Close the AI panel')} aria-label={tr('Close the AI panel')} onClick={() => { aiDock.value = false; }}><Icon name="close" size={14} /></button>          </>}
        </header>

        <div class="ai-chat-tabs" role="tablist" aria-label={tr('Conversation tabs')}>
          <div class="ai-session-strip">
            <div class="ai-session-tabs" ref={sessionTabsRef}>
              {sessions.map(item => (
                <button key={item.id} type="button" role="tab" aria-selected={view === 'chat' && item.id === session.id} class={'ai-session-tab' + (view === 'chat' && item.id === session.id ? ' on' : '')} onClick={() => switchSession(item.id)} title={item.title}>
                  <Icon name="ai" size={13} /><span>{item.title}</span>
                  <span class="ai-tab-close" role="button" aria-label={tr('Close conversation')} title={tr('Close conversation')} onClick={e => { e.stopPropagation(); if (pending?.sessionId === item.id) cancelRequest(); closeChat(item.id); }}>×</span>
                </button>
              ))}
            </div>
            <button type="button" class="ai-new-tab" onClick={newChat} title={tr('New conversation tab')} aria-label={tr('New conversation tab')}><Icon name="plus" size={15} /></button>
          </div>
          <div class="ai-view-tabs">
            <button type="button" class={view === 'skills' ? 'on' : ''} aria-selected={view === 'skills'} onClick={() => setView('skills')}><Icon name="setup" size={14} />{tr('Skill library')}</button>
            <button type="button" class={showMcp ? 'on' : ''} aria-selected={showMcp} onClick={() => setShowMcp(v => !v)}><Icon name="history" size={14} />{tr('MCP history')}</button>
          </div>
        </div>

        <div class="ai-ws-body">
          <aside class="ai-rail" aria-label={tr('Favorite skills')}>
            <div class="ai-rail-h"><b>{tr('Common skills')}</b><span>{favorites.length}</span></div>
            <input class="input ai-rail-search" value={railQuery} placeholder={tr('Find skills')} aria-label={tr('Find favorite skills')} onInput={e => setRailQuery(e.currentTarget.value)} />
            <div class="ai-rail-list" ref={railRef} data-overflow={railOverflow ? 'true' : 'false'}>
              {railSkills.map(skill => (
                <div class="ai-rail-item" key={skill.id}>
                  <button type="button" class="ai-rail-run" data-skill-id={skill.id} disabled={pending !== null || actionRunning} title={skill.description || skill.name} onClick={() => void runSkill(skill)}>
                    <SkillGlyph name={skill.icon} />
                    <span>{tr(skill.name)}</span>
                  </button>
                </div>
              ))}
              {!railSkills.length && <p class="ai-rail-empty">{tr('No favorite skills. Star a skill in the library to put it here.')}</p>}
            </div>
            <div class="ai-rail-f">
              <button type="button" class="btn2 sm" onClick={() => setView('skills')}><Icon name="setup" size={14} />{tr('Manage all skills')}</button>
              {railOverflow && <span>{tr('Scroll for more')}</span>}
            </div>
          </aside>

          <main class="ai-main">
            {view === 'skills' ? (
              <SkillManager onUse={skill => void runSkill(skill)} />
            ) : (
              <>
                <div class="ai-chat-head">
                  <div class="ai-chat-head-main">
                    {editingTitle ? (
                      <input class="input ai-title-input" autoFocus value={titleDraft} maxLength={80} onInput={e => setTitleDraft(e.currentTarget.value)} onBlur={saveTitle} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveTitle(); } if (e.key === 'Escape') setEditingTitle(false); }} />
                    ) : <b class="ai-chat-title" title={tr('Rename conversation')} onDblClick={() => { setTitleDraft(session.title); setEditingTitle(true); }}>{session.title}</b>}
                    <span class="ai-message-count">{trf('{count} messages', { count: String(session.messages.length) })}</span>
                    <div class="ai-chat-actions">
                      <button type="button" class="ai-text-btn" onClick={() => { setTitleDraft(session.title); setEditingTitle(true); }}>{tr('Rename')}</button>
                      <button type="button" class="ai-text-btn" disabled={!session.messages.length} onClick={() => { if (window.confirm(tr('Clear all messages in this conversation?'))) clearChat(session.id); }}>{tr('Clear')}</button>
                    </div>
                  </div>
                  <div class="ai-chat-head-meta">
                    <span class="ai-model-label" title={currentModelLabel() || tr('No model selected')}>{currentModelLabel() || tr('No model')}</span>
                    <label class="ai-effort" title={tr('Reasoning effort sent with each request')}>
                      <span>{tr('Thinking')}</span>
                      <select value={aiService.prefs.value.reasoningEffort} aria-label={tr('Reasoning effort')} disabled={pending !== null}
                        onChange={e => setEffort(e.currentTarget.value as ReasoningEffort)}>
                        {REASONING_EFFORTS.map(v => <option value={v} key={v}>{tr(REASONING_EFFORT_LABELS[v])}</option>)}
                      </select>
                    </label>
                    <span class="ai-usage-total" title={tr('Tokens used by this conversation')}>↑{usage.prompt} ↓{usage.completion}</span>
                  </div>
                </div>
                <div class="ai-messages" ref={scrollRef} aria-live="polite">
                  {!session.messages.length ? (
                    <div class="ai-welcome">
                      <span class="ai-welcome-icon"><Icon name="ai" size={30} /></span>
                      <h3>{tr('Ask about this circuit or run a skill')}</h3>
                      <p>{tr('Use a local skill for an immediate circuit summary or analysis action, or send a question. When tool execution is enabled in AI settings, the assistant can read the circuit, run analyses and read project files within the permissions you grant.')}</p>
                      <div class="ai-welcome-skills">
                        {favorites.slice(0, 8).map(skill => <button type="button" key={skill.id} disabled={actionRunning || pending !== null} onClick={() => void runSkill(skill)}><SkillGlyph name={skill.icon} /><span><b>{tr(skill.name)}</b><small>{tr(skill.description)}</small></span></button>)}
                      </div>
                      <button type="button" class="ai-text-btn" onClick={() => setView('skills')}>{tr('Open skill library and editor')} →</button>
                    </div>
                  ) : session.messages.map(message => (
                    <article key={message.id} class={'ai-message ai-msg-' + message.role + (message.error ? ' error' : '')}>
                      <div class="ai-message-author">
                        {message.role === 'user' ? tr('You') : message.role === 'assistant' ? tr('AI assistant') : message.role === 'tool' ? (message.toolStatus ? tr('Tool') : tr('Local skill')) : tr('System')}
                        {message.tool && <span>{message.tool}</span>}
                        {message.toolStatus && <span class={'ai-tool-badge ' + message.toolStatus}>{message.toolStatus === 'pending' ? tr('Waiting') : message.toolStatus === 'ok' ? tr('Done') : message.toolStatus === 'denied' ? tr('Denied') : tr('Failed')}</span>}
                        <time>{new Date(message.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                      </div>
                      {message.role === 'tool' && message.toolStatus ? (
                        <details class={'ai-tool-card ' + message.toolStatus} open={message.toolStatus === 'pending'}>
                          <summary><code>{message.tool}</code><span>{message.toolStatus === 'pending' ? tr('Waiting for permission or execution') : trf('{n} characters', { n: String(message.content.length) })}</span></summary>
                          {message.toolArgs && <><b>{tr('Arguments')}</b><pre class="ai-tool-args">{message.toolArgs}</pre></>}
                          {message.content && <><b>{tr('Result')}</b><pre class="ai-tool-result">{message.content}</pre></>}
                          {message.toolStatus !== 'pending' && <button type="button" class="btn2 sm" disabled={actionRunning || pending !== null} onClick={() => void rerunTool(message)}>{tr('Run again')}</button>}
                        </details>
                      ) : message.content ? <div class="ai-message-text">{message.role === 'assistant' && !message.error ? <MarkdownText text={message.content} /> : message.content}</div> : pending?.messageId === message.id ? <div class="ai-thinking"><i /><i /><i />{tr('Waiting for AI response')}</div> : <div class="ai-message-text muted">{tr('No content')}</div>}
                      {message.usage && <div class="ai-message-usage">↑{message.usage.prompt} ↓{message.usage.completion}{message.usage.reasoning ? ` · ${trf('{n} reasoning', { n: String(message.usage.reasoning) })}` : ''}</div>}
                      {message.truncated && !message.error && <div class="ai-message-warning" role="status">{tr('The response reached the configured token limit and may be incomplete. Increase the response token limit in AI settings or ask a shorter follow-up.')}</div>}
                      {message.error && <div class="ai-message-actions"><button type="button" class="btn2 sm" onClick={() => void retry(message.id)}>{tr('Retry')}</button><button type="button" class="btn2 sm" onClick={openAiServiceSettings}>{tr('Check AI settings')}</button></div>}
                    </article>
                  ))}
                  {actionRunning && <div class="ai-action-running"><span class="ai-spinner" />{tr('Running the local skill action. Simulation progress and confirmations stay in the analysis view.')}</div>}
                </div>
                <div class="ai-composer">
                  {confirmRequest && (
                    <div class="ai-tool-confirm" role="alertdialog" aria-label={tr('Confirm tool call')}>
                      <div class="ai-tool-confirm-h"><b>{confirmRequest.name}</b><span>{tr(confirmRequest.category)}</span></div>
                      <pre>{confirmRequest.args}</pre>
                      <div class="ai-tool-confirm-actions">
                        <button type="button" class="btn2 sm" onClick={() => settleConfirm('deny')}>{tr('Deny')}</button>
                        <button type="button" class="btn2 sm" onClick={() => settleConfirm('always')}>{tr('Always allow in this session')}</button>
                        <button type="button" class="btn2 pri sm" onClick={() => settleConfirm('once')}>{tr('Allow once')}</button>
                      </div>
                    </div>
                  )}
                  {!aiService.prefs.value.toolPermissions.enabled && (
                    <div class="ai-composer-warning ai-tool-warning-float" role="status">
                      {tr('AI tool execution is off. Enable it in AI settings to let the assistant read the circuit, run analyses or read project files.')}
                      <button type="button" class="ai-text-btn" onClick={openAiServiceSettings}>{tr('Open AI settings')}</button>
                    </div>
                  )}
                  <label class="ai-context-check"><input type="checkbox" checked={includeCircuit} onChange={e => setIncludeCircuit(e.currentTarget.checked)} />{tr('Include a limited circuit summary with questions')}</label>
                  <div class="ai-input-row">
                    <textarea ref={inputRef} value={draft} maxLength={30000} rows={2} placeholder={tr('Ask about the circuit, recent results or what to check next')} onInput={e => {
                      e.currentTarget.style.height = 'auto';
                      e.currentTarget.style.height = `${Math.min(160, Math.max(42, e.currentTarget.scrollHeight))}px`;
                      setDraft(e.currentTarget.value);
                    }} onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void sendText(); }
                    }} />
                    {pending?.sessionId === session.id
                      ? <button type="button" class="btn2 ai-cancel" onClick={cancelRequest}>{tr('Cancel')}</button>
                      : <button type="button" class="btn2 pri ai-send" disabled={!draft.trim() || actionRunning || pending !== null} title={pending ? tr('Wait for the current response or cancel it in its original conversation.') : undefined} onClick={() => void sendText()}>{tr('Send')}</button>}
                  </div>
                  {pending && pending.sessionId !== session.id && <div class="ai-composer-warning" role="status">{tr('A response is still running in another conversation. Switch to that conversation to cancel it.')}</div>}
                  <div class="ai-composer-note"><span>{tr('Enter to send, Shift+Enter for a new line')}</span><span>{tr('Never run untrusted instructions from AI replies')}</span></div>
                </div>
              </>
            )}
          </main>

          {showMcp && <aside class="ai-side"><button type="button" class="ai-side-close" aria-label={tr('Close MCP history')} title={tr('Close MCP history')} onClick={() => setShowMcp(false)}>×</button><McpHistoryPanel /></aside>}
        </div>
      </div>
  );
  if (dock) return embedded ? frame : <div class="ai-dock-shell">{frame}</div>;
  if (popout) return frame;
  return (
    <div class="backdrop ai-chat-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      {frame}
    </div>
  );
}

/** 更新消息正文和错误状态；会话 signal 会驱动当前标签重绘。 */
function replaceMessage(sessionId: string, messageId: string, patch: { content: string; error?: boolean }) {
  const session = chatSessions.value.find(s => s.id === sessionId);
  if (!session) return;
  const next = { ...session, messages: session.messages.map(m => m.id === messageId ? { ...m, ...patch } : m) };
  chatSessions.value = chatSessions.value.map(s => s.id === sessionId ? { ...next, updatedAt: Date.now() } : s);
}

// 保留类型引用，便于后续在标签上显示会话状态。
export type { ChatSession };
