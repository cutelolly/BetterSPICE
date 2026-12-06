// Tutorial state: where the user is, what is remembered between runs, and every way of moving through a tour.
// Remembered per install in localStorage (`bs.tour`): that the welcome was shown, the Quick intro finished, and the Full
// tour's chapter, step and finished chapters. Nothing about the user's circuits is stored here.
import { effect, signal } from '@preact/signals';
import type { Chapter, Step } from './types';
import { QUICK } from './steps-quick';
import { CHAPTERS } from './steps-full';
import { enterPractice, leavePractice, inPractice, makeCtx } from './practice';
import { showToast } from '@/state/ui';
import { languageChoicePending, t } from '@/i18n';
import { welcomeOpened, welcomeSkipped, tourOnScreen } from '@/state/startGate';

export type Kind = 'quick' | 'full';
export interface Pos { kind: Kind; ch: number; i: number }
export interface Saved { v: 1; seen: boolean; quick?: boolean; full?: { ch: number; i: number; done: number[] } }

const KEY = 'bs.tour';
function load(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && v.v === 1) return { v: 1, seen: !!v.seen, quick: !!v.quick, full: v.full && Number.isInteger(v.full.ch) ? { ch: v.full.ch, i: Math.max(0, v.full.i | 0), done: Array.isArray(v.full.done) ? v.full.done.filter(Number.isInteger) : [] } : undefined };
  } catch { /* nothing stored, or storage blocked */ }
  return { v: 1, seen: false };
}
export const saved = signal<Saved>(load());
function persist(s: Saved) {
  saved.value = s;
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked: remembered for this session only */ }
}
/** Forget everything (the automated proof, and "show the welcome again" while developing). */
export function resetSaved() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } saved.value = { v: 1, seen: false }; }

export const pos = signal<Pos | null>(null);
/** 当前覆盖层：首次/主动打开的语言选择、首次欢迎页或完整向导章节列表。 */
export const chooser = signal<'language' | 'welcome' | 'chapters' | null>(null);
/** 语言卡是否由 View > Language 主动打开；主动打开时关闭卡片不会进入欢迎页。 */
export const languageReopen = signal(false);
export const tryState = signal<'waiting' | 'done'>('waiting');
/** a gentle correction for what the user just did instead (shown in the card) */
export const hintText = signal<string | null>(null);
/** the "Leave the tour?" question is showing */
export const askLeave = signal(false);
/** bumped when a click lands on a locked area: the card shakes and says what to do */
export const nudge = signal(0);

export const ctx = makeCtx();
export const chaptersOf = (): Chapter[] => CHAPTERS;
export function stepsOf(p: Pos): Step[] { return p.kind === 'quick' ? QUICK : CHAPTERS[p.ch]?.steps ?? []; }
export function curStep(): Step | null { const p = pos.peek(); return p ? stepsOf(p)[p.i] ?? null : null; }
export const totalSteps = () => CHAPTERS.reduce((a, c) => a + c.steps.length, 0);

let token = 0;
async function enter(): Promise<void> {
  const my = ++token, s = curStep();
  tryState.value = 'waiting'; hintText.value = null; askLeave.value = false;
  if (!s) return;
  try { await s.enter?.(ctx); } catch (e) { console.error('tutorial: step enter failed', s.id, e); }
  if (my !== token) return;
  if (s.tryIt) { try { if (s.tryIt.check(ctx)) tryState.value = 'done'; } catch { /* checked again by the loop */ } }
}
function leaveStep() { const s = curStep(); try { s?.leave?.(ctx); } catch (e) { console.error('tutorial: step leave failed', e); } }

function remember(p: Pos) {
  if (p.kind !== 'full') return;
  const cur = saved.peek();
  persist({ ...cur, full: { ch: p.ch, i: p.i, done: cur.full?.done ?? [] } });
}

export async function goto(p: Pos) {
  leaveStep();
  pos.value = p;
  remember(p);
  await enter();
}

/**
 * 在打开具体教程前关闭选择卡，并确保练习电路可用。
 *
 * 背景/约束：此函数只切换向导覆盖层并调用现有 enterPractice；不会修改用户自己的电路。
 * 打开练习标签失败时显示本地化错误，并保留错误反馈，不进入步骤状态。
 *
 * @returns 练习标签已存在或成功创建时返回 true；打开失败返回 false。
 * @example
 * begin(); // true，随后可调用 goto({ kind: 'quick', ch: 0, i: 0 })
 */
function begin(): boolean {
  chooser.value = null;
  if (!inPractice() && !enterPractice()) { showToast(t('tour.practiceOpenFailed'), 5000, { kind: 'error' }); return false; }
  return true;
}

export async function startQuick() {
  if (!begin()) return;
  persist({ ...saved.peek(), seen: true });
  await goto({ kind: 'quick', ch: 0, i: 0 });
}
export async function startFull(ch = 0, i = 0) {
  if (!begin()) return;
  persist({ ...saved.peek(), seen: true });
  const c = Math.max(0, Math.min(CHAPTERS.length - 1, ch));
  await goto({ kind: 'full', ch: c, i: Math.max(0, Math.min(CHAPTERS[c].steps.length - 1, i)) });
}
/** Full tour entry: the chapter list (opens the practice tab behind it, so a chapter starts at once). */
export function openChapters() {
  persist({ ...saved.peek(), seen: true });
  if (pos.peek()) { leaveStep(); pos.value = null; }
  chooser.value = 'chapters';
}

