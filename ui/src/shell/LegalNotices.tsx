// 桌面与 Web 共用的本地法律资源入口。桌面通过应用内阅读器查看随包文本，Web 保留
// /notices.html 完整页面；所有文件都来自 ui/public/legal，不依赖外网。
import { signal } from '@preact/signals';
import { openDialog } from '@/state/ui';
import { IS_WEB_APP } from '@/web/mode';
import { tr } from '@/i18n/tr';

/** 指定署名行；必须作为一个完整字符串显示在 About 的 Appropriate Legal Notices 中。 */
export const ATTRIBUTION = 'Based on BetterSPICE, https://github.com/arwidcool/BetterSPICE';
/** 主许可文本路径，相对于站点 base，不含前导斜杠。 */
export const PRIMARY_LICENSE_PATH = 'legal/BetterSPICE-LICENSE.txt';
/** 第三方通知 manifest 路径，供应用内索引和打包校验使用。 */
export const LEGAL_MANIFEST_PATH = 'legal/manifest.json';

interface LegalFile {
  id: string;
  file: string;
  path: string;
  name: string;
  licence: string;
  bytes: number;
  sha256: string;
}

interface LegalGap {
  name: string;
  version: string;
  licence: string | null;
  repository: string | null;
}

interface LegalManifest {
  attribution: string;
  licenseSummary: string;
  files: LegalFile[];
  modelLedger?: { files: number; bytes: number };
  rust?: { target: string | null; packages: unknown[]; missingFiles: LegalGap[] };
  gaps: string[];
}

type LegalView =
  | { kind: 'index'; status: 'loading' }
  | { kind: 'text'; title: string; path: string; status: 'loading' }
  | { kind: 'index'; status: 'ready'; manifest: LegalManifest }
  | { kind: 'text'; title: string; path: string; status: 'ready'; text: string }
  | { kind: 'error'; message: string };

/** 当前 About 内的法律视图；null 表示 About 首页。模块级 signal 让命令和按钮共用同一状态。 */
export const legalView = signal<LegalView | null>(null);
let requestSerial = 0;

/**
 * 生成随应用发布的法律资源 URL。
 * 用途：兼容 Web 子路径部署和桌面 Tauri 的根路径资源加载。
 * 背景：现有 catalog/fetch 代码使用 import.meta.env.BASE_URL；这里保持一致，避免在子路径下 404。
 * 参数：relativePath 为例如 `legal/manifest.json` 的站点相对路径。
 * @param {string} relativePath 相对站点 base 的资源路径。
 * 返回值：以 `/` 结尾 base 拼接后的相对 URL 字符串。
 * 异常：不主动抛出；BASE_URL 缺失时按 `/` 处理。
 * 示例：legalAsset('legal/BetterSPICE-LICENSE.txt') 在默认部署返回 `/legal/BetterSPICE-LICENSE.txt`。
 */
export function legalAsset(relativePath: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  return `${base}${relativePath.replace(/^\/+/, '')}`;
}

/**
 * 读取本地法律文本并切换到文本视图。
 * 用途：在桌面窗口内离线显示主许可、ngspice、pxfm-fma 和模型许可文件。
 * 背景：使用 fetch 读取同源静态资源，不需要新增 Rust 命令、文件系统权限或外部网络。
 * 参数：title 为阅读器标题；relativePath 为 legal 目录内或其子目录的相对文件路径。
 * @param {string} title 文本视图标题。
 * @param {string} relativePath 本地法律文本路径。
 * 返回值：Promise<void>；结果写入 legalView，过期请求会被忽略。
 * 异常：网络/HTTP/文本读取失败时把错误写入 legalView，不向全局抛出未处理 Promise。
 * 示例：void openLegalText('BetterSPICE', PRIMARY_LICENSE_PATH)。
 */
