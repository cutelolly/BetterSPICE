// The app's own updates (src-tauri/src/update.rs, crates/bs-update): a quiet check after the
// start, an "Update x.y.z" pill in the menu bar when there is one, and one dialog through every step: what changed, the
// download, the check, the install, then Restart. Help > Install patch file takes a patch by hand, no server needed.
// Going back (REL-12): a patch only goes forward, so "Go back to <version>" (the version before the last update this app
// installed, update.rs previous_version) says how to put the earlier full setup over this copy and opens its release page.
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { dialog, openDialog, closeDialog, showToast } from '@/state/ui';
import { isDesktop, tauriInvoke as invoke } from '@/agent/desktop';
import { isBrowserMode } from '@/shell/browserMode';
import { t as tr } from '@/i18n';
import { trf } from '@/i18n/tr';
import { WHATS_NEW } from './whatsnew';

export interface UpdateInfo { version: string; date: string; commit: string; notes: string; prerelease: boolean; package: { asset: string; kind: string; size: number; sha256: string } | null }
interface InstallInfo { file: string; size: number; modified: number }
interface Status { version: string; platform: string; how: string; root: string; access: boolean; repo: string; install?: InstallInfo | null; recovered?: { rolled_back?: string | null; finished?: { version: string; from: string; changed: number } | null; not_put_back?: { version: string; from: string; files: string[] } | null; start_again?: boolean } | null; previous?: string | null }
interface CheckResult { ok: boolean; update: UpdateInfo | null; latest: string; error: string; warning: string; rate_limited?: boolean }
interface PatchInfo { version: string; date: string; commit: string; notes: string; files: number; removed: number; size: number; sha256: string; refusal: string | null; same: boolean }
type Step =
  | { s: 'idle' } | { s: 'checking' } | { s: 'none'; latest: string } | { s: 'error'; error: string }
  | { s: 'found' } | { s: 'work'; stage: 'download' | 'install'; done: number; total: number }
  | { s: 'patch'; path: string; info: PatchInfo }
  | { s: 'restart'; message: string; canRestart: boolean }
  | { s: 'back'; version: string | null };

// Automatic network checks are opt-in. The old key defaulted absent storage to "on", so its value cannot prove consent:
// do not carry it over, even when the previous release had stored "1".
const AUTO_KEY = 'bs.update.auto.opt-in';
export const update = signal<UpdateInfo | null>(null);
const status = signal<Status | null>(null);
const step = signal<Step>({ s: 'idle' });
const warning = signal('');

