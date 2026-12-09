// Detachable scope windows. A pop-out is a real OS window (window.open("about:blank"); the desktop shell allows
// exactly that, see src-tauri/src/lib.rs create_main_window) that the main window renders into through a Preact
// portal: same JS state, same signals, no copying of traces. Two kinds:
//   - whole dock: the full Scope / Bode / FFT / Logic / Console ... dock moves out (the main window gives its space
//     back to the schematic);
//   - scopes: one or more scope panes (scopeHome[i] = window id) in their own window; the rest stay where they were.
// Closing a pop-out window docks its content back.
import { signal, computed } from '@preact/signals';
import { showToast, viewMode, dialog } from '@/state/ui';
import { tr, trf } from '@/i18n/tr';

export interface Popout {
  id: number;
  kind: 'dock' | 'scopes' | 'analysis' | 'modules' | 'guide' | 'ai' | 'aiSettings';
  win: Window;
  /** element in the pop-out document the portal renders into */
  root: HTMLElement;
}

export const popouts = signal<Popout[]>([]);
/** scope index -> pop-out window id; absent = the main dock (or a whole-dock pop-out) */
export const scopeHome = signal<Record<number, number>>({});
/** the whole dock lives in a pop-out */
export const dockOut = computed(() => popouts.value.find(p => p.kind === 'dock') ?? null);
/** the Analysis (Simulate results) view lives in a pop-out */
export const analysisOut = computed(() => popouts.value.find(p => p.kind === 'analysis') ?? null);
/** the module pin window lives in a pop-out */
export const modulesOut = computed(() => popouts.value.find(p => p.kind === 'modules') ?? null);
/** the AI conversation workspace lives in a pop-out */
export const aiOut = computed(() => popouts.value.find(p => p.kind === 'ai') ?? null);
/** the AI service settings live in a pop-out */
export const aiSettingsOut = computed(() => popouts.value.find(p => p.kind === 'aiSettings') ?? null);

let nextId = 1;
/** The Analysis pop-out was opened from the full Analysis view: the main window shows the schematic meanwhile (it would
 *  only say "in its own window") and goes back to the Analysis view when the pop-out is docked. */
let analysisFromFullView = false;
/** called with each new pop-out window (the F1 help follows the pointer in every window: guide/context.ts) */
export const popoutHooks: ((w: Window) => void)[] = [];

/** Where a scope pane is shown: a pop-out id, or 0 for the dock (main window or whole-dock pop-out). */
export function homeOf(i: number): number {
  const h = scopeHome.value[i];
  return h && popouts.value.some(p => p.id === h && p.kind === 'scopes') ? h : 0;
}

function copyHead(from: Document, to: Document) {
  for (const n of Array.from(from.querySelectorAll('style, link[rel="stylesheet"], link[rel="preconnect"]'))) to.head.appendChild(n.cloneNode(true));
}
function copyRootAttrs(from: HTMLElement, to: HTMLElement) {
  for (const a of Array.from(from.attributes)) to.setAttribute(a.name, a.value);
}

/**
 * 创建独立的弹出窗口，并把指定面板通过 Preact Portal 渲染到新文档。
 *
 * 背景：窗口共享主页面的 JS 状态和信号，不复制仿真数据。窗口标题和弹窗拦截提示
 * 走统一翻译入口；调用方显式传入的 title 已由调用方负责本地化，这里不再重复翻译。
 *
 * @param kind 弹出内容类型：dock、scopes、analysis、modules、guide 或 ai。
 * @param scopes kind 为 scopes 时移动的示波器索引；其他类型可省略。
 * @param title 可选的自定义窗口标题；省略时按 kind 生成当前语言标题。
 * @returns 新窗口 id；同类窗口已存在时聚焦并返回原 id；被浏览器拦截时显示提示并返回 null。
 * @example
 * popOut('guide', [], tr('BetterSPICE · User guide')); // 打开或聚焦指南窗口
 */
