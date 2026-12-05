import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { openMenu, viewMode, docTitle, docSaved, followAI, agentSeen, type ViewMode } from '@/state/ui';
import { commandsVersion, menuCommands, register, type Command } from './commands';
import { Wordmark } from './icons';
import { UpdatePill } from './Updates';
import { exampleMenuExtras } from '@/panels/examples/menu';
import { filePath, docs as tabs, activeDoc } from '@/state/circuit';
import { locale, setLanguage, t } from '@/i18n';
import { commandLabel, menuSegment, menuTitle } from '@/i18n/commands';

export const MENUS = ['File', 'Edit', 'View', 'Place', 'Simulate', 'Analysis', 'Tools', 'Examples', 'Help'] as const;

/**
 * 注册 View > Language 的两个直接语言选项。
 *
 * 背景/约束：注册 id 固定为 view.language.en/zh，英文 label 作为命令搜索和一致性基准；
 * 菜单显示由 commandLabel() 翻译。注册发生在模块初始化，重复调用只替换同一 id，不增加重复项。
 * 无快捷键、无 IPC；点击后由 setLanguage 更新 signal 并经 bs.prefs 持久化。语言选择卡入口
 * 由教程模块注册，避免 shell 菜单反向依赖教程状态。
 *
 * @returns 无返回值；注册表中存在两个语言命令。
 * @example
 * registerLanguageCommands(); // View 菜单出现 English 与 中文
 */
function registerLanguageCommands(): void {
  for (const id of ['en', 'zh'] as const) {
    register(`view.language.${id}`, id === 'en' ? 'Language: English' : 'Language: 中文', undefined,
      () => { setLanguage(id); openMenu.value = null; }, 'View/Language', {
        group: 8,
        checked: () => locale.value === id,
      });
  }
}
registerLanguageCommands();

/**
 * 渲染可悬停/点击展开的二级菜单。
 *
 * 背景/约束：定位使用 position: fixed，靠近窗口右缘时向左展开；菜单高度按 kids 数量估算。
 * 本函数只负责显示，不修改命令；label 必须由调用方翻译，原始 menuPath 仍用于分组。
 *
 * @param label 已本地化的二级菜单标题。
 * @param kids 该分组下的命令列表；为空时仍由调用方保证不渲染无意义子菜单。
 * @param item 父级传入的命令行渲染器，第二个参数为已本地化的完整显示标签。
 * @returns 二级菜单容器及展开后的浮动菜单 Preact 元素。
 * @example
 * <SubMenu label="主题" kids={themeCommands} item={renderItem} />;
 */
