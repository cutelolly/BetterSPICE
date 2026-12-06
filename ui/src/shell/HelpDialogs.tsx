// Keyboard shortcuts and About dialogs.
import { dialog, closeDialog } from '@/state/ui';
import { commandsVersion } from './commands';
import { Shortcuts } from './KeyBindings';
import { appInfo } from '@/agent/desktop-shell';
import { openWebsite, WEBSITE_NAME } from './website';
import { IS_WEB_APP } from '@/web/mode';
import { AboutLegalLinks, LegalPanel, legalView, closeLegalView } from './LegalNotices';
import { tr } from '@/i18n/tr';

/**
 * 渲染 Help 菜单的 About 与 Keyboard shortcuts 对话框。
 * 用途：About 首页显示版本、网站、指定署名和本地法律入口；点击 notices 后在同一对话框内显示 LegalPanel。
 * 背景：Web 与桌面共用该组件，Web 的 notices 链接仍打开 /notices.html，桌面则读取随包资源。
 * 参数：无；当前对话框和法律子视图分别来自 dialog 与 legalView signals。
 * 返回值：当前对话框的 Preact VNode；未打开 About/shortcuts 时返回 null。
 * 异常：不主动抛出；法律文本读取失败由 LegalPanel 显示错误和直接文件链接。
 * 示例：在应用根部渲染 <HelpDialogs />。
 */
export function HelpDialogs() {
  commandsVersion.value;
  if (dialog.value === 'about') {
    return (
      <div class="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
        <div class="dlg about" role="dialog" aria-label={tr('About BetterSPICE')} style={{ width: 'min(760px, 94vw)' }}>
          <div class="dlg-h"><h2>{tr('BetterSPICE')}</h2><span class="x">{tr('Esc to close')}</span></div>
          <div class="about-b" style={{ overflow: 'auto', maxHeight: 'min(74vh, 780px)' }}>
            {legalView.value ? <LegalPanel /> : <>
              <p>{tr('A live circuit simulator with a real MNA engine, accurate SPICE runs through ngspice, a part standard you can fill from a datasheet, and an AI agent that works in the same view you do.')}</p>
              <p class="about-web">{tr('Website:')} <a href="https://bspicesim.com" onClick={e => { e.preventDefault(); void openWebsite(); }}>{WEBSITE_NAME}</a>{tr(', with the live demo, the online manual and the calculators.')}</p>
              {IS_WEB_APP && <p class="about-web">{tr('This is the web app: it holds only the open-licensed part of the model library and no encrypted models.')}</p>}
              <AboutLegalLinks />
              <AboutVersions />
            </>}
          </div>
          <div class="dlg-f"><span class="grow" />{legalView.value && <button class="btn2" onClick={closeLegalView}>{tr('Licence overview')}</button>}<button class="btn2 pri" onClick={closeDialog}>{tr('Close')}</button></div>
        </div>
      </div>
    );
  }
  if (dialog.value !== 'shortcuts') return null;
  return <Shortcuts />;
}

/** Versions of the app, engines and runtime (desktop: from the Tauri `app_info` command, AG14). */
function AboutVersions() {
  const v = appInfo.value;
  const rows: [string, string | undefined][] = [
    [tr('Version'), `${v.version}${v.mode === 'browser' ? ` (${tr('browser')})` : ''}`],
    [tr('Engine'), v.engine],
    ['ngspice', v.ngspice],
    ['WebView2', v.webview],
    ['Tauri', v.tauri],
    [tr('System'), v.os],
    [tr('Settings and parts'), v.configDir],
  ];
  return (
    <table class="about-v muted" style={{ fontSize: '12px', borderCollapse: 'collapse', marginTop: '8px' }}>
      <tbody>{rows.filter(r => r[1]).map(([k, val]) => <tr key={k}><td style={{ paddingRight: '14px', whiteSpace: 'nowrap' }}>{k}</td><td style={{ userSelect: 'text', wordBreak: 'break-all' }}>{val}</td></tr>)}</tbody>
    </table>
  );
}
