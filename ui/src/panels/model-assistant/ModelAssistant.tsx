// 本地模型助手对话框：自然语言找相似模型，确认差异后另存为独立用户零件。
// 所有目录扫描、参数解析和校验均在本机完成；不向 LLM 或其他外部服务发送数据。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { closeDialog, dialog, rememberPref, showToast } from '@/state/ui';
import { t } from '@/i18n';
import { trf } from '@/i18n/tr';
import {
  ensureAll, ensureKinds, loadCatalog, models, type Model,
} from '@/panels/library/catalog';
import { placementOf } from '@/panels/model/ModelDialog';
import { paramDefs, type ParamDef } from '@/panels/inspector/params';
import { hinted } from '@/panels/inspector/paramHints';
import { paramRefusal } from '@/engine/wasm';
import { removeUserItem, saveUserPart, userParts, loadUserLibrary, UserPartExistsError } from '@/editor/userlib';
import { searchAssistantModels, understandQuery, type ScoredModel } from './search';
import {
  buildDerivedPart, diffParams, parseChangeRequest, suggestedMpn, validateParameterChanges,
  type ParameterChange,
} from './derivative';
import { requestLlmSuggestions, type LlmSettings } from './llm';
import { assistantErrorText } from './errors';
/** 对话框当前步骤：search 为候选列表， edit 为参数差异和另存表单。 */
type Step = 'search' | 'edit';

/** 供库入口预填的查询；只影响下一次打开，不持久化用户的自然语言内容。 */
export const assistantQuery = signal('');

/** 非敏感 LLM 服务偏好；enabled 和 apiKey 明确不持久化，避免刷新后自动启用或泄露密钥。 */
const llmServicePrefs = signal({ baseUrl: '', model: '' });
rememberPref('modelAssistantLlmService', llmServicePrefs, value => {
  if (!value || typeof value !== 'object') return false;
  const v = value as { baseUrl?: unknown; model?: unknown };
  return (v.baseUrl === undefined || typeof v.baseUrl === 'string') && (v.model === undefined || typeof v.model === 'string');
});

/**
 * 打开助手并带入当前库搜索词。
 *
 * 背景/约束：只更新内存中的 assistantQuery 和共享 dialog signal，不访问网络、不持久化查询内容；
 * 面板仍在主窗口内渲染，标题栏可自由拖动，不使用额外的操作系统窗口。
 * 组件挂载后由用户点击“查找”才加载目录分片。
 *
 * @param query 预填的自然语言或 MPN，最长保留前 500 个字符；默认空字符串。
 * @returns 无返回值；调用完成后 assistantQuery 已更新且 dialog='assistant'。
 * @throws 不主动抛异常；非字符串输入调用 slice 时会按 JavaScript 类型规则抛出，调用方应传字符串。
 * @example
 * openModelAssistant('低功耗运放');
 */
export function openModelAssistant(query = '') {
  assistantQuery.value = query.slice(0, 500);
  dialog.value = 'assistant';
}

/**
 * 格式化参数表中的原值或差异值，避免长浮点噪声。
 *
 * 背景/约束：仅用于显示；极小/极大数值使用四位指数，其余最多保留 8 位小数，不参与保存或单位换算。
 *
 * @param value 未知参数值；null/undefined 显示“default”，数字按上述规则格式化，其他值转字符串。
 * @param unit 可选显示单位，例如 V、Hz；为空时不追加。
 * @returns 可直接放入表格文本的字符串。
 * @throws 不抛异常；Symbol 等特殊值转字符串时的行为遵循 String()。
 * @example
 * formatValue(0.000001, 'F'); // '1.0000e-6 F'
 */
function formatValue(value: unknown, unit?: string): string {
  if (value === null || value === undefined) return trf('default', {});
  if (typeof value === 'number') {
    const text = Math.abs(value) >= 1e6 || (Math.abs(value) > 0 && Math.abs(value) < 1e-3)
      ? value.toExponential(4) : String(Number(value.toFixed(8)));
    return `${text}${unit ? ` ${unit}` : ''}`;
  }
  return String(value);
}

