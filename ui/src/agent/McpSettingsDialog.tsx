// Tools > MCP / Agent connections: inspect BetterSPICE's own local control API and copy a client configuration.
// This dialog never edits external MCP client config files and does not manage third-party MCP servers.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { closeDialog, showToast } from '@/state/ui';
import { tr, trf } from '@/i18n/tr';
import { isDesktop, tauriInvoke } from './desktop';
import {
  filterLogEntries, formatLogTime, logsToClipboardText, parseLogEntries, redactLogSecrets,
  type LogCategory, type LogSource,
} from './mcpLogs';
import './mcp-settings.css';

/** BetterSPICE's own persisted Agent settings; keys match Rust `AgentSettings` with serde camelCase. */
interface AgentSettings {
  /** Whether the listener starts with the app and whether Apply should run it after a port/enabled change. */
  enabled: boolean;
  /** Saved loopback TCP port, before any BSPICE_PORT process override. */
  port: number;
  /** Command or absolute executable path used in the copied MCP client configuration. */
  command: string;
  /** Agent display name passed through BSPICE_AGENT_NAME. */
  agentName: string;
}

/** One live Agent/CLI socket as reported by Hub::client_list; never contains the token or request payloads. */
interface McpClient {
  /** Hub connection id, useful only as a stable React key while this socket remains connected. */
  id: number;
  /** Editor-facing display name, e.g. the configured BSPICE_AGENT_NAME. */
  agent: string;
  /** MCP implementation name from initialize/_meta, or "bspice app" for one-shot CLI calls. */
  clientName: string | null;
  /** Reported implementation version, when available. */
  clientVersion: string | null;
  /** False only during the short unauthenticated handshake window. */
  authenticated: boolean;
  /** "url", "bearer" or "jsonrpc"; null before authentication. */
  authSource: string | null;
  /** Whether the client subscribed to editor events. */
  subscribed: boolean;
  /** Subscribed event names; "*" means all events. */
  subscriptions: string[];
  /** Whole seconds since the socket connected. */
  connectedSeconds: number;
  /** Loopback ephemeral peer port, useful for distinguishing duplicate client names. */
  peerPort: number | null;
  /** "cli" for bspice app, otherwise "mcp". */
  kind: 'cli' | 'mcp';
}

/** Result of the explicit reveal command; deliberately separate from the polled status object. */
interface RevealedToken {
  token: string;
  fingerprint: string;
  path: string;
}

/** Live status returned by `agent_settings_get`, `agent_settings_apply` and `agent_control`. */
/** `diagnostic_log_read` 返回的固定日志文件快照，字段与 Rust 序列化一致。 */
interface LogSnapshot {
  /** 当前读取的日志文件完整路径。 */
  path: string;
  /** 最近若干行原文。 */
  content: string;
  /** 文件是否存在；不存在时 content 为空，但不是读取错误。 */
  exists: boolean;
  /** 是否因行数上限省略了更早的内容。 */
  truncated: boolean;
  /** 文件总行数。 */
  totalLines: number;
  /** 最后修改时间的 Unix 秒。 */
  modifiedSecs: number | null;
}

/** 顶部主页签：连接管理、全部日志、MCP/Agent 记录、错误与警告。 */
type MainTab = 'connection' | 'all' | 'mcp' | 'issues';

interface AgentStatus {
  /** Actual accept-loop state; false after Stop and during a failed bind. */
  listening: boolean;
  /** Actual bound port, or null while stopped. */
  port: number | null;
  /** Number of currently connected WebSocket clients, including unauthenticated sockets. */
  agents: number;
  /** Non-secret live connection rows, oldest connection first. */
  clients: McpClient[];
  /** SHA-256 prefix used to recognize which token generation is active without revealing it. */
  tokenFingerprint: string | null;
  /** Whether the editor bridge in this window has reported ready. */
  uiReady: boolean;
  /** Token file location. The token value itself is never returned. */
  tokenPath: string | null;
  /** Port persisted in agent-api.json. */
  savedPort: number;
  /** Effective requested port after a valid BSPICE_PORT override. */
  configuredPort: number;
  /** Present when this process was launched with BSPICE_PORT. */
  portOverride: number | null;
  /** Invalid BSPICE_PORT explanation, if any. */
  envError: string | null;
  /** Location of BetterSPICE's own agent-api.json. */
  settingsPath: string;
  /** Existing settings-file parse/validation problem; the file is not overwritten automatically. */
  configError: string | null;
  /** True only while initial Hub construction is still in progress. */
  starting?: boolean;
  /** 用户保存的“随应用启动”偏好；false 表示主动关闭，不应被视为连接故障。 */
  enabled?: boolean;
  /** Most recent bind, token or settings-write error. Cleared after a successful start/apply. */
  error: string | null;
  /** Present only in agent_settings_get after the file was loaded successfully. */
  settings?: AgentSettings;
}