const mb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB` : `${Math.ceil(n / 1e3)} kB`);
/** 本地时间 YYYY-MM-DD HH:mm；0 或无效值返回空串（界面按“未记录”显示）。 */
function fmtTime(secs: number): string {
  if (!secs) return '';
  const d = new Date(secs * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** the update server's texts are clause fragments ("this copy has no access ... (HTTP 404)"): shown on their own in the
 *  dialog they start with a capital and end with a full stop (HX3-R2) */
export function sentence(t: string): string {
  const s = t.trim();
  if (!s) return s;
  // a text that starts with a file name or path ("data/notes.txt could not be replaced") keeps it as it is spelled (V5)
  const first = s.split(/\s/)[0];
  const c = /[\\/]|^[^\s.]+\.[A-Za-z0-9]{1,5}:?$/.test(first) ? s : s[0].toLocaleUpperCase() + s.slice(1);
  return /[.!?…]$/.test(c) ? c : c + '.';
}
const lines = (t: string) => t.split('\n').map(l => l.trim().replace(/^[-*]\s*/, '')).filter(Boolean);
export const autoCheck = signal((() => { try { return localStorage.getItem(AUTO_KEY) === '1'; } catch { return false; } })());
export function setAutoCheck(on: boolean) { autoCheck.value = on; try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch { /* the choice lasts this run */ } }

async function check(quiet: boolean) {
  if (!quiet) step.value = { s: 'checking' };
  try {
    const r = await invoke<CheckResult>('update_check', { quiet });
    warning.value = r.warning;
    update.value = r.update;
    if (quiet) return;
    if (!r.ok) step.value = { s: 'error', error: r.error };
    else step.value = r.update ? { s: 'found' } : { s: 'none', latest: r.latest };
  } catch (e) { if (!quiet) step.value = { s: 'error', error: String(e) }; else console.warn('update check', e); }
}

/** Menu: Help > Check for updates. */
export function checkForUpdates() { openDialog('update'); void check(false); }
function openFound() { if (step.peek().s !== 'work') step.value = { s: 'found' }; openDialog('update'); }

/** Menu: Help > Install patch file. */
export async function installPatchFile() {
  if (!isDesktop()) { showToast(tr('Patches are for the desktop app')); return; }
  const path = await invoke<string | null>('patch_pick');
  if (!path) return;
  openDialog('update');
  try { step.value = { s: 'patch', path, info: await invoke<PatchInfo>('patch_info', { path }) }; }
  catch (e) { step.value = { s: 'error', error: String(e) }; }
}

async function run(cmd: string, args?: Record<string, unknown>) {
  step.value = { s: 'work', stage: cmd === 'patch_apply' ? 'install' : 'download', done: 0, total: 0 };
  try {
    const r = await invoke<{ restart: boolean; message: string }>(cmd, args);
    update.value = null;
    step.value = { s: 'restart', message: r.message, canRestart: r.restart };
    openDialog('update'); // (Esc may have hidden the dialog while it worked)
  } catch (e) {
    const msg = String(e);
    step.value = msg === 'cancelled' ? { s: 'found' } : { s: 'error', error: msg };
    openDialog('update');
  }
}

/** Once, after the window shows: what the last update left to say, then the quiet check. */
export async function startUpdates() {
  // the window installs updates; a browser tab of the app (browser mode) neither checks nor offers them
  if (!isDesktop() || isBrowserMode()) return;
  const { listen } = await import('@tauri-apps/api/event');
  await listen<{ stage: 'download' | 'install'; done: number; total: number }>('update://progress', ev => {
    if (step.peek().s === 'work') step.value = { s: 'work', ...ev.payload };
  });
  try {
    const st = await invoke<Status>('update_status');
    status.value = st;
    const r = st.recovered;
    if (r?.finished) showToast(trf('Updated to {version} (from {from})', { version: r.finished.version, from: r.finished.from }), 8000);
    // start_again: the running app was the new exe itself, put back on disk while it runs (V5)
    if (r?.rolled_back) showToast(r.start_again
      ? trf('An update to {version} was cut off: the earlier version was put back. Close BetterSPICE and start it again to run it.', { version: r.rolled_back })
      : trf('An update to {version} was cut off: the earlier version was put back', { version: r.rolled_back }), r.start_again ? 15000 : undefined);
    // some files could not be put back yet (V5): the old ones are kept and the next start tries again
    if (r?.not_put_back) showToast(trf('An update to {version} was cut off, and {files} could not be put back yet ({list}). Close BetterSPICE and start it again to finish. If this note comes back, install the full setup of {from}.', {
      version: r.not_put_back.version,
      files: r.not_put_back.files.length === 1 ? tr('one file') : trf('{count} files', { count: r.not_put_back.files.length }),
      list: r.not_put_back.files.map(f => f.split(':')[0]).join(', '),
      from: r.not_put_back.from,
    }), 15000, { kind: 'warn' });
    // No request on a clean or upgraded profile: the user must explicitly enable automatic checks.
    if (autoCheck.peek()) setTimeout(() => { void check(true); }, 2000);
  } catch (e) { console.warn('update status', e); }
}

/** The pill in the menu bar; nothing while there is no newer version. */
export function UpdatePill() {
  const u = update.value;
  if (!u) return null;
  return <button class="update-pill" data-testid="update-pill" title={trf('BetterSPICE {version} is ready to install', { version: u.version })} onClick={openFound}>{tr('Update')} {u.version}</button>;
}

/** How to go back to `v` (the version before the last update), or to any earlier version (null). What the app can do and what
 *  it cannot: it does not download or run an older setup itself, and a patch never goes back. */
/** The last full setup before the releases that hold patches only (on Windows, Debian and Arch). */
const LAST_FULL_SETUP = '0.5.0';

/** 版本时间线（新到旧）。发布日期只取仓库里能查到的记录：1.1.0 见 README 的目录日期，1.0.0 见
 *  docs/release/1.0.0-changes.md；其余版本仓库没有记录日期，如实显示“未记录”。要点取自 What's new，避免另造一份。 */
const RELEASE_DATES: Record<string, string> = {
  '1.1.0': '2026-12-05',
  '1.0.0': '2026-11-28',
};
const TIMELINE_VERSIONS = ['1.1.0', '1.0.0', '0.9.0', '0.8.3', '0.8.2', '0.8.0'];

/** True when version `a` is `b` or older (plain x.y.z numbers). */
function atOrBefore(a: string, b: string): boolean {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d < 0; }
  return true;
}

export function goBackSteps(v: string | null, current: string, platform: string): { lead: string; steps: string[]; after: string } {
  const which = v ?? tr('an earlier version');
  const win = platform.startsWith('windows');
  const mac = platform.startsWith('macos');
  const pkg = mac ? tr('the Mac app (.dmg)') : win ? tr('the setup for Windows (the Full setup if you use the vendor model library from it)') : tr('the package for your system (AppImage, .deb or the Arch package)');
  const uninstall = win ? tr('When it says a newer version is installed, choose Uninstall before installing. In the uninstaller leave Delete the application data unticked, so your settings stay.') : tr('Install it over this copy.');
  // Mac always ships a full app. Elsewhere a version up to 0.5.0 is a full setup too; later ones need 0.5.0 first, then the patch.
  const direct = mac || (v !== null && atOrBefore(v, LAST_FULL_SETUP));
  if (direct) {
    return {
      lead: trf('An update cannot be undone from inside BetterSPICE: a patch only goes forward. To go back to {version}, install its full setup over this copy.', { version: which }),
      steps: [
        trf('Close BetterSPICE. Download {file}{version} from the release page below.', { file: pkg, version: v ? trf(' of {version}', { version: v }) : '' }),
        win ? trf('Run it. {uninstall}', { uninstall }) : tr('Install it the way you installed this copy.'),
        trf('Turn off Check for updates automatically (below, or in the Help menu), or the next daily check offers {version} again.', { version: current }),
      ],
      after: trf('Your circuits are your own files and are not touched. Circuits saved with {current} open in {which}: anything it does not know is ignored there and kept in the file.', { current, which }),
    };
  }
  const patch = win ? `BetterSPICE-${v ?? '<version>'}-Windows-Patch.exe` : `BetterSPICE-${v ?? '<version>'}-Linux-deb-Patch (or -Arch-Patch on Arch)`;
  return {
    lead: trf('An update cannot be undone from inside BetterSPICE: a patch only goes forward. To go back to {version}, install the {base} full setup first, then the patch of {version}.', { version: which, base: LAST_FULL_SETUP }),
    steps: [
      trf('Close BetterSPICE. Download {file} of {base} from the {base} release page on GitHub. Releases since 0.6.0 hold patches only.', { file: pkg, base: LAST_FULL_SETUP }),
      trf('Run the {base} setup. {uninstall}', { base: LAST_FULL_SETUP, uninstall }),
      trf('Then install the patch of {version}: {patch}, from its release page below.', { version: which, patch }),
      trf('Turn off Check for updates automatically (below, or in the Help menu), or the next daily check offers {version} again.', { version: current }),
    ],
    after: trf('Your circuits are your own files and are not touched. Circuits saved with {current} open in {which}: anything it does not know is ignored there and kept in the file.', { current, which }),
  };
}

function Notes({ text }: { text: string }) {
  const l = lines(text);
  if (!l.length) return null;
  return <ul class="update-notes">{l.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}

/** 一组“名称: 值”的版本信息行，长值（文件名、提交号）在对话框内换行。 */
function Meta({ rows }: { rows: [string, preact.ComponentChildren][] }) {
  return <dl class="update-meta">{rows.map(([label, value], i) => <div key={i}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

/** SHA-256：完整显示并可复制；取不到时不伪造，直接写“不可用”并说明原因。 */
function Sha({ value, hint }: { value: string; hint: string }) {
  const copy = () => {
    const p = navigator.clipboard?.writeText(value);
    if (p) void p.then(() => showToast(tr('Copied the values.')), () => showToast(tr('Could not copy to the clipboard.'), 4000, { kind: 'warn' }));
    else showToast(tr('Could not copy to the clipboard.'), 4000, { kind: 'warn' });
  };
  return <>
    {value
      ? <div class="update-sha-row"><code class="update-sha" data-testid="update-sha">{value}</code><button class="btn2 sm" onClick={copy}>{tr('updates.copy')}</button></div>
      : <p class="update-sha-missing" data-testid="update-sha">{tr('updates.shaUnavailable')}</p>}
    <p class="muted update-sha-hint">{hint}</p>
  </>;
}

/** 各版本的发布时间与要点；列表在对话框内滚动，内容复用 What's new 的标题。 */
function Timeline() {
  return <section class="update-history">
    <h3>{tr('updates.timeline')}</h3>
    <ul class="update-timeline">
      {TIMELINE_VERSIONS.map(v => {
        const rel = WHATS_NEW.find(w => w.version === v);
        const points = (rel?.items ?? []).slice(0, 2).map(i => tr(i.title)).join(' · ');
        return <li key={v}>
          <span class="ut-ver">{v}</span>
          <span class="ut-date">{RELEASE_DATES[v] || tr('updates.dateUnknown')}</span>
          <span class="ut-note">{points}</span>
        </li>;
      })}
    </ul>
  </section>;
}

export function UpdateDialog() {
  useEffect(() => { if (dialog.value === 'update' && status.peek() === null && isDesktop()) void invoke<Status>('update_status').then(s => { status.value = s; }).catch(() => {}); }, []);
  if (dialog.value !== 'update') return null;
  const st = step.value, cur = status.value, u = update.value;
  const busy = st.s === 'work' || st.s === 'checking';
  const close = () => { closeDialog(); if (st.s !== 'work') step.value = { s: 'idle' }; };
  let body: preact.ComponentChildren = null, foot: preact.ComponentChildren = null;
  const closeBtn = (pri = false) => <button class={'btn2' + (pri ? ' pri' : '')} onClick={close}>{tr('updates.close')}</button>;
  const patchBtn = <button class="btn2" onClick={() => { void installPatchFile(); }}>{tr('updates.installPatch')}</button>;
  // the way back, offered while nothing is being installed
  const prev = cur?.previous ?? null;
  const backLine = (st.s === 'none' || st.s === 'error' || st.s === 'found') && cur
    ? <p class="muted update-back">{prev ? trf('You had {version} before the last update.', { version: prev }) : tr('Earlier versions stay on the releases page.')} <button class="btn2 sm" data-testid="update-back" onClick={() => { step.value = { s: 'back', version: prev }; }}>{prev ? trf('Go back to {version}…', { version: prev }) : tr('Go back to an earlier version…')}</button></p>
    : null;
  // 当前副本的信息：版本、发布日期（仅仓库有记录时）、渠道、安装文件与构建时间。构建标识没有来源时如实写“未记录”。
  const inst = cur?.install ?? null;
  const currentRows: [string, preact.ComponentChildren][] = [];
  if (cur) {
    currentRows.push([tr('updates.version'), cur.version]);
    if (RELEASE_DATES[cur.version]) currentRows.push([tr('updates.releaseDate'), RELEASE_DATES[cur.version]]);
    currentRows.push([tr('updates.channel'), tr('updates.channelStable')]);
    currentRows.push([tr('updates.installFile'), inst?.file ? `${inst.file} · ${mb(inst.size)}` : tr('updates.unrecorded')]);
    currentRows.push([tr('updates.buildTime'), fmtTime(inst?.modified ?? 0) || tr('updates.unrecorded')]);
    currentRows.push([tr('updates.buildId'), tr('updates.unrecorded')]);
  }
  if (st.s === 'checking' || st.s === 'idle') {
    body = <p>{tr('updates.checking')}</p>; foot = closeBtn();
  } else if (st.s === 'none') {
    body = <>
      <p>{tr('updates.newest', { version: cur?.version ?? st.latest })}</p>
      <Meta rows={currentRows} />
      <div class="update-sha-block">
        <div class="update-sha-label">{tr('updates.sha256')}</div>
        <Sha value="" hint={tr('updates.shaHintCurrent')} />
      </div>
      <Timeline />
    </>;
    foot = <>{patchBtn}{closeBtn(true)}</>;
  } else if (st.s === 'error') {
    body = <>
      <p class="update-err" role="alert">{sentence(st.error)}</p>
      <Meta rows={currentRows} />
      <div class="update-sha-block">
        <div class="update-sha-label">{tr('updates.sha256')}</div>
        <Sha value="" hint={tr('updates.shaHintCurrent')} />
      </div>
      <Timeline />
    </>;
    foot = <>{patchBtn}{closeBtn(true)}</>;
  } else if (st.s === 'found' && u) {
    const pkg = u.package;
    const nix = cur?.how === 'nix';
    const rows: [string, preact.ComponentChildren][] = [
      [tr('updates.version'), u.version],
      [tr('updates.releaseDate'), u.date || tr('updates.unrecorded')],
      [tr('updates.buildId'), u.commit ? u.commit.slice(0, 8) : tr('updates.unrecorded')],
      [tr('updates.channel'), u.prerelease ? tr('updates.channelTest') : tr('updates.channelStable')],
    ];
    if (pkg) rows.push([tr('updates.package'), `${pkg.asset} · ${mb(pkg.size)}`]);
    body = <>
      <p>{tr('BetterSPICE')} <b>{u.version}</b> {tr('is ready')}{u.date ? ` (${u.date})` : ''}{tr('. You have')} {cur?.version}.{u.prerelease ? ' This is a test build.' : ''}</p>
      <Meta rows={rows} />
      <div class="update-sha-block">
        <div class="update-sha-label">{tr('updates.sha256')}</div>
        <Sha value={pkg?.sha256 ?? ''} hint={tr('updates.shaHintDownload')} />
      </div>
      <Notes text={u.notes} />
      {pkg ? <p class="muted">{pkg.kind === 'patch' ? trf('A patch of {size}: only what changed. Your circuits, settings and the model library stay.', { size: mb(pkg.size) }) : pkg.kind === 'setup' ? trf('This copy is too old for a patch: the full setup, {size}, opens on screen.', { size: mb(pkg.size) }) : trf('{size} to download.', { size: mb(pkg.size) })}</p>
        : nix ? <p class="muted">{tr("This copy is installed through Nix, whose files can't be changed from here. The release's flake or closure updates it: see the NixOS README in the release.")}</p>
          : <p class="muted">{tr('There is no package for this kind of install (')}{cur?.platform}).</p>}
      <Timeline />
    </>;
    foot = <>{closeBtn()}{pkg && <button class="btn2 pri" data-testid="update-go" onClick={() => { void run('update_install'); }}>{pkg.kind === 'setup' ? tr('Download and open setup') : tr('Update')}</button>}</>;
  } else if (st.s === 'work') {
    // a percent only where the total is known: rounded down and held under 100 while the work goes on (the dialog moves on
    // when it is done); while the signature and the files are checked there is no total, so the bar says "busy", not 0 %
    const known = st.total > 0;
    const pct = known ? Math.min(99, Math.floor(100 * st.done / st.total)) : null;
    body = <>
      <p>{st.stage === 'download' ? tr('updates.downloading') : known ? tr('updates.installing') : tr('updates.checkingFiles')}{known ? ` ${mb(st.done)} of ${mb(st.total)} · ${pct} %` : '…'}</p>
      <div class={'update-bar' + (known ? '' : ' indet')} role="progressbar" aria-busy={!known} aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}><i style={{ width: known ? `${pct}%` : '30%' }} /></div>
      <p class="muted">{tr('updates.keepWorking')}</p>
    </>;
    foot = st.stage === 'download' ? <button class="btn2" onClick={() => { void invoke('update_cancel'); }}>{tr('updates.cancel')}</button> : null;
  } else if (st.s === 'patch') {
    const i = st.info;
    const rows: [string, preact.ComponentChildren][] = [
      [tr('updates.version'), i.version],
      [tr('updates.releaseDate'), i.date || tr('updates.unrecorded')],
      [tr('updates.buildId'), i.commit ? i.commit.slice(0, 8) : tr('updates.unrecorded')],
      [tr('updates.package'), `${mb(i.size)} · ${trf('{count} files', { count: i.files })}`],
    ];
    body = <>
      <p>{tr('Patch to')} <b>{i.version}</b>{i.date ? ` (${i.date})` : ''}: {i.files} {tr('files,')} {mb(i.size)} {tr('once unpacked. You have')} {cur?.version}.</p>
      <Meta rows={rows} />
      <div class="update-sha-block">
        <div class="update-sha-label">{tr('updates.sha256')}</div>
        <Sha value={i.sha256} hint={tr('updates.shaHintLocal')} />
      </div>
      <Notes text={i.notes} />
      {i.refusal ? <p class="update-err" role="alert">{sentence(i.refusal)} {tr('Nothing will be changed.')}</p>
        : <p class="muted">{i.same ? tr('This copy already has this version: only files that differ are replaced.') : tr('Your circuits, settings and the model library stay. If anything goes wrong, every file is put back.')}</p>}
      <Timeline />
    </>;
    foot = <>{closeBtn()}{!i.refusal && <button class="btn2 pri" data-testid="patch-go" onClick={() => { void run('patch_apply', { path: st.path }); }}>{tr('updates.install')}</button>}</>;
  } else if (st.s === 'back') {
    const g = goBackSteps(st.version, cur?.version ?? 'this version', cur?.platform ?? '');
    body = <>
      <p>{g.lead}</p>
      <ol class="update-steps">{g.steps.map((x, i) => <li key={i}>{x}</li>)}</ol>
      <p class="muted">{g.after}</p>
    </>;
    foot = <>{closeBtn()}<button class="btn2 pri" data-testid="update-back-open" onClick={() => { void invoke<string>('open_release_page', { version: st.version }).then(u => showToast(tr('updates.openedRelease', { url: u }), 6000)).catch(e => showToast(tr('updates.releaseDidNotOpen', { error: String(e) }), 8000, { kind: 'error' })); }}>{st.version ? trf('Open the {version} release page', { version: st.version }) : tr('Open the releases page')}</button></>;
  } else if (st.s === 'restart') {
    body = <p role="status">{st.message}. {st.canRestart ? tr('updates.startAgain') : ''}</p>;
    foot = st.canRestart ? <>{closeBtn()}<button class="btn2 pri" data-testid="update-restart" onClick={() => { void invoke('update_restart'); }}>{tr('updates.restart')}</button></> : closeBtn(true);
  } else { foot = closeBtn(true); }
  return (
    <div class="backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) close(); }}>
      <div class="dlg update" role="dialog" aria-label={tr('updates.aria')} data-close-disabled={busy ? '' : undefined}>
        <div class="dlg-h"><h2>{tr('updates.title')}</h2>{!busy && <span class="x">{tr('Esc to close')}</span>}</div>
        <div class="about-b">
          {body}
          {warning.value && <p class="muted">{sentence(warning.value)}</p>}
          {backLine}
        </div>
        <div class="dlg-f">
          <label class="update-auto"><input type="checkbox" checked={autoCheck.value} onChange={e => setAutoCheck((e.currentTarget as HTMLInputElement).checked)} /> {tr('updates.autoCheck')}</label>
          <span class="grow" />{foot}
        </div>
      </div>
    </div>
  );
}