export function last(p: Pos): boolean { return p.i >= stepsOf(p).length - 1; }

export async function next() {
  const p = pos.peek(); if (!p) return;
  if (!last(p)) { await goto({ ...p, i: p.i + 1 }); return; }
  if (p.kind === 'quick') { persist({ ...saved.peek(), quick: true }); exit(); showToast(t('tour.quickCompleted'), 5000); return; }
  // a chapter done: tick it and go back to the chapter list (practice tab stays open behind it)
  const cur = saved.peek(), done = new Set(cur.full?.done ?? []); done.add(p.ch);
  const nextCh = Math.min(CHAPTERS.length - 1, p.ch + 1);
  persist({ ...cur, full: { ch: nextCh, i: 0, done: [...done].sort((a, b) => a - b) } });
  leaveStep(); pos.value = null; askLeave.value = false;
  chooser.value = 'chapters';
}
export async function back() {
  const p = pos.peek(); if (!p || p.i === 0) return;
  await goto({ ...p, i: p.i - 1 });
}

/** Leave the tour altogether: the practice tab closes and the window is put back as the user had it. */
export function exit() {
  leaveStep();
  token++;
  pos.value = null; chooser.value = null; askLeave.value = false; hintText.value = null; tryState.value = 'waiting';
  leavePractice();
}

/**
 * 首次启动时依次安排语言选择和欢迎页。
 *
 * 背景/约束：languageChoicePending 只在没有任何语言偏好时为 true；此时先显示语言卡，
 * 不提前写入 bs.tour.seen。已有语言但未看过欢迎页时直接显示欢迎页；已经看过则不打扰。
 * 若教程步骤或其他选择卡已打开，本函数不抢占界面。
 *
 * @returns 显示了语言卡或欢迎页时返回 true；已看过、正在教程中或已有其他覆盖层时返回 false。
 * @example
 * maybeWelcome(); // 首次安装先显示 chooser='language'
 */
export function maybeWelcome(): boolean {
  if (pos.peek() || chooser.peek()) return false;
  if (languageChoicePending.value) {
    languageReopen.value = false;
    chooser.value = 'language';
    return true;
  }
  if (saved.peek().seen) {
    welcomeSkipped();
    return false;
  }
  persist({ ...saved.peek(), seen: true });
  chooser.value = 'welcome';
  tourOnScreen.value = true;
  welcomeOpened();
  return true;
}

/**
 * 从“视图 → 语言”主动打开语言选择卡。
 *
 * 背景/约束：若当前正在教程或章节列表，先调用 exit() 恢复用户电路并关闭练习标签；
 * 随后只显示语言卡，不修改 bs.tour.seen，也不自动进入教程。首次流程不使用此入口。
 *
 * @returns 无返回值；chooser 变为 'language'，languageReopen 为 true。
 * @example
 * openLanguageChooser(); // 用户确认后关闭卡片并回到原编辑界面
 */
export function openLanguageChooser(): void {
  if (pos.peek() || chooser.peek()) exit();
  languageReopen.value = true;
  chooser.value = 'language';
}

/**
 * 确认语言选择后的收口：首次未看过欢迎页则进入欢迎页，主动重开则关闭覆盖层。
 *
 * 背景/约束：语言本身已由 LanguageChooser 在用户点击时通过 setLanguage 保存；
 * 本函数只负责导航，不重复写语言。首次安装且未看过欢迎页时，确认后进入欢迎向导；
 * 已看过教程的老用户补选语言，以及从菜单主动重开时，确认后直接回到界面。
 *
 * @returns 无返回值；仅首次未读欢迎页时将 chooser 切换为 'welcome'，否则关闭覆盖层。
 * @example
 * finishLanguageChoice(); // 首次安装：chooser='welcome'
 */
export function finishLanguageChoice(): void {
  const reopen = languageReopen.peek();
  languageReopen.value = false;
  if (!reopen && !saved.peek().seen) {
    persist({ ...saved.peek(), seen: true });
    chooser.value = 'welcome';
    tourOnScreen.value = true;
    welcomeOpened();
    return;
  }
  chooser.value = null;
}

// What's new waits for the Welcome: it is out of the way once neither the welcome nor a tour started from it is on screen.
effect(() => { tourOnScreen.value = !!chooser.value || !!pos.value; });

/**
 * 关闭首次欢迎页，并显示后续可再次打开教程的提示。
 *
 * 背景/约束：bs.tour.seen 已在显示欢迎页时写入，因此关闭后下次启动不会自动再弹；
 * 提示通过现有 Toast 展示，不修改用户电路。
 *
 * @returns 无返回值；chooser 清空并显示本地化提示。
 * @example
 * dismissWelcome(); // 欢迎页关闭，Toast 告知 Help 入口
 */
export function dismissWelcome(): void {
  chooser.value = null;
  showToast(t('tour.welcomeDismissed'), 5000);
}