export async function openLegalText(title: string, relativePath: string): Promise<void> {
  const serial = ++requestSerial;
  const path = relativePath.replace(/^\/+/, '');
  legalView.value = { kind: 'text', title, path, status: 'loading' };
  try {
    const response = await fetch(legalAsset(path));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (serial !== requestSerial) return;
    legalView.value = { kind: 'text', title, path, status: 'ready', text };
  } catch (error) {
    if (serial !== requestSerial) return;
    legalView.value = { kind: 'error', message: `Could not read ${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * 打开第三方 notices 索引并读取 manifest。
 * 用途：桌面“Licences and notices”命令和 About 链接的统一入口。
 * 背景：manifest 由 tools/model-index/third-party-notices.mjs 生成，包含真实依赖包数及缺口；
 * Web 仍打开完整 /notices.html，不使用这个简化索引替代模型来源详情。
 * 参数：无。
 * 返回值：Promise<void>；manifest 内容或错误写入 legalView。
 * 异常：JSON/HTTP 读取失败时显示错误和直接文件链接，不伪造依赖清单。
 * 示例：void openLegalIndex()。
 */
export async function openLegalIndex(): Promise<void> {
  if (IS_WEB_APP) {
    window.open('/notices.html', '_blank', 'noopener');
    return;
  }
  const serial = ++requestSerial;
  legalView.value = { kind: 'index', status: 'loading' };
  try {
    const response = await fetch(legalAsset(LEGAL_MANIFEST_PATH));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = await response.json() as LegalManifest;
    if (serial !== requestSerial) return;
    legalView.value = { kind: 'index', status: 'ready', manifest };
  } catch (error) {
    if (serial !== requestSerial) return;
    legalView.value = { kind: 'error', message: `Could not read ${LEGAL_MANIFEST_PATH}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * 从 Help 菜单打开 About 并进入 notices。
 * 用途：复用现有 `help.notices` 命令，使桌面与 Web 的 Help 菜单行为一致。
 * 背景：Web 直接打开新标签；桌面必须先打开 About 对话框，再显示离线索引。
 * 参数：无。
 * 返回值：void；异步读取由 openLegalIndex 自行处理异常。
 * 异常：openDialog 不抛错；openLegalIndex 的 Promise 被显式忽略但其内部已捕获读取异常。
 * 示例：{ id: 'help.notices', run: openNoticesCommand }。
 */
export function openNoticesCommand(): void {
  if (!IS_WEB_APP) {
    legalView.value = null;
    openDialog('about');
  }
  void openLegalIndex();
}

/**
 * 关闭法律阅读器并返回 About 首页。
 * 用途：提供 Back 按钮，不关闭整个 About，也不影响当前电路。
 * 参数：无。
 * 返回值：void。
 * 异常：无。
 * 示例：<button onClick={closeLegalView}>Back</button>。
 */
export function closeLegalView(): void {
  requestSerial++;
  legalView.value = null;
}

/**
 * About 首页的法律声明与入口。
 * 用途：显示指定署名、AGPL v3 + Commons Clause + Section 7、无保证说明及主许可/notices 链接。
 * 背景：Web 保留原有 data-about-notices 外链；桌面点击同一选择器时改为应用内查看。
 * 参数：web 为 true 时使用 Web 的 /notices.html；测试可显式传入以覆盖两种模式。
 * @param {{web?: boolean}} [props] web 控制是否使用 Web 外链；缺省取当前运行模式。
 * 返回值：Preact VNode 段落集合（单个 fragment）。
 * 异常：不主动抛出；事件处理只阻止默认导航并调用已捕获异常的读取函数。
 * 示例：<AboutLegalLinks web={false} />。
 */
export function AboutLegalLinks(props: { web?: boolean }) {
  const web = props.web ?? IS_WEB_APP;
  const openLocal = (event: MouseEvent, title: string, path: string) => {
    if (web) return;
    event.preventDefault();
    void openLegalText(title, path);
  };
  const openNotices = (event: MouseEvent) => {
    if (web) return;
    event.preventDefault();
    void openLegalIndex();
  };
  return (
    <>
      <p class="about-attribution" data-about-attribution style={{ userSelect: 'text', overflowWrap: 'anywhere' }}>{ATTRIBUTION}</p>
      <p class="about-license-summary">{tr('License: GNU AGPL v3, with the Commons Clause License Condition v1.0 and additional Section 7 terms. No warranty is provided to the extent permitted by applicable law. The program is supplied “as is”, without warranty of any kind.')}</p>
      <p class="about-legal-links" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 8px' }}>
        <a href={legalAsset(PRIMARY_LICENSE_PATH)} data-about-license onClick={e => openLocal(e, 'BetterSPICE licence', PRIMARY_LICENSE_PATH)}>{tr('Main licence (AGPL v3, Commons Clause and Section 7)')}</a>
        {' · '}
        <a href={web ? '/notices.html' : legalAsset(LEGAL_MANIFEST_PATH)} target={web ? '_blank' : undefined} rel={web ? 'noopener' : undefined} data-about-notices onClick={openNotices}>{tr('Licences and notices')}</a>
        {' · '}
        <a href={legalAsset('legal/ngspice-COPYING.txt')} data-about-ngspice onClick={e => openLocal(e, 'ngspice licence', 'legal/ngspice-COPYING.txt')}>{tr('ngspice licence')}</a>
      </p>
    </>
  );
}

/**
 * 法律文本/索引阅读器。
 * 用途：在 About 对话框中显示离线文本、固定第三方入口、Rust 汇总和真实许可缺口。
 * 背景：不将数百个 crate 包直接渲染到 DOM；索引只显示摘要和缺口，完整原文在 RUST-CRATES.txt。
 * 参数：无；读取 legalView signal。
 * 返回值：当前视图的 Preact VNode；legalView 为 null 时返回 null。
 * 异常：manifest 字段缺失时使用安全默认值，文本内容以 pre 原样显示。
 * 示例：if (legalView.value) return <LegalPanel />。
 */
export function LegalPanel() {
  const view = legalView.value;
  if (!view) return null;
  const back = <p><button class="btn2" data-legal-back onClick={closeLegalView}>{tr('Back to About')}</button></p>;
  if (view.kind === 'error') {
    return <div class="legal-panel" data-legal-error>{back}<p>{view.message}</p><p><a href={legalAsset(PRIMARY_LICENSE_PATH)}>{tr('Open the main licence directly')}</a></p></div>;
  }
  if (view.kind === 'text') {
    return (
      <div class="legal-panel" data-legal-text={view.path}>
        {back}<h3>{view.title}</h3>
        {view.status === 'loading' ? <p>{tr('Loading local licence text…')}</p> : <pre data-legal-content style={{ whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: '52vh', font: '12px/1.45 ui-monospace, Consolas, monospace', userSelect: 'text' }}>{view.text}</pre>}
      </div>
    );
  }
  if (view.status === 'loading') return <div class="legal-panel" data-legal-index>{back}<p>{tr('Loading local notices…')}</p></div>;
  const manifest = view.manifest;
  const rust = manifest.rust;
  return (
    <div class="legal-panel" data-legal-index>
      {back}
      <h3>{tr('Licences and third-party notices')}</h3>
      <p>{manifest.licenseSummary}</p>
      <h4>{tr('Included components')}</h4>
      <ul>
        {manifest.files.map(file => <li key={file.id}><a href={legalAsset(`legal/${file.path}`)} data-legal-file={file.id} onClick={e => { e.preventDefault(); void openLegalText(file.name, `legal/${file.path}`); }}>{file.name}</a> ({file.licence})</li>)}
      </ul>
      <h4>{tr('Desktop Rust dependencies and model ledger')}</h4>
      <p>{rust?.packages.length ?? 0} {tr('locked normal/build Rust packages are indexed.')} <a href={legalAsset('legal/RUST-CRATES.txt')} data-legal-rust onClick={e => { e.preventDefault(); void openLegalText('Rust crate licences', 'legal/RUST-CRATES.txt'); }}>{tr('Open the complete Rust licence texts')}</a>.</p>
      <p><a href={legalAsset('legal/model-licenses/sources.json')} data-legal-sources onClick={e => { e.preventDefault(); void openLegalText('Model licence ledger', 'legal/model-licenses/sources.json'); }}>{tr('Model-source licence ledger')}</a> {tr('and')} <a href={legalAsset('legal/model-licenses/README.md')} data-legal-ledger-readme onClick={e => { e.preventDefault(); void openLegalText('Model licence ledger notes', 'legal/model-licenses/README.md'); }}>{tr('evidence notes')}</a>{tr('. Unknown and not-allowed sources remain excluded from the web catalog.')}</p>
      {!!manifest.gaps.length && <>
        <h4>{tr('Licence-text gaps (')}{manifest.gaps.length})</h4>
        <p>{tr('These dependency packages declare an SPDX licence but did not include a complete licence text in the local crate package. They are not marked as audited:')}</p>
        <ul data-legal-gaps>{manifest.gaps.map(gap => <li key={gap}>{gap}</li>)}</ul>
      </>}
    </div>
  );
}