export function popOut(kind: 'dock' | 'scopes' | 'analysis' | 'modules' | 'guide' | 'ai' | 'aiSettings', scopes: number[] = [], title?: string): number | null {
  if (kind === 'dock' && dockOut.peek()) { dockOut.peek()!.win.focus(); return dockOut.peek()!.id; }
  if (kind === 'analysis' && analysisOut.peek()) { analysisOut.peek()!.win.focus(); return analysisOut.peek()!.id; }
  if (kind === 'modules' && modulesOut.peek()) { modulesOut.peek()!.win.focus(); return modulesOut.peek()!.id; }
  if (kind === 'guide') { const g = popouts.peek().find(p => p.kind === 'guide'); if (g) { g.win.focus(); return g.id; } }
  if (kind === 'ai' && aiOut.peek()) { aiOut.peek()!.win.focus(); return aiOut.peek()!.id; }
  if (kind === 'aiSettings' && aiSettingsOut.peek()) { aiSettingsOut.peek()!.win.focus(); return aiSettingsOut.peek()!.id; }
  const id = nextId++;
  // AI 工作区需要足够大的内容区同时容纳技能栏、消息区和输入区；仍受屏幕可用区域约束。
  const availW = window.screen?.availWidth || 1600, availH = window.screen?.availHeight || 900;
  const aiW = Math.min(1180, Math.max(640, availW - 80)), aiH = Math.min(820, Math.max(480, availH - 100));
  // AI 设置表单较长，窗口要容纳整页并留出滚动空间。
  const setW = Math.min(960, Math.max(720, availW - 120)), setH = Math.min(900, Math.max(600, availH - 80));
  const w = kind === 'ai' ? aiW : kind === 'aiSettings' ? setW : kind === 'analysis' ? 1200 : kind === 'dock' ? 1100 : kind === 'modules' ? 900 : kind === 'guide' ? 980 : 820, h = kind === 'ai' ? aiH : kind === 'aiSettings' ? setH : kind === 'analysis' ? 720 : kind === 'dock' ? 560 : kind === 'modules' ? 640 : kind === 'guide' ? 760 : Math.min(900, 260 + 220 * Math.max(0, scopes.length - 1));
  const left0 = Math.round((window.screenX || 0) + (window.outerWidth || 1600) - w - 40), top0 = Math.round((window.screenY || 0) + 120);
  // 大窗口可能超出屏幕：只对 AI 窗口和 AI 设置窗口夹紧位置，不影响其他弹窗原有的摆放。
  const clamped = kind === 'ai' || kind === 'aiSettings';
  const left = clamped ? Math.max(0, Math.min(left0, availW - w - 8)) : left0, top = clamped ? Math.max(0, Math.min(top0, availH - h - 8)) : top0;
  const win = window.open('about:blank', `bs-popout-${id}`, `popup,width=${w},height=${h},left=${left},top=${top}`);
  if (!win) {
    showToast(tr('The pop-out window could not be opened (pop-ups are blocked in this window).'));
    return null;
  }
  const d = win.document;
  d.open(); d.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>'); d.close();
  d.title = title ?? (kind === 'ai' ? tr('BetterSPICE · AI conversation') : kind === 'aiSettings' ? tr('BetterSPICE · AI service settings') : kind === 'guide' ? tr('BetterSPICE · User guide') : kind === 'modules' ? tr('BetterSPICE · Modules') : kind === 'analysis' ? tr('BetterSPICE · Analysis (Simulate results)') : kind === 'dock' ? tr('BetterSPICE · Scopes and analysis') : trf('BetterSPICE · {names}', { names: scopes.length > 1 ? trf('Scopes {list}', { list: scopes.map(s => s + 1).join(', ') }) : trf('Scope {number}', { number: scopes[0] + 1 }) }));
  copyHead(document, d);
  copyRootAttrs(document.documentElement, d.documentElement);
  d.body.className = 'popout-body';
  const root = d.createElement('div');
  root.className = 'popout-root';
  d.body.appendChild(root);

  // keep styles and theme in step with the main window (theme switch, dev-server style updates)
  const mo = new MutationObserver(() => { d.head.querySelectorAll('style, link[rel="stylesheet"]').forEach(n => n.remove()); copyHead(document, d); });
  mo.observe(document.head, { childList: true, subtree: true, characterData: true });
  const mo2 = new MutationObserver(() => copyRootAttrs(document.documentElement, d.documentElement));
  mo2.observe(document.documentElement, { attributes: true });
  // hotkeys typed in the pop-out (Ctrl+R = run / pause, ...) act on the main window; Space is a tap there (rotate), so its key
  // release goes along too
  const fwd = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && t.closest('input, textarea, select, [contenteditable="true"]')) return;
    // the guide reads the keys it is given (space scrolls, R is a letter); only F1 goes on to the main window
    if (t && t.closest('.guide-root') && e.key !== 'F1') return;
    // Delete in the Analysis window takes a trace off its plot; it must not reach the schematic's Delete (a selected part)
    if (t && t.closest('.analysis') && (e.key === 'Delete' || e.key === 'Backspace')) return;
    const c = new KeyboardEvent(e.type, { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true });
    window.dispatchEvent(c);
    if (c.defaultPrevented) e.preventDefault();
  };
  win.addEventListener('keydown', fwd);
  win.addEventListener('keyup', e => { if (e.key === ' ') fwd(e); });
  // AI 对话窗口里右键要能复制回答文字：只在这类窗口放行，其他弹窗维持原有的拦截。
  win.addEventListener('contextmenu', e => { const t = e.target as HTMLElement | null; if (!t?.closest('input, textarea, .ai-workspace, .ai-settings')) e.preventDefault(); }, true);
  const gone = () => { mo.disconnect(); mo2.disconnect(); forget(id); };
  win.addEventListener('pagehide', gone);
  win.addEventListener('beforeunload', gone);

  for (const h of popoutHooks) h(win);
  popouts.value = [...popouts.peek(), { id, kind, win, root }];
  if (kind === 'analysis' && viewMode.peek() === 'analysis') { analysisFromFullView = true; viewMode.value = 'schematic'; }
  if (kind === 'scopes' && scopes.length) {
    const home = { ...scopeHome.peek() };
    for (const s of scopes) home[s] = id;
    scopeHome.value = home;
  }
  return id;
}

