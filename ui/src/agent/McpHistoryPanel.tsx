import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { tr, trf } from '@/i18n/tr';
import { showToast } from '@/state/ui';
import { isDesktop, tauriInvoke } from './desktop';
import {
  filterLogEntries, formatLogTime, logsToClipboardText, parseLogEntries, redactLogSecrets,
  type LogCategory, type LogSource,
} from './mcpLogs';
import { clearMcpHistory, mcpHistory, mcpHistoryToText, type McpHistoryEntry } from './mcpHistory';

interface LogSnapshot {
  path: string;
  content: string;
  exists: boolean;
  truncated: boolean;
  totalLines: number;
  modifiedSecs: number | null;
}

async function copy(text: string, field: HTMLTextAreaElement | null): Promise<boolean> {
  const clean = redactLogSecrets(text);
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(clean); return true; }
  } catch { /* 回退到选择文本 */ }
  try {
    if (!field) return false;
    field.value = clean;
    field.focus(); field.select();
    return document.execCommand('copy');
  } catch { return false; }
}

export function McpHistoryPanel() {
  const [source, setSource] = useState<'bridge' | 'desktop'>('bridge');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | 'error' | 'ok' | 'pending'>('all');
  const [category, setCategory] = useState<LogCategory>('all');
  const [logSource, setLogSource] = useState<LogSource>('current');
  const [snapshot, setSnapshot] = useState<LogSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const copyField = useRef<HTMLTextAreaElement>(null);

  async function loadLogs(which = logSource) {
    if (!isDesktop() || loading) return;
    setLoading(true); setError('');
    try {
      const result = await tauriInvoke<LogSnapshot>('diagnostic_log_read', { source: which, lines: 2000 });
      setSnapshot(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setLoading(false); }
  }

  useEffect(() => { if (source === 'desktop' && !snapshot && !loading) void loadLogs(); }, [source]);

  const filteredHistory = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return mcpHistory.value.filter(e => {
      if (status !== 'all' && e.status !== status) return false;
      return !q || `${e.method} ${e.author} ${e.params} ${e.result ?? ''} ${e.error ?? ''}`.toLocaleLowerCase().includes(q);
    }).slice().reverse();
  }, [mcpHistory.value, query, status]);

  const logEntries = useMemo(() => parseLogEntries(snapshot?.content ?? ''), [snapshot]);
  const filteredLogs = useMemo(() => filterLogEntries(logEntries, category, query), [logEntries, category, query]);

  async function copyVisible() {
    const text = source === 'bridge' ? mcpHistoryToText(filteredHistory) : logsToClipboardText(filteredLogs);
    if (!text) return;
    const ok = await copy(text, copyField.current);
    setCopied(ok);
    showToast(ok ? tr('MCP history copied') : tr('Copy failed: select the text and press Ctrl+C'), ok ? 2500 : 4000, { kind: ok ? 'ok' : 'error' });
  }

  return (
    <section class="ai-mcp-panel" data-testid="ai-mcp-history">
      <div class="ai-mcp-tabs" role="tablist" aria-label={tr('MCP history source')}>
        <button type="button" role="tab" aria-selected={source === 'bridge'} class={source === 'bridge' ? 'on' : ''} onClick={() => setSource('bridge')}>{tr('Window interactions')}<span>{mcpHistory.value.length}</span></button>
        <button type="button" role="tab" aria-selected={source === 'desktop'} class={source === 'desktop' ? 'on' : ''} onClick={() => setSource('desktop')}>{tr('Desktop diagnostic log')}</button>
      </div>
      <div class="ai-mcp-tools">
        <input class="input" value={query} placeholder={tr('Filter method, parameters or errors')} aria-label={tr('Filter MCP history')} onInput={e => setQuery(e.currentTarget.value)} />
        {source === 'bridge' ? (
          <select class="input" value={status} aria-label={tr('Interaction status')} onChange={e => setStatus(e.currentTarget.value as typeof status)}>
            <option value="all">{tr('All statuses')}</option>
            <option value="ok">{tr('Succeeded')}</option>
            <option value="error">{tr('Failed')}</option>
            <option value="pending">{tr('In progress')}</option>
          </select>
        ) : (
          <>
            <select class="input" value={category} aria-label={tr('Log category')} onChange={e => setCategory(e.currentTarget.value as LogCategory)}>
              <option value="all">{tr('All log records')}</option>
              <option value="mcp">{tr('MCP and Agent only')}</option>
              <option value="issues">{tr('Errors and warnings')}</option>
            </select>
            <select class="input" value={logSource} aria-label={tr('Log file')} disabled={loading} onChange={e => { const v = e.currentTarget.value as LogSource; setLogSource(v); setSnapshot(null); void loadLogs(v); }}>
              <option value="current">{tr('Current log')}</option>
              <option value="previous">{tr('Previous rotated log')}</option>
            </select>
          </>
        )}
      </div>
      <div class="ai-mcp-actions">
        <span class="ai-mcp-count">{source === 'bridge'
          ? trf('{shown} of {total} interactions', { shown: String(filteredHistory.length), total: String(mcpHistory.value.length) })
          : trf('{shown} of {total} records', { shown: String(filteredLogs.length), total: String(logEntries.length) })}</span>
        <button type="button" class="btn2 sm" disabled={!filteredHistory.length && !filteredLogs.length} onClick={() => void copyVisible()}>{copied ? tr('Copied') : tr('Copy filtered')}</button>
        {source === 'bridge'
          ? <button type="button" class="btn2 sm" disabled={!mcpHistory.value.length} onClick={() => { if (window.confirm(tr('Clear the in-memory interaction history for this window?'))) clearMcpHistory(); }}>{tr('Clear history')}</button>
          : <button type="button" class="btn2 sm" disabled={loading || !isDesktop()} onClick={() => void loadLogs()}>{loading ? tr('Loading…') : tr('Refresh logs')}</button>}
      </div>
      {source === 'bridge' && <p class="ai-mcp-note">{tr('Only JSON-RPC calls handled by this window are recorded here. Hub requests, external MCP traffic and events sent to agents are not complete protocol captures. Tokens and large circuit or waveform payloads are omitted.')}</p>}
      {source === 'desktop' && !isDesktop() && <p class="ai-empty">{tr('Log files are available in the BetterSPICE desktop app. Window interaction history remains available in the browser.')}</p>}
      {error && <p class="ai-sm-error" role="alert">{error}</p>}
      {source === 'desktop' && snapshot?.truncated && <p class="ai-mcp-note warn">{trf('This viewer shows the last {count} lines of {total} total lines.', { count: '2000', total: String(snapshot.totalLines) })}</p>}
      <div class="ai-mcp-list">
        {source === 'bridge' ? filteredHistory.map(entry => <InteractionRow key={entry.id} entry={entry} />) : filteredLogs.map(entry => (
          <details key={entry.id} class={'ai-log-row ' + entry.level}>
            <summary><time>{formatLogTime(entry.timestamp) || tr('No timestamp')}</time><span class={'ai-log-level ' + entry.level}>{entry.level}</span><span>{redactLogSecrets(entry.text.split('\n')[0])}</span></summary>
            <pre>{redactLogSecrets(entry.text)}</pre>
          </details>
        ))}
        {((source === 'bridge' && !filteredHistory.length) || (source === 'desktop' && !!snapshot && !filteredLogs.length)) && <p class="ai-empty">{source === 'bridge' ? tr('No matching tool interactions yet. Calls from connected agents will appear here.') : tr('No matching log records.')}</p>}
        {source === 'desktop' && snapshot && !snapshot.exists && <p class="ai-empty">{tr('No log file has been created yet. Start MCP or restart the app, then refresh.')}</p>}
      </div>
      {source === 'desktop' && snapshot?.path && <div class="ai-mcp-path" title={snapshot.path}>{snapshot.path}{snapshot.modifiedSecs != null ? ` · ${formatLogTime(snapshot.modifiedSecs)}` : ''}</div>}
      <textarea ref={copyField} class="ai-copy-field" aria-hidden="true" tabIndex={-1} readOnly />
    </section>
  );
}

function InteractionRow({ entry }: { entry: McpHistoryEntry }) {
  return (
    <details class={'ai-mcp-row ' + entry.status}>
      <summary>
        <span class={'ai-mcp-dot ' + entry.status} aria-hidden="true" />
        <code>{entry.method}</code>
        <span class="ai-mcp-author">{entry.author}</span>
        <time>{new Date(entry.time).toLocaleTimeString()}</time>
        {entry.ms != null && <span class="ai-mcp-ms">{entry.ms} ms</span>}
        <span class={'ai-mcp-status ' + entry.status}>{entry.status === 'ok' ? tr('Succeeded') : entry.status === 'error' ? tr('Failed') : tr('In progress')}</span>
      </summary>
      <div class="ai-mcp-detail">
        <h4>{tr('Parameters')}</h4><pre>{entry.params}</pre>
        {entry.error && <><h4>{tr('Error response')}</h4><pre class="error">{entry.error}</pre></>}
        {entry.result && <><h4>{tr('Result summary')}</h4><pre>{entry.result}</pre></>}
      </div>
    </details>
  );
}
