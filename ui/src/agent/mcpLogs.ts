/**
 * MCP 管理页的应用日志解析与筛选。
 *
 * 日志来源是桌面端 `diagnostic_log_read` 返回的真实文本。本模块只做展示用转换，
 * 不读取文件、不发送网络请求，也不修改日志。普通行通常以 Unix 秒时间戳开头；
 * panic 位置和换行后的堆栈没有时间戳，需要并入上一条记录，避免被误判为独立信息。
 */

/** 顶部信息分类：全部、MCP/Agent、错误与警告。 */
export type LogCategory = 'all' | 'mcp' | 'issues';

/** 日志文件来源：当前文件或超过 1 MB 后轮转的上一份文件。 */
export type LogSource = 'current' | 'previous';

/** 单条可独立展示的日志记录。 */
export interface LogEntry {
  /** 在返回文本中的顺序，从 0 开始；仅用作列表 key。 */
  id: number;
  /** 后端写入的 Unix 秒时间戳；堆栈续行沿用所属记录的时间。 */
  timestamp: number | null;
  /** 去掉行首时间戳后的正文；保留原始大小写和路径。 */
  text: string;
  /** 原始完整文本，包含时间戳和续行，用于复制。 */
  raw: string;
  /** 严重级别；无法识别的普通输出为 info。 */
  level: 'error' | 'warn' | 'info';
  /** 是否与 MCP、Agent、WebSocket、令牌或本地控制 API 相关。 */
  mcp: boolean;
}

/** 行首 Unix 时间戳。只接受 10 位数字，避免把正文中的端口或编号误当时间。 */
const TIMESTAMP_RE = /^(\d{10})\s+(.*)$/;

/** 明确的错误特征。覆盖 Rust panic、IPC、网络失败和认证失败，但不把普通“0 errors”当错误。 */
const ERROR_RE = /(?:\b(?:fatal|failed|failure|panic|denied|unauthorized|forbidden|timeout|timed out|refused|invalid token|authentication failed|not listening)\b|(?:^|\n)\s*(?:ERROR|FATAL)\b|\berror\s*[:=]|\b(?:[1-9]\d*|an?)\s+errors?\b|错误|失败|异常|拒绝访问)/i;

/** 警告特征；严重级别低于 error。 */
const WARN_RE = /(?:\b(?:warn|warning|deprecated|retry|retrying|cannot|could not|unable|disconnected)\b|警告|无法|重试)/i;

/** MCP/控制服务关键词。路径中的 agent_api.rs 也应命中。 */
const MCP_RE = /(?:\bMCP\b|\bAgent(?:s| API)?\b|control API|BSPICE_|agent[_-](?:api|token|settings)|WebSocket|JSON-RPC|ws:\/\/127\.0\.0\.1|(?:port|listen|bind|address).{0,80}\b47800\b|\b47800\b.{0,80}(?:port|listen|bind|address)|令牌|密钥)/i;

/**
 * 判断一段日志正文的严重级别。
 *
 * @param text 日志正文，可包含多条续行。
 * @returns error、warn 或 info；错误优先于警告。
 */
export function classifyLogLevel(text: string): LogEntry['level'] {
  if (ERROR_RE.test(text)) return 'error';
  if (WARN_RE.test(text)) return 'warn';
  return 'info';
}

/**
 * 将日志文本拆成记录，并把无时间戳的续行归并到上一条。
 *
 * @param content 后端返回的末尾日志，换行可以是 LF 或 CRLF。
 * @returns 按时间先后排列的日志记录；空文本返回空数组。
 */
export function parseLogEntries(content: string): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) continue;
    const match = line.match(TIMESTAMP_RE);
    if (match) {
      const text = match[2];
      entries.push({
        id: entries.length,
        timestamp: Number(match[1]),
        text,
        raw: line,
        level: classifyLogLevel(text),
        mcp: MCP_RE.test(text),
      });
    } else if (entries.length) {
      const previous = entries[entries.length - 1];
      previous.text += `\n${line}`;
      previous.raw += `\n${line}`;
      // 堆栈续行可能包含真正的失败原因，因此需要重新分类整条记录。
      previous.level = classifyLogLevel(previous.text);
      previous.mcp = previous.mcp || MCP_RE.test(line);
    } else {
      // 截断可能让第一行失去时间戳，但仍应显示，不能丢弃诊断信息。
      entries.push({
        id: entries.length,
        timestamp: null,
        text: line,
        raw: line,
        level: classifyLogLevel(line),
        mcp: MCP_RE.test(line),
      });
    }
  }
  return entries;
}

/**
 * 按顶部类别和关键词筛选日志。
 *
 * @param entries 已解析的全部记录。
 * @param category all/mcp/issues；issues 同时包含 error 和 warn。
 * @param query 用户输入的关键词；对正文、原始时间戳和级别做不区分大小写匹配。
 * @returns 满足全部条件的记录，保持原顺序。
 */
export function filterLogEntries(entries: LogEntry[], category: LogCategory, query: string): LogEntry[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter(entry => {
    if (category === 'mcp' && !entry.mcp) return false;
    if (category === 'issues' && entry.level === 'info') return false;
    if (words.length) {
      const haystack = `${entry.raw}\n${entry.level}`.toLocaleLowerCase();
      if (!words.every(word => haystack.includes(word))) return false;
    }
    return true;
  });
}

/**
 * 将 Unix 秒格式化为本地日期时间。
 *
 * @param seconds Unix 秒；null 表示首行时间戳因截断而缺失。
 * @returns 例如 `2026-12-07 20:40:11`；无效值返回空字符串。
 */
export function formatLogTime(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '';
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 遮盖日志中可能出现的访问令牌。
 *
 * 仅处理明确的 token/authorization 字段和 WebSocket 查询参数，不尝试猜测普通十六进制串。
 * 原始日志文件不会被修改；该函数同时用于显示和复制，避免把密钥带入聊天或问题报告。
 *
 * @param text 单条或多条日志原文。
 * @returns 脱敏后的文本。
 */
export function redactLogSecrets(text: string): string {
  return text
    // Authorization 可能是 “Bearer <secret>” 或 “Basic <secret>”，必须连同方案后的秘密整体替换。
    .replace(/((?:"?authorization"?\s*[:=]\s*"?(?:Bearer|Basic)\s+))([^"'\s,;&}]+)/gi, '$1[REDACTED]')
    .replace(/((?:"?authorization"?\s*[:=]\s*"?))([^"'\s,;&}]+)/gi, '$1[REDACTED]')
    // 只处理明确的字段赋值，避免把 “token file”“token rotated” 中的普通单词当成密钥。
    .replace(/((?:"?(?:access[_-]?token|token|x-bs-token)"?\s*[:=]\s*"?))([^"'\s,;&}]+)/gi, '$1[REDACTED]')
    .replace(/(\bBearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token)=)([^&#\s]+)/gi, '$1[REDACTED]');
}

/**
 * 生成用于复制的纯文本，并对常见密钥字段脱敏。
 *
 * @param entries 当前筛选后的记录。
 * @returns 保留原始时间戳和续行的文本，记录之间用换行分隔。
 */
export function logsToClipboardText(entries: LogEntry[]): string {
  return redactLogSecrets(entries.map(entry => entry.raw).join('\n'));
}