function forget(id: number) {
  const gone = popouts.peek().find(p => p.id === id);
  if (!gone) return;
  popouts.value = popouts.peek().filter(p => p.id !== id);
  if (gone.kind === 'analysis' && analysisFromFullView) { analysisFromFullView = false; if (viewMode.peek() === 'schematic') viewMode.value = 'analysis'; }
  const home = { ...scopeHome.peek() };
  for (const k of Object.keys(home)) if (home[+k] === id) delete home[+k];
  scopeHome.value = home;
}

/** Bring a pop-out's content back into the main window and close it. */
export function dockBack(id: number) {
  const p = popouts.peek().find(x => x.id === id);
  forget(id);
  try { p?.win.close(); } catch { /* already closed */ }
}

/** Move one scope pane: to = pop-out id, 0 = back to the dock, 'new' = a new window of its own. */
export function sendScope(i: number, to: number | 'new') {
  if (to === 'new') { popOut('scopes', [i]); return; }
  const home = { ...scopeHome.peek() };
  if (to) home[i] = to; else delete home[i];
  scopeHome.value = home;
  const p = popouts.peek().find(x => x.id === to);
  p?.win.focus();
}

/** Scope indices shift down after scope `i` is removed. */
export function shiftHomesAfterRemove(i: number) {
  const home: Record<number, number> = {};
  for (const [k, v] of Object.entries(scopeHome.peek())) { const s = +k; if (s < i) home[s] = v; else if (s > i) home[s - 1] = v; }
  scopeHome.value = home;
}

// the main window going away (close, reload) takes its pop-outs with it
window.addEventListener('pagehide', () => { for (const p of popouts.peek()) { try { p.win.close(); } catch { /* ignore */ } } });

// a dialog opens in the main window (Setup, Examples ...): bring that window forward when it was opened from a pop-out
dialog.subscribe(d => { if (d && popouts.peek().length) { try { window.focus(); } catch { /* not allowed */ } } });