/**
 * Format a connection duration without timers per row; the parent's 3-second poll supplies fresh values.
 *
 * @param seconds Whole seconds from Hub.
 * @returns Short localized-independent duration such as `42s`, `12m`, `2h 05m`.
 */
function formatConnectedTime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** Default candidate used before asynchronous settings arrive; mirrors the Rust defaults. */
const FALLBACK_SETTINGS: AgentSettings = { enabled: true, port: 47800, command: 'bspice', agentName: 'MCP Client' };

/**
 * Copy text to the clipboard, falling back to selecting a hidden/visible input when the Clipboard API is unavailable.
 *
 * Background: desktop WebView2 may deny asynchronous clipboard access in some configurations. The caller supplies the
 * snippet textarea so the legacy `document.execCommand('copy')` path can still work. This function does not log the
 * text; the MCP snippet intentionally contains no token.
 *
 * @param text The exact UTF-8 text to copy; may contain JSON indentation and Windows backslashes.
 * @param field Optional textarea/input used only for the legacy selection-and-copy fallback.
 * @returns A promise resolving to true when either copy path reports success, otherwise false.
 * @example
 * const ok = await copyText('{"mcpServers":{}}', snippetRef.current);
 * if (!ok) showToast(tr('Copy failed: select the text and press Ctrl+C'));
 */
async function copyText(text: string, field: HTMLTextAreaElement | HTMLInputElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the input-based path; denial of the modern API is not yet a copy failure.
  }
  try {
    if (!field) return false;
    // Preact may not have flushed a newly revealed token into the controlled input yet. Supply the exact text for
    // the synchronous legacy copy, then restore the old DOM value; the pending render will establish the final one.
    const previous = field.value;
    const restore = previous !== text;
    if (restore) field.value = text;
    field.focus();
    field.select();
    const copied = document.execCommand('copy');
    if (restore) field.value = previous;
    return copied;
  } catch {
    return false;
  }
}

/**
 * Build the standard MCP client JSON for launching `bspice mcp` as a stdio server.
 *
 * Background: `bspice mcp` reads the token from the same per-user file as the desktop app and connects to the loopback
 * control API. `BSPICE_PORT` is included only when it differs from the saved port? No: it is always included so the
 * client follows the dialog's effective port even when the server was started with an environment override. The
 * token is deliberately absent: putting it in a client config would duplicate a full-control secret.
 *
 * @param settings Current command and Agent display name.
 * @param port Effective control-API port that the CLI should connect to, from live status/configuredPort.
 * @returns Pretty-printed JSON string containing one `betterspice` server entry.
 * @example
 * const json = mcpJson({ command: 'bspice', agentName: 'MCP Client' }, 47800);
 * // Paste into a client that accepts {"mcpServers": {...}}.
 */
export function buildMcpJson(settings: AgentSettings, port: number): string {
  return JSON.stringify({
    mcpServers: {
      betterspice: {
        command: settings.command,
        args: ['mcp'],
        env: {
          BSPICE_PORT: String(port),
          BSPICE_AGENT_NAME: settings.agentName,
        },
      },
    },
  }, null, 2);
}

/**
 * Convert an unknown caught value into a readable message without exposing a stack trace.
 *
 * @param error Any value thrown by Tauri invoke, fetch-like code or local validation.
 * @returns The Error.message for Error objects, otherwise the string representation.
 * @example
 * setError(errorMessage(e));
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * MCP management dialog for BetterSPICE's own local service and client snippet.
 *
 * Background: desktop-only Tauri commands provide live status and lifecycle actions. The dialog polls every three
 * seconds while open so Agent counts and bridge readiness update without a websocket subscription. All mutations are
 * serialized by `busy` in the UI and by a lifecycle mutex in Rust. The component never reads or writes external MCP
 * client configuration and never displays the token value.
 *
 * @returns A Preact dialog section; in a plain browser it explains that desktop is required and offers Close.
 * @example
 * {dialog.value === 'mcp' && <Modal><McpSettingsDialog /></Modal>}
 */