/**
 * 将检索结果的内部警告代码转换为中文风险说明。
 *
 * 背景/约束：这些文案明确表达“未核验/未知”，不会把缺少数据说成兼容；未知代码原样返回，便于扩展。
 *
 * @param code search.ts 产生的稳定警告代码，例如 pins-unknown。
 * @returns 面向用户的风险句子；未识别代码返回 code 本身。
 * @throws 不抛异常。
 * @example
 * warningText('pins-unknown'); // 含“没有完整引脚数”的说明
 */
function warningText(code: string): string {
  if (code === 'specs-not-verified') return t('assistant.warningSpecs');
  if (code === 'pins-unknown') return t('assistant.warningPinsUnknown');
  if (code === 'pin-count-differs') return t('assistant.warningPinDiffers');
  if (code === 'catalog-issue') return t('assistant.warningIssue');
  if (code === 'encrypted-or-unusable-live') return t('assistant.warningEncrypted');
  return code;
}

/**
 * 模型助手主组件：管理查询、候选、参数草稿、校验错误和保存状态。
 *
 * @param props.popout 独立窗口的 Popout id；主窗口模态回退时省略。
 * 传入后取消和保存成功会调用 dockBack 关闭独立窗口；省略时沿用 closeDialog 关闭模态框。
 * @returns 可渲染的模型助手表单；搜索、参数编辑和保存逻辑在两种宿主中完全相同。
 * @example
 * <ModelAssistant />;                 // 主窗口模态回退
 * <ModelAssistant popout={3} />;      // 独立 OS 窗口
 */
