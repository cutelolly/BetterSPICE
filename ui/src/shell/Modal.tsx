// Modal behaviour for every dialog the shell opens (App.tsx): focus moves into the dialog (its first field, else its
// primary button), Tab stays inside, Enter runs the primary action (the `.btn2.pri` or `[data-primary]` button), focus
// goes back where it was on close, and the dialog is marked aria-modal. Wrapped around the dialog components, so the
// dialogs themselves (some load lazily) need no changes.
import { render, type ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { runCommand } from './commands';
import { Icon } from './icons';
import { dialogCloseBlocked } from './modalClose';
import { tr } from '@/i18n/tr';

const FOCUSABLE = 'input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
const FIELD = 'input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]):not([disabled]), select:not([disabled]), textarea:not([disabled])';
const visible = (el: HTMLElement) => el.offsetParent !== null || el.getClientRects().length > 0;

/**
 * 为当前弹出层在右上角补一个统一的叉号按钮。
 *
 * 背景：各对话框分别使用 `.dlg-h`、`.ex-h`、`.calc-bar` 等标题结构，部分只有 “Esc to close”
 * 提示，部分没有可见关闭入口。由 Modal 的 MutationObserver 在内容加载后注入，可覆盖懒加载
 * 对话框，又不必逐份改写组件。点击只执行现有 `escape` 命令，因此与 Esc/遮罩关闭共用同一套
 * 未保存确认、返回上一级和禁止关闭规则。
 *
 * @param d 当前 `[role="dialog"]` 元素。
 * @returns void；按钮直接插入对话框的标题栏或对话框根节点，不复制 Preact 状态。
 * @remarks 标记 `data-bs-modal-close` 防止 MutationObserver 重复注入；带
 * `data-answer-required` 或 `data-close-disabled` 的对话框不显示叉号。更新安装等忙碌状态
 * 通过 `[data-close-disabled]` 动态控制；节点被业务组件重绘后会重新计算。
 * @example
 * installCloseButton(document.querySelector('[role="dialog"]')!);
 */
function installCloseButton(d: HTMLElement) {
  const old = d.querySelector<HTMLButtonElement>(':scope > [data-bs-modal-close], :scope > * > [data-bs-modal-close]');
  if (dialogCloseBlocked(d.hasAttribute('data-answer-required'), d.hasAttribute('data-close-disabled'))) {
    old?.remove();
    return;
  }
  const label = tr('Close dialog');
  if (old) {
    old.title = tr('Close dialog (Esc)');
    old.setAttribute('aria-label', label);
    return;
  }
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'modal-x';
  b.dataset.bsModalClose = '';
  b.title = tr('Close dialog (Esc)');
  b.setAttribute('aria-label', label);
  render(<Icon name="close" size={16} />, b);
  b.addEventListener('click', () => { runCommand('escape'); });
  const header = d.querySelector<HTMLElement>('.dlg-h, .wn-h, .ex-h, .calc-bar, .calc-pin');
  if (header) header.appendChild(b);
  else {
    // 没有标题栏的对话框使用定位容器，避免改变正文的 grid/flex 布局。
    if (getComputedStyle(d).position === 'static') d.style.position = 'relative';
    b.classList.add('modal-x-floating');
    d.appendChild(b);
  }
}

export function Modal({ children }: { children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  // read while rendering: the dialog's own effects (a search box taking focus) run before this component's
  const opener = useRef(typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null);
  useEffect(() => {
    const host = ref.current!;
    const before = opener.current;
    let dlg: HTMLElement | null = null;
    const find = () => host.querySelector<HTMLElement>('[role="dialog"]');
    // a lazy dialog appears after its code loads: take focus once it is there
    const init = () => {
      const d = find();
      if (!d) { dlg = null; return; }
      // 忙碌/等待授权状态可能只更新属性而不替换 dialog 节点，所以每次 mutation 都同步按钮。
      installCloseButton(d);
      if (d === dlg) return;
      dlg = d;
      d.setAttribute('aria-modal', 'true');
      if (d.contains(document.activeElement)) return; // the dialog focused its own search box
      const f = [...d.querySelectorAll<HTMLElement>(FIELD)].find(visible) ?? d.querySelector<HTMLElement>('.btn2.pri:not(:disabled), [data-primary]:not(:disabled)');
      if (f) f.focus();
      else { d.tabIndex = -1; d.focus(); }
    };
    init();
    const mo = new MutationObserver(init);
    mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-answer-required', 'data-close-disabled'] });
    const onKey = (e: KeyboardEvent) => {
      const d = find();
      if (!d) return;
      if (e.key === 'Tab') {
        const list = [...d.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
        if (!list.length) { e.preventDefault(); return; }
        const i = list.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); list[list.length - 1].focus(); }
        else if (!e.shiftKey && (i === -1 || i === list.length - 1)) { e.preventDefault(); list[0].focus(); }
        return;
      }
      if (e.key !== 'Enter' || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      const t = e.target as HTMLElement;
      if (/^(TEXTAREA|BUTTON|SELECT|A)$/.test(t.tagName) || (t as HTMLInputElement).type === 'checkbox') return;
      // after the field's own Enter (a number field commits on it) and only when the dialog did not handle Enter itself
      setTimeout(() => {
        if (e.defaultPrevented || !d.isConnected) return;
        const p = d.querySelector<HTMLButtonElement>('[data-primary]:not(:disabled)') ?? [...d.querySelectorAll<HTMLButtonElement>('.btn2.pri:not(:disabled)')].find(visible);
        p?.click();
      });
    };
    host.addEventListener('keydown', onKey, true);
    return () => {
      mo.disconnect();
      host.removeEventListener('keydown', onKey, true);
      // focus back where it was (the canvas, a field), unless something else already took it
      const a = document.activeElement;
      if (a && a !== document.body && !host.contains(a)) return;
      const canvas = () => document.querySelector<HTMLElement>('.bs-editor canvas[tabindex]')?.focus({ preventScroll: true });
      if (before && before.isConnected && before !== document.body) before.focus({ preventScroll: true });
      else canvas();
      // the action may re-render what had focus (Run switches the view): the keys still go to the canvas
      requestAnimationFrame(() => { if (document.activeElement === document.body) canvas(); });
    };
  }, []);
  return <div ref={ref} style={{ display: 'contents' }}>{children}</div>;
}