export function McpSettingsDialog() {
  const [settings, setSettings] = useState<AgentSettings>(FALLBACK_SETTINGS);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState<boolean | null>(null);
  const [revealedToken, setRevealedToken] = useState('');
  const [tokenCopied, setTokenCopied] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [mainTab, setMainTab] = useState<MainTab>('connection');
  const [logSource, setLogSource] = useState<LogSource>('current');
  const [logQuery, setLogQuery] = useState('');
  const [logSnapshot, setLogSnapshot] = useState<LogSnapshot | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState('');
  const [logCopied, setLogCopied] = useState(false);
  const snippet = useRef<HTMLTextAreaElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);
  const logCopyField = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);
  /** 上一次由轮询失败写入的错误；下一次轮询成功时只清除它，不擦除操作错误。 */
  const pollError = useRef('');

  /**
   * Load settings plus live runtime status from Rust.
   *
   * Background: invoked on mount, by the Refresh button and by the polling effect. It deliberately does not overwrite
   * the user's in-progress form on every poll: only the first successful load or an explicit after-save refresh may
   * replace it. Poll failures are shown but do not clear the last known status.
   *
   * @param applyForm When true, replace form fields with persisted settings; polling passes false.
   * @returns A promise that resolves after the IPC call and state updates; errors are stored in the dialog.
   * @example
   * await refresh(true); // initial load
   */
  async function refresh(applyForm: boolean): Promise<void> {
    try {
      const result = await tauriInvoke<AgentStatus>('agent_settings_get');
      if (!alive.current) return;
      setStatus(result);
      if (result.settings && applyForm) setSettings(result.settings);
      // 轮询成功时只清除“上一次轮询失败”留下的错误，保留 start/apply/rotate 的操作错误：
      // 否则一次网络抖动会让错误提示永久粘滞，或者轮询反过来擦掉用户刚看到的操作失败原因。
      const next = result.configError || result.envError || '';
      setError(previous => (previous && previous !== pollError.current ? previous : next));
      pollError.current = next;
    } catch (e) {
      const message = errorMessage(e);
      pollError.current = message;
      if (alive.current) setError(message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    if (!isDesktop()) {
      setLoading(false);
      setError(tr('MCP connection management is available in the BetterSPICE desktop app.'));
      return () => { alive.current = false; };
    }
    void refresh(true);
    const timer = window.setInterval(() => { void refresh(false); }, 3000);
    return () => { alive.current = false; window.clearInterval(timer); };
  }, []);

  /**
   * 从桌面端重新读取当前或上一份应用日志。
   *
   * 只有用户打开日志页、切换日志文件或点击刷新时才调用，避免连接状态轮询同时频繁读取文件。
   * 读取失败会单独显示在日志页，不会覆盖连接设置区域的错误，也不会清空上一次成功读取的内容。
   *
   * @param source current 为当前日志，previous 为轮转后的上一份日志。
   * @returns 无返回值；结果写入 logSnapshot/logError。
   */
  async function loadLogs(source: LogSource = logSource): Promise<void> {
    if (!isDesktop() || logLoading) return;
    setLogLoading(true);
    setLogError('');
    try {
      const result = await tauriInvoke<LogSnapshot>('diagnostic_log_read', { source, lines: 2000 });
      if (!alive.current) return;
      setLogSnapshot(result);
      setLogCopied(false);
    } catch (e) {
      if (alive.current) setLogError(errorMessage(e));
    } finally {
      if (alive.current) setLogLoading(false);
    }
  }

  /** 首次切入任一日志页时读取；之后仅在用户主动刷新或切换来源时更新。 */
  useEffect(() => {
    if (mainTab !== 'connection' && !logSnapshot && !logLoading) void loadLogs('current');
  }, [mainTab]);

  /** 当前日志页对应的分类；连接页不使用日志筛选。 */
  const logCategory: LogCategory = mainTab === 'mcp' ? 'mcp' : mainTab === 'issues' ? 'issues' : 'all';
  const logEntries = useMemo(() => parseLogEntries(logSnapshot?.content ?? ''), [logSnapshot]);
  const visibleLogEntries = useMemo(
    () => filterLogEntries(logEntries, logCategory, logQuery),
    [logEntries, logCategory, logQuery],
  );
  const issueCount = useMemo(() => logEntries.filter(entry => entry.level !== 'info').length, [logEntries]);
  const mcpCount = useMemo(() => logEntries.filter(entry => entry.mcp).length, [logEntries]);
  const visibleLogText = logsToClipboardText(visibleLogEntries);

  /**
   * Run one lifecycle command (start/stop/restart) and update status with its result.
   *
   * Background: Stop is runtime-only and does not alter the `enabled` startup preference. Buttons are disabled while
   * any command runs to avoid overlapping lifecycle changes. Success feedback is transient inside the dialog; the
   * underlying Agent connections are closed by the Hub on stop/restart.
   *
   * @param action One of `start`, `stop` or `restart`, validated again by the Rust command.
   * @returns A promise resolving after the command finishes; errors remain visible for correction/retry.
   * @example
   * await control('restart');
   */
  async function control(action: 'start' | 'stop' | 'restart'): Promise<void> {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await tauriInvoke<AgentStatus>('agent_control', { action });
      setStatus(result);
      setNotice(action === 'start' ? tr('Control API started.') : action === 'stop' ? tr('Control API stopped for this session. The startup preference was not changed.') : tr('Control API restarted. MCP clients may need to reconnect.'));
    } catch (e) {
      setError(errorMessage(e));
      await refresh(false);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Validate and persist the form, applying enabled/port changes before writing the configuration file.
   *
   * Background: Rust validates again and only saves after a successful bind. The browser also checks the port so a
   * typo does not require an IPC round trip. Display-only changes do not disconnect active Agents unless the port or
   * enabled state changed relative to the previously saved configuration.
   *
   * @param event Submit event from the form; `preventDefault` stops a page-level reload.
   * @returns A promise resolving after save; on failure the candidate form remains available for editing.
   * @example
   * <form onSubmit={applySettings}>...</form>
   */
  async function applySettings(event?: Event): Promise<void> {
    event?.preventDefault();
    const port = Number(settings.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError(tr('The port must be a whole number from 1 to 65535.'));
      return;
    }
    if (!settings.command.trim() || !settings.agentName.trim()) {
      setError(tr('The MCP command and Agent display name cannot be empty.'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await tauriInvoke<AgentStatus>('agent_settings_apply', {
        settings: { ...settings, port, command: settings.command.trim(), agentName: settings.agentName.trim() },
      });
      setStatus(result);
      if (result.settings) setSettings(result.settings);
      setNotice(tr('Settings saved. New MCP connections use the displayed port.'));
      showToast(tr('MCP connection settings saved.'), 3500, { kind: 'ok' });
    } catch (e) {
      setError(errorMessage(e));
      await refresh(false);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Read and optionally copy the token only after an explicit click.
   *
   * @param alsoCopy True for “Copy token”; false for the eye/reveal toggle.
   * @returns Promise resolved after IPC and clipboard handling. The secret stays in component state until the dialog closes.
   */
  async function revealToken(alsoCopy: boolean): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const result = await tauriInvoke<RevealedToken>('agent_token_reveal');
      if (!alive.current) return;
      setRevealedToken(result.token);
      if (alsoCopy) {
        const ok = await copyText(result.token, tokenField.current);
        setTokenCopied(ok);
        showToast(ok ? tr('Access token copied') : tr('Copy failed: select the token and press Ctrl+C'), 3500, { kind: ok ? 'ok' : 'error' });
      }
    } catch (e) {
      if (alive.current) setError(errorMessage(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  /**
   * Rotate the token after the inline two-step confirmation.
   *
   * Rust persists the new secret before invalidating old sockets. The returned plaintext is shown once so the user can
   * update their client; polling only refreshes the non-secret fingerprint and client list.
   *
   * @returns Promise resolved after rotation and status refresh.
   */
  async function rotateToken(): Promise<void> {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await tauriInvoke<AgentStatus & { token: string }>('agent_token_rotate', { confirmed: true });
      if (!alive.current) return;
      setStatus(result);
      setRevealedToken(result.token);
      setConfirmRotate(false);
      setTokenCopied(false);
      setNotice(tr('New access token generated. Existing clients were disconnected; update old WebSocket tokens or reconnect the stdio MCP server.'));
      showToast(tr('Access token rotated'), 3500, { kind: 'ok' });
    } catch (e) {
      if (alive.current) setError(errorMessage(e));
      await refresh(false);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  /**
   * 直接切换 MCP 控制服务，并把选择保存为“随 BetterSPICE 启动”偏好。
   *
   * 这里复用 agent_settings_apply：Rust 会校验端口和命令、立即协调监听器，并在保存成功后返回最新状态。
   * 不先修改表单再依赖用户点击“应用设置”，避免界面开关与实际运行状态不一致。
   * 若启动失败，Rust 不会覆盖原配置；界面随后重新读取已保存设置，开关回到真实状态。
   *
   * @param enabled true 表示立即启动并允许下次自动启动；false 表示立即停止且下次不自动启动。
   * @returns 无返回值；结果写入 status/settings，错误保留在面板中。
   */
  async function toggleService(enabled: boolean): Promise<void> {
    if (busy || loading || !isDesktop()) return;
    const port = Number(settings.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError(tr('The port must be a whole number from 1 to 65535.'));
      return;
    }
    if (!settings.command.trim() || !settings.agentName.trim()) {
      setError(tr('The MCP command and Agent display name cannot be empty.'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    const candidate = { ...settings, enabled, port, command: settings.command.trim(), agentName: settings.agentName.trim() };
    try {
      let result = await tauriInvoke<AgentStatus>('agent_settings_apply', { settings: candidate });
      // 运行时启停与“下次自动启动”是两个状态：例如“重启”可以在偏好关闭时临时启动服务。
      // 保存后再核对实际监听器，必要时补发 start/stop，确保一次点击后开关与真实状态一致。
      if (enabled && !result.listening) {
        result = await tauriInvoke<AgentStatus>('agent_control', { action: 'start' });
      } else if (!enabled && result.listening) {
        result = await tauriInvoke<AgentStatus>('agent_control', { action: 'stop' });
      }
      if (!alive.current) return;
      setStatus(result);
      setSettings(candidate);
      setNotice(enabled
        ? tr('MCP server started and saved as enabled at startup.')
        : tr('MCP server stopped and saved as disabled at startup.'));
    } catch (e) {
      if (!alive.current) return;
      setError(errorMessage(e));
      // 启动失败时恢复磁盘上的 enabled 偏好，避免开关显示“已打开”但实际未运行。
      await refresh(true);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const effectivePort = status?.configuredPort ?? settings.port;
  // 依赖整个 settings 对象：buildMcpJson 读取 command 和 agentName，替换对象即代表表单变化；
  // 轮询不会替换 settings，因此不会每三秒重新生成 JSON。
  const json = useMemo(() => buildMcpJson(settings, effectivePort), [settings, effectivePort]);
  const listening = status?.listening ?? false;
  const stateText = status?.starting ? tr('Starting…') : listening ? tr('Running') : tr('Stopped');
  const stateClass = status?.starting ? 'starting' : listening ? 'running' : 'stopped';

  return (
    <div class="backdrop mcp-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div class="dlg mcp-settings" role="dialog" aria-modal="true" aria-label={tr('MCP / Agent connections')} data-testid="mcp-settings">
        <div class="dlg-h">
          <h2>{tr('MCP / Agent connections')}</h2>
          <span class={`mcp-state ${stateClass}`} data-testid="mcp-state"><i />{stateText}</span>
          <span class="x">{tr('Esc to close')}</span>
        </div>
        <div class="mcp-tabs" role="tablist" aria-label={tr('MCP information categories')}>
          <button type="button" role="tab" aria-selected={mainTab === 'connection'} class={mainTab === 'connection' ? 'active' : ''} onClick={() => setMainTab('connection')}>{tr('Connection')}</button>
          <button type="button" role="tab" aria-selected={mainTab === 'all'} class={mainTab === 'all' ? 'active' : ''} onClick={() => setMainTab('all')}>{tr('All logs')}<span>{logEntries.length}</span></button>
          <button type="button" role="tab" aria-selected={mainTab === 'mcp'} class={mainTab === 'mcp' ? 'active' : ''} onClick={() => setMainTab('mcp')}>{tr('MCP / Agent')}<span>{mcpCount}</span></button>
          <button type="button" role="tab" aria-selected={mainTab === 'issues'} class={mainTab === 'issues' ? 'active' : ''} onClick={() => setMainTab('issues')}>{tr('Errors & warnings')}<span class={issueCount ? 'has-issues' : ''}>{issueCount}</span></button>
        </div>
        {mainTab === 'connection' ? (
        <form class="mcp-body" onSubmit={e => { void applySettings(e); }}>
          <section class="mcp-section mcp-service-section">
            <div class="mcp-service-head">
              <div>
                <h3>{tr('MCP server')}</h3>
                <p class="mcp-service-desc">{tr('Enable to allow MCP clients to connect. The setting is saved and applied at startup.')}</p>
              </div>
              <label class="mcp-switch" title={listening ? tr('Turn off MCP server') : tr('Turn on MCP server')}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={tr('Enable MCP server')}
                  data-testid="mcp-toggle"
                  checked={listening}
                  disabled={busy || loading || !isDesktop()}
                  onChange={e => void toggleService(e.currentTarget.checked)}
                />
                <span class="mcp-switch-track" aria-hidden="true"><i /></span>
                <span class="mcp-switch-text">{busy ? tr('Applying…') : listening ? tr('Enabled') : tr('Disabled')}</span>
              </label>
            </div>
            <h3>{tr('Runtime status')}</h3>
            <div class="mcp-stats">
              <div><span>{tr('Listen address')}</span><b>{listening && status?.port ? `ws://127.0.0.1:${status.port}` : tr('Not listening')}</b></div>
              <div><span>{tr('Connected agents')}</span><b>{status?.agents ?? 0}</b></div>
              <div><span>{tr('Editor bridge')}</span><b>{status?.uiReady ? tr('Ready') : tr('Not ready')}</b></div>
            </div>
            {status?.portOverride != null && <p class="mcp-note warn">{trf('BSPICE_PORT={port} overrides the saved port for this process. Restart BetterSPICE without that environment variable to use the port below.', { port: status.portOverride })}</p>}
            {status?.configError && <p class="mcp-note bad">{status.configError}</p>}
            {(error || status?.error) && <p class="mcp-note bad" role="alert">{error || status?.error}</p>}
            {notice && <p class="mcp-note ok" role="status">{notice}</p>}
            <div class="mcp-actions">
              <button type="button" class="btn2 sm" disabled={busy || loading || !isDesktop()} onClick={() => void control('restart')}>{tr('Restart MCP server')}</button>
              <button type="button" class="btn2 sm grow" disabled={busy} onClick={() => void refresh(true)}>{tr('Refresh status')}</button>
            </div>
          </section>

          <section class="mcp-section">
            <h3>{tr('Connection settings')}</h3>
            <div class="mcp-grid">
              <label><span>{tr('Port')}</span><input class="input" type="number" min={1} max={65535} step={1} value={settings.port} disabled={busy} onInput={e => setSettings({ ...settings, port: Number(e.currentTarget.value) })} /></label>
              <label><span>{tr('Agent display name')}</span><input class="input" type="text" maxLength={80} value={settings.agentName} disabled={busy} onInput={e => setSettings({ ...settings, agentName: e.currentTarget.value })} /></label>
            </div>
            <label class="mcp-command"><span>{tr('bspice command or executable path')}</span><input class="input" type="text" spellcheck={false} value={settings.command} disabled={busy} onInput={e => setSettings({ ...settings, command: e.currentTarget.value })} /></label>
            <p class="mcp-hint">{tr('The command is used only in the copyable client configuration. Use the full path to bspice.exe if `bspice` is not on PATH.')}</p>
            <div class="mcp-paths">
              <span title={status?.settingsPath}>{tr('Settings file')}: {status?.settingsPath ?? 'agent-api.json'}</span>
            </div>
          </section>

          <section class="mcp-section" data-testid="mcp-token-section">
            <div class="mcp-snippet-head"><h3>{tr('Access token')}</h3><span class="mcp-hint">{status?.tokenFingerprint ? `${tr('Fingerprint')}: ${status.tokenFingerprint}` : ''}</span></div>
            <div class="mcp-token-row">
              <input
                ref={tokenField}
                type="text"
                class={`input mcp-token-value${revealedToken ? '' : ' masked'}`}
                value={revealedToken}
                placeholder="••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••"
                readOnly
                spellcheck={false}
                autoComplete="off"
                aria-label={tr('Access token')}
                onFocus={e => e.currentTarget.select()}
              />
              <button type="button" class="btn2 sm" disabled={busy || !isDesktop()} onClick={() => revealedToken ? setRevealedToken('') : void revealToken(false)}>
                {revealedToken ? tr('Hide token') : tr('Show token')}
              </button>
              <button type="button" class="btn2 sm" disabled={busy || !isDesktop()} onClick={() => void revealToken(true)}>{tokenCopied ? tr('Copied') : tr('Copy token')}</button>
            </div>
            <div class="mcp-paths"><span title={status?.tokenPath ?? ''}>{tr('Token file')}: {status?.tokenPath ?? tr('not created yet')}</span></div>
            {!confirmRotate ? (
              <div class="mcp-actions">
                <button type="button" class="btn2 sm danger" disabled={busy || !isDesktop()} onClick={() => { setConfirmRotate(true); setNotice(''); }}>{tr('Generate new random token…')}</button>
              </div>
            ) : (
              <div class="mcp-rotate-confirm" role="alert">
                <p>{tr('Rotate the token now? All current Agent connections will be disconnected. The listener and editor bridge stay connected.')}</p>
                <div class="mcp-actions">
                  <button type="button" class="btn2 sm pri" disabled={busy} onClick={() => void rotateToken()}>{busy ? tr('Generating…') : tr('Confirm and rotate')}</button>
                  <button type="button" class="btn2 sm" disabled={busy} onClick={() => setConfirmRotate(false)}>{tr('Cancel')}</button>
                </div>
              </div>
            )}
            <p class="mcp-hint">{tr('The token is generated with 256-bit OS cryptographic randomness. It is not included in the default JSON. Rotation updates the token file; bspice stdio sessions can reconnect and reread it, while custom WebSocket clients must update their configured secret.')}</p>
          </section>

          <section class="mcp-section" data-testid="mcp-clients-section">
            <div class="mcp-snippet-head"><h3>{tr('Connected clients')}</h3><span class="mcp-hint">{trf('{count} connected', { count: String(status?.clients?.length ?? 0) })}</span></div>
            {!status?.clients?.length ? (
              <p class="mcp-empty">{listening ? tr('No MCP or Agent clients connected. Start or reconnect your MCP client to see it here.') : tr('Start the control API to see connected clients.')}</p>
            ) : (
              <div class="mcp-client-wrap">
                <table class="mcp-clients">
                  <thead><tr><th>{tr('Client / Agent')}</th><th>{tr('Authentication')}</th><th>{tr('Events')}</th><th>{tr('Connected')}</th></tr></thead>
                  <tbody>
                    {status.clients.map(c => {
                      const implementation = c.clientName || (c.kind === 'cli' ? 'bspice app' : tr('MCP / WebSocket client'));
                      const version = c.clientVersion ? ` ${c.clientVersion}` : '';
                      const auth = !c.authenticated ? tr('Authenticating…') : c.authSource === 'url' ? tr('URL token') : c.authSource === 'bearer' ? tr('Bearer header') : tr('JSON-RPC token');
                      const events = c.subscribed ? (c.subscriptions.includes('*') ? tr('All events') : trf('{count} subscriptions', { count: String(c.subscriptions.length) })) : tr('None');
                      return (
                        <tr key={c.id} data-client-id={c.id}>
                          <td class="mcp-client-name">
                            <b>{implementation}{version}</b>
                            <span>{c.agent}{c.peerPort ? ` · :${c.peerPort}` : ''}</span>
                          </td>
                          <td><span class={`mcp-auth ${c.authenticated ? 'ok' : 'pending'}`}>{auth}</span></td>
                          <td title={c.subscriptions.join(', ')}>{events}</td>
                          <td class="mcp-duration">{formatConnectedTime(c.connectedSeconds)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section class="mcp-section">
            <div class="mcp-snippet-head"><h3>{tr('MCP client configuration')}</h3><span class="mcp-hint">{tr('Stdio to this app’s control API')}</span></div>
            <textarea ref={snippet} class="input mcp-json" rows={json.split('\n').length} readOnly spellcheck={false} value={json} aria-label={tr('MCP client JSON configuration')} onFocus={e => e.currentTarget.select()} />
            <div class="mcp-actions">
              <button type="button" class="btn2 sm" onClick={async () => {
                const ok = await copyText(json, snippet.current);
                setCopied(ok);
                showToast(ok ? tr('MCP configuration copied') : tr('Copy failed: select the JSON and press Ctrl+C'), 3500, { kind: ok ? 'ok' : 'error' });
              }}>{tr('Copy configuration')}</button>
              {copied === true && <span class="mcp-copied">{tr('Copied to clipboard')}</span>}
              {copied === false && <span class="mcp-note bad">{tr('Select the JSON and press Ctrl+C')}</span>}
            </div>
            <p class="mcp-hint">{tr('Paste this into an MCP client that accepts mcpServers. Existing client files are not changed. The token stays in your BetterSPICE token file and is not included in this JSON.')}</p>
          </section>
        </form>
        ) : (
        <div class="mcp-body mcp-log-body" role="tabpanel">
          <section class="mcp-section mcp-log-section" data-testid="mcp-log-panel">
            <div class="mcp-log-toolbar">
              <label class="mcp-log-source">
                <span>{tr('Log file')}</span>
                <select
                  class="input"
                  aria-label={tr('Log file')}
                  value={logSource}
                  disabled={logLoading}
                  onChange={e => {
                    const source = e.currentTarget.value as LogSource;
                    setLogSource(source);
                    setLogSnapshot(null);
                    void loadLogs(source);
                  }}
                >
                  <option value="current">{tr('Current log')}</option>
                  <option value="previous">{tr('Previous rotated log')}</option>
                </select>
              </label>
              <label class="mcp-log-search">
                <span>{tr('Search logs')}</span>
                <input
                  class="input"
                  type="search"
                  value={logQuery}
                  placeholder={tr('Filter by text, e.g. port, token, panic')}
                  onInput={e => setLogQuery(e.currentTarget.value)}
                />
              </label>
              <div class="mcp-log-buttons">
                <button type="button" class="btn2 sm" disabled={logLoading || !isDesktop()} onClick={() => void loadLogs()}>{logLoading ? tr('Loading…') : tr('Refresh logs')}</button>
                <button type="button" class="btn2 sm" disabled={!visibleLogEntries.length} onClick={async () => {
                  const ok = await copyText(visibleLogText, logCopyField.current);
                  setLogCopied(ok);
                  showToast(ok ? tr('Filtered logs copied') : tr('Copy failed: select the log text and press Ctrl+C'), 3500, { kind: ok ? 'ok' : 'error' });
                }}>{logCopied ? tr('Copied') : tr('Copy filtered logs')}</button>
                <button type="button" class="btn2 sm" disabled={!isDesktop()} onClick={async () => {
                  try { await tauriInvoke('open_log_folder'); }
                  catch (e) { setLogError(errorMessage(e)); }
                }}>{tr('Open log folder')}</button>
              </div>
            </div>
            <div class="mcp-log-meta">
              <span title={logSnapshot?.path}>{logSnapshot?.path ?? 'betterspice.log'}</span>
              <span>{trf('{shown} of {total} records', { shown: String(visibleLogEntries.length), total: String(logEntries.length) })}</span>
              {logSnapshot?.modifiedSecs != null && <span>{tr('Modified')}: {formatLogTime(logSnapshot.modifiedSecs)}</span>}
            </div>
            {logSnapshot?.truncated && <p class="mcp-note warn">{trf('This viewer shows the last {count} lines of {total} total lines. Open the log folder for the complete file.', { count: '2000', total: String(logSnapshot.totalLines) })}</p>}
            {logError && <p class="mcp-note bad" role="alert">{logError}</p>}
            {!isDesktop() && <p class="mcp-empty">{tr('Log files are available in the BetterSPICE desktop app.')}</p>}
            {isDesktop() && !logError && logSnapshot && !logSnapshot.exists && (
              <p class="mcp-empty">{tr('No log file has been created yet. Start MCP or restart the app, then refresh.')}</p>
            )}
            {isDesktop() && !logError && logSnapshot?.exists && !visibleLogEntries.length && (
              <p class="mcp-empty">{logEntries.length ? tr('No records match this category and search text.') : tr('The log file is empty.')}</p>
            )}
            {visibleLogEntries.length > 0 && (
              <div class="mcp-log-list" role="log" aria-live="polite" aria-label={tr('Application log records')}>
                {visibleLogEntries.map(entry => (
                  <article key={entry.id} class={`mcp-log-entry ${entry.level}`} data-level={entry.level}>
                    <time>{formatLogTime(entry.timestamp)}</time>
                    <span class="mcp-log-level">{entry.level === 'error' ? tr('ERROR') : entry.level === 'warn' ? tr('WARN') : tr('INFO')}</span>
                    <pre>{redactLogSecrets(entry.text)}</pre>
                  </article>
                ))}
              </div>
            )}
            <textarea ref={logCopyField} class="mcp-log-copy-source" tabIndex={-1} aria-hidden="true" readOnly value={visibleLogText} />
            <p class="mcp-hint">{tr('Read-only diagnostic records. Common token fields are masked here and in copied text; the original file is not changed.')}</p>
          </section>
        </div>
        )}
        <div class="dlg-f">
          <span class="grow" />
          <button type="button" class="btn2" onClick={closeDialog}>{tr('Close')}</button>
          {mainTab === 'connection' && <button type="button" class="btn2 pri" disabled={busy || loading || !isDesktop()} onClick={() => void applySettings()}>{busy ? tr('Applying…') : tr('Apply settings')}</button>}
        </div>
      </div>
    </div>
  );
}