function SubMenu({ label, kids, item }: { label: string; kids: Command[]; item: (c: Command, label?: string) => preact.JSX.Element }) {
  const [pos, setPos] = useState<{ x: number; y: number; left: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const open = () => {
    const r = ref.current!.getBoundingClientRect();
    const left = r.right + 280 > window.innerWidth;
    setPos({ x: left ? r.left : r.right, y: Math.min(r.top - 6, window.innerHeight - 40 * kids.length - 20), left });
  };
  return (
    <div ref={ref} class="msub" role="none" onMouseEnter={open} onMouseLeave={() => setPos(null)}>
      <button role="menuitem" aria-haspopup="menu" aria-expanded={!!pos} class={'msub-btn' + (pos ? ' hi' : '')} onClick={() => (pos ? setPos(null) : open())}>
        <span class="ck" /><span>{label}</span><span class="msub-arrow">▸</span>
      </button>
      {pos && (
        <div class="drop msub-drop" role="menu" aria-label={label} style={{ left: pos.left ? 'auto' : pos.x + 'px', right: pos.left ? (window.innerWidth - pos.x) + 'px' : undefined, top: Math.max(8, pos.y) + 'px' }}>
          {kids.map((k, i) => {
            const q = k.menuPath!.split('/');
            const prev = i > 0 ? kids[i - 1].menuPath!.split('/') : null;
            return [prev && q.length > 3 && prev.length <= 3 ? <hr key={'h' + k.id} /> : null, item(k, q.length > 3 ? `${menuSegment(q[2])}: ${commandLabel(k)}` : menuSegment(q[2]))];
          })}
        </div>
      )}
    </div>
  );
}

/**
 * 渲染一组菜单项，并把三级路径折叠为悬浮子菜单。
 *
 * 背景/约束：命令 id、data-cmd、勾选状态、快捷键和 enabled() 均使用注册对象；只本地化显示文本。
 * 分组分隔线仍依据原始 group 与 menuPath。点击命令后先调用 onDone 关闭菜单，再执行 c.run()。
 *
 * @param cmds 已按菜单和组排序的命令；可包含示例菜单的额外命令。
 * @param onDone 任一命令执行前的关闭回调，通常清空 openMenu。
 * @returns 菜单项、分隔线和子菜单组成的 Preact 片段数组。
 * @example
 * <MenuItems cmds={menuCommands('View')} onDone={() => {}} />;
 */
export function MenuItems({ cmds, onDone }: { cmds: Command[]; onDone: () => void }) {
  locale.value;
  const out: preact.JSX.Element[] = [];
  let g: number | undefined;
  /**
   * 渲染单个命令按钮。
   *
   * @param c 要显示的命令；enabled() 每次渲染决定 disabled。
   * @param label 可选显示标签，默认按命令 id 翻译；调用方可为三级路径传入分组前缀。
   * @returns 带 data-cmd、勾选标记和快捷键的菜单按钮。
   * @example
   * item(getCommand('file.save')!);
   */
  const item = (c: Command, label = commandLabel(c)) => {
    const dis = c.enabled ? !c.enabled() : false;
    return (
      <button key={c.id} role="menuitem" disabled={dis} data-cmd={c.id} onClick={() => { onDone(); c.run(); }}>
        <span class="ck">{c.checked?.() ? '✓' : ''}</span>
        <span>{label}</span>
        {c.hotkey ? <kbd>{c.hotkey.split(' / ')[0]}</kbd> : <span />}
      </button>
    );
  };
  // a menuPath with three parts ("Place/Transmission line/Coax cable") goes into a fly-out submenu
  const done = new Set<string>();
  for (const c of cmds) {
    if (g !== undefined && c.group !== g) out.push(<hr key={'hr' + c.id} />);
    g = c.group;
    const parts = c.menuPath?.split('/') ?? [];
    if (parts.length >= 3) {
      const sub = parts[1];
      if (done.has(sub)) continue;
      done.add(sub);
      const kids = cmds.filter(k => { const q = k.menuPath?.split('/') ?? []; return q.length >= 3 && q[1] === sub; });
      out.push(<SubMenu key={'sub-' + sub} label={menuSegment(sub)} kids={kids} item={item} />);
      continue;
    }
    out.push(item(c));
  }
  return <>{out}</>;
}

/**
 * 渲染顶部菜单按钮及其下拉内容。
 *
 * 背景/约束：name 始终是英文菜单 id（用于 data-menu、data-tour-menu 和键盘切换），仅按钮文字与
 * aria-label 使用译文；data-tour-menu 提供与语言无关的下拉层定位标识，避免教程依赖英文 aria-label。
 * 菜单过宽时在 layout effect 中修正横向溢出。commandsVersion 保证后注册命令会刷新。
 *
 * @param name 英文顶层菜单名，必须属于 MENUS 或示例扩展菜单。
 * @returns 单个菜单包装元素；openMenu 指向其他菜单时下拉关闭。
 * @example
 * <Menu name="View" />;
 */
function Menu({ name }: { name: string }) {
  locale.value;
  commandsVersion.value; // re-render when commands change
  const open = openMenu.value === name;
  const cmds = menuCommands(name);
  const extras = name === 'Examples' ? exampleMenuExtras() : [];
  // a wide menu (Place, 3 columns) opened under its button ran off the right edge at 1024 px: shift it back inside
  const dropRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const d = dropRef.current;
    if (!open || !d) return;
    d.style.left = '';
    const r = d.getBoundingClientRect(), over = r.right - (window.innerWidth - 8);
    if (over > 0) d.style.left = `${-Math.min(over, r.left - 8)}px`;
  }, [open]);
  return (
    <div class="mwrap">
      <button class={'mbtn' + (open ? ' open' : '')} aria-haspopup="menu" aria-expanded={open} data-menu={name}
        onClick={() => { openMenu.value = open ? null : name; }}
        onMouseEnter={() => { if (openMenu.value && openMenu.value !== name) openMenu.value = name; }}>
        {menuTitle(name)}
      </button>
      {open && (
        <div ref={dropRef} class={'drop' + (cmds.length + extras.length > 36 ? ' cols3' : cmds.length + extras.length > 18 ? ' cols2' : '')} role="menu" aria-label={menuTitle(name)} data-tour-menu={name}>
          <MenuItems cmds={[...cmds, ...extras]} onDone={() => { openMenu.value = null; }} />
        </div>
      )}
    </div>
  );
}