export function ModelAssistant() {
  const [step, setStep] = useState<Step>('search');
  /** 面板相对居中位置的拖动偏移（像素）；只影响显示位置，不写偏好也不改布局尺寸。 */
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  /** 正在拖动时的起点快照；null 表示未拖动。用 ref 避免快速移动时读到过期的渲染状态。 */
  const dragFrom = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  /**
   * 开始拖动模型助手面板。
   *
   * 背景/约束：只响应鼠标左键（或触摸/笔的主按钮），把指针捕获到标题栏，使指针移出标题栏后
   * 仍持续收到移动事件；不阻止表单输入，因为事件只绑定在标题行。面板仍在主窗口内，不使用
   * 额外的操作系统窗口。
   *
   * @param e 标题栏上的 pointerdown 事件。
   * @returns 无返回值；成功时记录起点并捕获指针，非左键时不做任何事。
   * @throws 不抛异常；浏览器不支持指针捕获时拖动仍可进行，只是移出标题栏后会中断。
   * @example
   * <div onPointerDown={beginDrag} />
   */
  function beginDrag(e: PointerEvent) {
    if (e.button !== 0) return;
    dragFrom.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }

  /**
   * 根据指针位移更新面板位置。
   *
   * 背景/约束：偏移量相对面板初始居中位置累加，不做边界钳制，允许面板移出可视区后拖回；
   * 只有 beginDrag 记录过起点时才更新，避免普通移动事件误触发。
   *
   * @param e 标题栏上的 pointermove 事件。
   * @returns 无返回值；拖动中更新 offset，未拖动时忽略。
   * @throws 不抛异常。
   * @example
   * <div onPointerMove={moveDrag} />
   */
  function moveDrag(e: PointerEvent) {
    const from = dragFrom.current;
    if (!from) return;
    setOffset({ x: from.ox + e.clientX - from.x, y: from.oy + e.clientY - from.y });
  }

  /**
   * 结束拖动并释放指针捕获。
   *
   * 背景/约束：pointerup 与 pointercancel 共用，确保窗口失焦或触摸取消时不会残留拖动状态。
   * 保留当前 offset，面板停在用户放置的位置；关闭面板后偏移随组件卸载重置。
   *
   * @param e 标题栏上的 pointerup 或 pointercancel 事件。
   * @returns 无返回值；清空拖动起点并尽力释放指针捕获。
   * @throws 不抛异常；释放已失效的捕获由可选调用与浏览器自身容错处理。
   * @example
   * <div onPointerUp={endDrag} onPointerCancel={endDrag} />
   */
  function endDrag(e: PointerEvent) {
    if (!dragFrom.current) return;
    dragFrom.current = null;
    const el = e.currentTarget as HTMLElement;
    if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
  }
  const [query, setQuery] = useState(assistantQuery.peek());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [candidates, setCandidates] = useState<ScoredModel<Model>[]>([]);
  const [selected, setSelected] = useState<Model | null>(null);
  const [device, setDevice] = useState<{ type: string; variant?: string; params: Record<string, unknown> } | null>(null);
  const [defs, setDefs] = useState<ParamDef[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [changeText, setChangeText] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [mpn, setMpn] = useState('');
  const [saving, setSaving] = useState(false);
  const [llmOpen, setLlmOpen] = useState(false);
  const [llm, setLlm] = useState<LlmSettings>({ enabled: false, baseUrl: llmServicePrefs.value.baseUrl, model: llmServicePrefs.value.model, apiKey: '' });
  const [llmBusy, setLlmBusy] = useState(false);
  const [llmRationale, setLlmRationale] = useState('');
  const [llmController, setLlmController] = useState<AbortController | null>(null);
  // Each model selection and component lifetime gets its own generation. A response from an earlier model must never
  // merge into the current form or clear the busy state of the request that replaced it.
  const llmGeneration = useRef(0);
  const llmAbortRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void loadCatalog();
    return () => {
      mounted.current = false;
      llmGeneration.current++;
      llmAbortRef.current?.abort();
      llmAbortRef.current = null;
    };
  }, []);

  function cancelLlmRequest() {
    llmGeneration.current++;
    llmAbortRef.current?.abort();
    llmAbortRef.current = null;
    if (mounted.current) { setLlmBusy(false); setLlmController(null); }
  }

  /**
   * 执行本地候选检索；按识别出的类别按需加载分片，只有型号或无法分类时才加载全库。
   * 该函数由按钮触发，避免每次按键都下载大量目录分片。
   */
  async function runSearch() {
    const q = query.trim();
    if (!q) { setErrors([t('assistant.enterQuery')]); return; }
    setBusy(true); setErrors([]); setStatus(t('assistant.readingCatalog'));
    try {
      await loadCatalog();
      const understanding = understandQuery(q);
      if (understanding.kinds.length) {
        const indexKinds = Object.keys((await import('@/panels/library/catalog')).catalogIndex.peek()?.files ?? {});
        const kinds = understanding.kinds.filter(k => indexKinds.includes(k));
        if (kinds.length) await ensureKinds(kinds, false);
        else await ensureAll();
      } else {
        await ensureAll();
      }
      const result = searchAssistantModels(q, models.value, 10);
      setCandidates(result.results);
      setStatus(t('assistant.scanned', { count: result.scanned }));
      if (!result.results.length) setErrors([t('assistant.noCandidates')]);
    } catch (e) {
      setErrors([t('assistant.searchFailed', { reason: e instanceof Error ? e.message : String(e) })]);
    } finally { setBusy(false); }
  }

  /**
   * 载入候选模型的实时器件映射和参数定义，进入另存前的编辑步骤。
   * 加密、损坏或没有标准器件映射的子电路会被阻止，避免猜测引脚和复制不可用模型。
   */
  async function chooseModel(model: Model) {
    // Leaving the parameter step or choosing another model invalidates its pending AI response immediately.
    cancelLlmRequest();
    setLlmRationale('');
    setBusy(true); setErrors([]);
    try {
      if (model.status === 'enc' || model.issue) throw new Error(t('assistant.errorUnsafeCandidate'));
      const placement = await placementOf(model);
      if (placement.type === 'subckt' || !paramDefs({ type: placement.type, variant: placement.variant, p: placement.params })) {
        throw new Error(t('assistant.errorNoMapping'));
      }
      const currentDefs = paramDefs({ type: placement.type, variant: placement.variant, p: placement.params })!
        .map(def => hinted(placement.type, def));
      setSelected(model);
      setDevice(placement);
      setDefs(currentDefs);
      const initial: Record<string, string> = {};
      for (const def of currentDefs) {
        if (def.curve || (def.text && !def.options?.length)) continue;
        // 所有字段初始留空，表示不修改；表格左侧已显示原值，枚举也从“不修改”开始。
        initial[def.key] = '';
      }
      setValues(initial);
      setChangeText('');
      const names = userParts.peek().map(p => p.name).concat(models.value.map(m => m.mpn));
      setMpn(suggestedMpn(model.mpn, names));
      setStep('edit');
    } catch (e) {
      setErrors([assistantErrorText(e instanceof Error ? e.message : String(e))]);
    } finally { setBusy(false); }
  }

  /**
   * 将输入框中的所有数值字段转换为参数变更，只保留与原值不同且可解析的项。
   * 非法数字和空值进入错误列表；空字符串表示该字段不修改，而不是写成 null。
   */
  function collectChanges(): { changes: ParameterChange[]; errors: string[] } {
    if (!device) return { changes: [], errors: [t('assistant.noSelection')] };
    const changes: ParameterChange[] = [];
    const errors: string[] = [];
    for (const def of defs) {
      if (def.curve || (def.text && !def.options?.length)) continue;
      const raw = values[def.key] ?? '';
      if (raw === '') continue;
      if (def.options?.length) {
        if (!def.options.includes(raw)) errors.push(t('assistant.optionInvalid', { key: def.key }));
        else if (device.params[def.key] !== raw) changes.push({ key: def.key, value: raw, raw });
        continue;
      }
      const value = Number(raw);
      if (!Number.isFinite(value)) { errors.push(t('assistant.numberInvalid', { key: def.key })); continue; }
      if (device.params[def.key] === value) continue;
      changes.push({ key: def.key, value, raw });
    }
    // 自然语言和 AI 建议都已写入 values；这里只收集表格最终值，用户后续编辑或清空不会被旧建议覆盖。
    errors.push(...validateParameterChanges(changes, defs));
    if (device) {
      // hinted() 补上 Inspector 的动态限制（例如 reg.eff 的 (0,1]）；引擎已加载时再用其参数校验兜底。
      const part = { type: device.type, variant: device.variant, p: device.params };
      for (const change of changes) {
        if (typeof change.value !== 'number' || errors.some(e => e.includes(`参数 ${change.key}`))) continue;
        const refusal = paramRefusal(part, change.key, change.value);
        if (refusal) errors.push(`参数 ${change.key}=${change.value} 被仿真器拒绝：${refusal}。`);
      }
    }
    return { changes, errors: [...new Set(errors)] };
  }

  /** 解析自然语言修改语句并合并到参数输入框；无法唯一确定的参数显示错误，不写入。 */
  function applyLanguageChanges() {
    const result = parseChangeRequest(changeText, defs);
    setErrors(result.errors.map(assistantErrorText));
    if (!result.errors.length) {
      setValues(old => {
        const next = { ...old };
        for (const change of result.changes) next[change.key] = String(change.value);
        return next;
      });
    }
  }

  const collected = useMemo(() => collectChanges(), [values, defs, device]);
  const previewParams = useMemo(() => {
    const next: Record<string, unknown> = { ...(device?.params ?? {}) };
    for (const change of collected.changes) next[change.key] = change.value;
    return next;
  }, [device, collected.changes]);
  const diff = useMemo(() => diffParams(device?.params, previewParams, defs), [device, previewParams, defs]);

  /**
   * 请求可选 LLM 建议并把通过 schema 校验的值填入参数表单。
   *
   * 背景/约束：默认不调用；只有用户展开面板、启用服务并点击按钮后才发送当前查询和少量候选摘要。
   * API Key 仅来自当前 React state，不落盘、不写日志。返回建议仍需用户检查并点击保存。
   *
   * @returns 无返回值；成功时更新 values、parsed 和 rationale，失败时设置 errors 并保留本地草稿。
   * @throws 不向事件处理器外抛；所有网络、URL、HTTP 和 schema 异常都转为界面错误文本。
   * @example
   * // 用户点击“获取 AI 建议”后执行。
   */
  async function requestAiSuggestions() {
    if (!selected || !device) return;
    // A second explicit request replaces the first; only the newest generation may touch the form or busy state.
    cancelLlmRequest();
    const generation = llmGeneration.current;
    const selection = selected.mpn;
    setLlmBusy(true); setErrors([]);
    const controller = new AbortController();
    llmAbortRef.current = controller;
    setLlmController(controller);
    try {
      const result = await requestLlmSuggestions(llm, {
        mpn: selected.mpn, manufacturer: selected.mfr, description: selected.desc,
        type: device.type, variant: device.variant, query,
      }, defs, fetch, controller.signal);
      if (!mounted.current || generation !== llmGeneration.current || selected.mpn !== selection) return;
      setValues(old => {
        const next = { ...old };
        for (const change of result.changes) next[change.key] = String(change.value);
        return next;
      });
      setLlmRationale(result.rationale || t('assistant.llmNoRationale'));
    } catch (e) {
      if (!mounted.current || generation !== llmGeneration.current || controller.signal.aborted) return;
      setErrors([assistantErrorText(e instanceof Error ? e.message : String(e))]);
    } finally {
      if (mounted.current && generation === llmGeneration.current) {
        setLlmBusy(false);
        setLlmController(current => current === controller ? null : current);
      }
      if (llmAbortRef.current === controller) llmAbortRef.current = null;
    }
  }

  /**
   * 保存独立派生零件；保存前执行重名、参数范围和 bspartToDraft 校验，成功后刷新用户库并提供撤销。
   *
   * 背景/约束：不覆盖原厂商模型，也不写回原电路；失败时保留表单供用户修正。保存前重新读取 My parts，
   * 且最终由存储层 createOnly 原子拒绝同名文件，防止未加载、另一标签页或检查后新建造成覆盖。
   * 撤销携带本次保存原文，只有文件内容完全未变才删除；后续更新过的同名文件会保留。
   *
   * @returns 无返回值；成功后关闭对话框并显示带“撤销本次保存”动作的 Toast。
   * @throws 不向事件处理器外抛；校验、重名或存储异常显示在对话框错误区。
   * @example
   * // 用户点击“校验并另存为用户模型”后执行。
   */
  async function saveDerived() {
    if (!selected || !device) return;
    const check = collectChanges();
    if (!check.changes.length) { setErrors([t('assistant.noChanges')]); return; }
    if (check.errors.length) { setErrors(check.errors.map(assistantErrorText)); return; }
    setSaving(true); setErrors([]);
    try {
      // 刷新失败会抛错并停止保存；不能用可能不完整的内存列表推断“没有重名”。
      const freshParts = await loadUserLibrary({ strict: true });
      const currentUserNames = freshParts.filter(p => p.source === 'user').map(p => p.name);
      if (currentUserNames.some(name => name.trim().toLowerCase() === mpn.trim().toLowerCase())) {
        throw new Error(t('assistant.duplicateUser', { mpn }));
      }
      const names = freshParts.map(p => p.name).concat(models.value.map(m => m.mpn));
      const doc = buildDerivedPart({
        mpn, sourceMpn: selected.mpn, sourceManufacturer: selected.mfr,
        type: device.type, variant: device.variant, sourceParams: device.params,
        defs, changes: check.changes, existingNames: names,
        note: 'Live behavioural parameters only. Vendor SPICE file references intentionally omitted.',
      });
      const item = await saveUserPart(doc, { createOnly: true });
      showToast(t('assistant.savedToast', { name: item.name }), 10000, {
        action: {
          label: t('assistant.undoSave'),
          run: () => {
            void removeUserItem(item.id, item.savedText).then(result => {
              const message = result === 'removed' ? t('assistant.undoneToast', { name: item.name })
                : result === 'changed' ? t('assistant.undoChanged', { name: item.name })
                  : t('assistant.undoMissing');
              showToast(message, result === 'changed' ? 8000 : 2400, result === 'changed' ? { kind: 'warn' } : undefined);
            }).catch(e => showToast(t('assistant.undoFailed', { reason: e instanceof Error ? e.message : String(e) }), 8000, { kind: 'error' }));
          },
        },
      });
      closeDialog();
    } catch (e) {
      if (e instanceof UserPartExistsError) setErrors([t('assistant.duplicateUser', { mpn })]);
      else setErrors([assistantErrorText(e instanceof Error ? e.message : String(e))]);
    } finally { setSaving(false); }
  }

  return (
    <div class="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div class="dlg model-assistant" role="dialog" aria-labelledby="model-assistant-title"
        style={{ width: 'min(920px, 94vw)', maxHeight: '88vh', transform: `translate(${offset.x}px, ${offset.y}px)` }}>
        <div class="assistant-h" title={t('assistant.dragTip')}
          onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
          <h2 id="model-assistant-title">{t('assistant.title')} <span class="badge">{t('assistant.badge')}</span></h2>
        </div>
        <div class="assistant-body">
        <p class="note">{t('assistant.intro')}</p>
        {step === 'search' && <>
          <div class="assistant-search">
            <input id="assistant-query" class="input" value={query} onInput={e => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={e => { if (e.key === 'Enter') void runSearch(); }}
              placeholder={t('assistant.queryPlaceholder')} aria-label={t('assistant.queryLabel')} />
            <button class="btn2 pri" disabled={busy} onClick={() => void runSearch()}>{busy ? t('assistant.searching') : t('assistant.search')}</button>
          </div>
          {status && <p class="note" role="status">{status}</p>}
          {!!candidates.length && <div class="table-wrap assistant-candidates-wrap">
            <table class="data-table assistant-candidates"><thead><tr><th>{t('assistant.candidateMpn')}</th><th>{t('assistant.candidateCategory')}</th><th>{t('assistant.candidateReasons')}</th><th>{t('assistant.candidateRisks')}</th><th /></tr></thead>
              <tbody>{candidates.map(c => <tr key={c.model.id ?? c.model.mpn}>
                <td><b>{c.model.mpn}</b><small>{c.model.mfr}</small><small>{c.model.desc?.slice(0, 180)}</small></td>
                <td class="assistant-kind">{c.model.kind}</td>
                <td>{c.reasons.map(r => r.code === 'mpn' ? t('assistant.reasonMpn') : r.code === 'category' ? t('assistant.reasonCategory', { kind: r.params?.kind }) : r.code === 'spec' ? t('assistant.reasonSpec', { spec: r.params?.spec }) : r.code === 'pins' ? t('assistant.reasonPins', { count: r.params?.count }) : r.code === 'verified' ? t('assistant.reasonVerified') : r.code === 'term' ? t('assistant.reasonTerm', { term: r.params?.term }) : r.code).join(' · ')}</td>
                <td>{c.warnings.length ? c.warnings.map(warningText).join(' ') : t('assistant.reviewNeeded')}</td>
                <td><button class="btn2 sm" disabled={busy} onClick={() => void chooseModel(c.model)}>{t('assistant.select')}</button></td>
              </tr>)}</tbody></table>
          </div>}
        </>}
        {step === 'edit' && selected && device && <>
          <div class="assistant-edit-head">
            <button class="btn2 sm" onClick={() => { cancelLlmRequest(); setStep('search'); }}>{t('assistant.back')}</button>
            <b>{selected.mpn}</b><span>{device.type}{device.variant ? ` / ${device.variant}` : ''}</span>
          </div>
          <p class="note">{t('assistant.derivativeNote')}</p>
          <label class="assistant-field">{t('assistant.newMpn')}<input class="input" value={mpn} maxLength={64} onInput={e => setMpn((e.target as HTMLInputElement).value)} /></label>
          <div class="assistant-change" style={{ marginTop: 8 }}>
            <input class="input" value={changeText} onInput={e => setChangeText((e.target as HTMLInputElement).value)} placeholder={t('assistant.changePlaceholder')} aria-label={t('assistant.changeLabel')} />
            <button class="btn2" onClick={applyLanguageChanges}>{t('assistant.parseChanges')}</button>
          </div>
          <div class="table-wrap assistant-params-wrap">
            <table class="data-table assistant-params"><thead><tr><th>{t('assistant.parameter')}</th><th>{t('assistant.originalValue')}</th><th>{t('assistant.newValueOptional')}</th><th>{t('assistant.unitRange')}</th></tr></thead>
              <tbody>{defs.map(def => <tr key={def.key}><td><code>{def.key}</code></td><td>{formatValue(device.params[def.key], def.unit)}</td>
                <td>{def.options?.length ? <select class="input" value={values[def.key] ?? ''} onChange={e => setValues({ ...values, [def.key]: (e.target as HTMLSelectElement).value })}>
                  <option value="">{t('assistant.noChangeOption', { value: formatValue(device.params[def.key]) })}</option>
                  {def.options.map(o => <option value={o}>{o}</option>)}</select> :
                  <input class="input" value={values[def.key] ?? ''} inputMode="decimal" placeholder={formatValue(device.params[def.key])} onInput={e => setValues({ ...values, [def.key]: (e.target as HTMLInputElement).value })} aria-label={t('assistant.newValueFor', { key: def.key })} />}</td>
                <td><small>{[def.unit, def.min !== undefined ? trf('min {value}', { value: def.min }) : '', def.max !== undefined ? trf('max {value}', { value: def.max }) : ''].filter(Boolean).join(' · ')}</small></td></tr>)}</tbody></table>
          </div>
          {!!diff.length && <details open><summary>{t('assistant.diffPreview', { count: diff.length })}</summary><ul>{diff.map(row => <li><code>{row.key}</code>: {formatValue(row.before)} → {formatValue(row.after)}</li>)}</ul></details>}
          <details open={llmOpen} onToggle={e => setLlmOpen((e.target as HTMLDetailsElement).open)} style={{ marginTop: 10 }}>
            <summary>{t('assistant.llmSummary')}</summary>
            <p class="note">{t('assistant.llmPrivacy', { count: defs.length })}</p>
            <label class="assistant-check"><input type="checkbox" checked={llm.enabled} onChange={e => setLlm({ ...llm, enabled: (e.target as HTMLInputElement).checked })} /> {t('assistant.llmEnable')}</label>
            <div class="assistant-llm-grid">
              <input class="input" value={llm.baseUrl} onInput={e => { const baseUrl = (e.target as HTMLInputElement).value; setLlm({ ...llm, baseUrl }); llmServicePrefs.value = { ...llmServicePrefs.value, baseUrl }; }} placeholder={t('assistant.llmBasePlaceholder')} aria-label={t('assistant.llmBaseUrl')} />
              <input class="input" value={llm.model} onInput={e => { const model = (e.target as HTMLInputElement).value; setLlm({ ...llm, model }); llmServicePrefs.value = { ...llmServicePrefs.value, model }; }} placeholder={t('assistant.llmModelPlaceholder')} aria-label={t('assistant.llmModel')} />
              <input class="input assistant-api-key" type="password" autoComplete="off" value={llm.apiKey} onInput={e => setLlm({ ...llm, apiKey: (e.target as HTMLInputElement).value })} placeholder={t('assistant.apiKeyPlaceholder')} aria-label={t('assistant.apiKey')} />
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button class="btn2" disabled={llmBusy || !llm.enabled} onClick={() => void requestAiSuggestions()}>{llmBusy ? t('assistant.requesting') : t('assistant.requestAi')}</button>
              {llmBusy && <button class="btn2" onClick={cancelLlmRequest}>{t('assistant.cancelRequest')}</button>}
            </div>
            {llmRationale && <p class="note">{llmRationale}</p>}
          </details>
        </>}
        {!!errors.length && <div class="error" role="alert" style={{ whiteSpace: 'pre-wrap' }}>{errors.join('\n')}</div>}
        </div>
        <div class="assistant-actions">
          <button class="btn2" onClick={closeDialog}>{t('assistant.close')}</button>
          {step === 'edit' && <button class="btn2 pri" disabled={saving || busy} onClick={() => void saveDerived()}>{saving ? t('assistant.saving') : t('assistant.save')}</button>}
        </div>
      </div>
    </div>
  );
}