const MODES: ViewMode[] = ['schematic', 'analysis', 'split'];

/**
 * 应用顶部菜单栏、文档状态、AI 跟随按钮和视图切换。
 *
 * 背景/约束：保留英文 data-menu、文档标题和文件路径；仅翻译固定状态词。全局键盘监听负责
 * 菜单方向键与左右切换，组件卸载时移除监听。UpdatePill 由另一模块自行本地化。
 *
 * @returns 顶部 nav 的 Preact 元素；无输入参数。
 * @example
 * <MenuBar />;
 */
export function MenuBar() {
  locale.value;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!openMenu.value) return;
      const t = e.target as HTMLElement;
      if (!t.closest('.mwrap') && !t.closest('.tool-more')) openMenu.value = null;
    };
    // keyboard: ↑ ↓ move between entries, ← → switch menus, Enter runs (native button click)
    const onKey = (e: KeyboardEvent) => {
      const m = openMenu.value;
      if (!m || !MENUS.includes(m as typeof MENUS[number])) return;
      // fly-outs: → or Enter on a "▸" row opens it and moves in, ← goes back to its row; ↑ ↓ stay inside the open one
      // (the keyboard could open a fly-out but never reach its rows: → switched to the next menu)
      const a = document.activeElement as HTMLElement | null;
      const sub = a?.closest<HTMLElement>('.msub-drop');
      if (a?.classList.contains('msub-btn') && (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault(); e.stopPropagation();
        if (a.getAttribute('aria-expanded') !== 'true') a.click();
        requestAnimationFrame(() => a.parentElement?.querySelector<HTMLButtonElement>('.msub-drop button:not(:disabled)')?.focus());
        return;
      }
      if (sub && e.key === 'ArrowLeft') {
        e.preventDefault(); e.stopPropagation();
        const btn = sub.closest('.msub')?.querySelector<HTMLButtonElement>('.msub-btn');
        btn?.click(); btn?.focus();
        return;
      }
      const items = sub ? [...sub.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
        : [...document.querySelectorAll<HTMLButtonElement>('.menu .drop button:not(:disabled)')].filter(b => !b.closest('.msub-drop'));
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopPropagation();
        const n = items.length; if (!n) return;
        items[e.key === 'ArrowDown' ? (i + 1 + n) % n : (i - 1 + n) % n].focus();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault(); e.stopPropagation();
        const k = MENUS.indexOf(m as typeof MENUS[number]);
        openMenu.value = MENUS[(k + (e.key === 'ArrowRight' ? 1 : MENUS.length - 1)) % MENUS.length];
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.menu .drop button:not(:disabled)')?.focus());
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); };
  }, []);
  return (
    <nav class="menu" ref={ref} aria-label={t('shell.mainMenu')}>
      <div class="mark"><Wordmark height={20} /></div>
      {MENUS.map(m => <Menu key={m} name={m} />)}
      <div class="right">
        <UpdatePill />
        {agentSeen.value && <button class={'follow-ai' + (followAI.value ? ' on' : '')} aria-pressed={followAI.value} title={t('shell.followAITip')}
          onClick={() => { followAI.value = !followAI.value; }}><i />{t('shell.followAI')}</button>}
        <span class="docname" title={docTitle.value}>{docTitle.value} · {t(tabs.value.find(tab => tab.id === activeDoc.value)?.example ? 'common.example' : !filePath.value ? 'common.notSaved' : docSaved.value ? 'common.saved' : 'common.edited')}</span>
        <div class="viewsw" role="tablist" aria-label={t('shell.viewMode')}>
          {MODES.map(m => (
            <button key={m} role="tab" aria-selected={viewMode.value === m} class={viewMode.value === m ? 'on' : ''} onClick={() => { viewMode.value = m; }}>{t(m === 'schematic' ? 'shell.schematic' : m === 'analysis' ? 'shell.analysis' : 'shell.split')}</button>
          ))}
        </div>
      </div>
    </nav>
  );
}
