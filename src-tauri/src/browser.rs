//! Browser mode (`betterspice --browser`, View > Open in browser): the installed app in a web browser at
//! `http://127.0.0.1:47810/` (manual: Install details, The installed app in your browser).
//!
//! A separate app process with no visible window. A hidden host webview carries Tauri's command dispatcher; this
//! loopback HTTP server hands the page's calls to it, so every command runs exactly as it does for the window:
//! - `POST /ipc/<cmd>`: a command (`Webview::on_message`, Tauri's entry for custom invoke systems). JSON body = its
//!   arguments; the reply is the command's JSON, or its raw bytes (`simulate_packed`), or its error (status 200 with the
//!   `X-BS-Error` header: a rejection is an answer, and a 400 would be logged by the browser as a failed resource).
//! - `GET /events?t=<token>`: the app's events (file watcher, agent requests, update progress ...) as Server-Sent
//!   Events. An open stream is an open tab: the process quits [`IDLE`] after the last one closes.
//! - `POST /bslive/<token>/<op>`: the native live engine (live_native.rs), as the window reaches it on `bslive:`.
//! - `GET /...`: the UI's files, the same ones the window loads (embedded in the app; `BSPICE_UI_DIST` in a dev build).
//!
//! Security: 127.0.0.1 only; `/ipc`, `/events`, `/bslive` and `/bs-ping` need the token (`X-BS-Token` header, or in the
//! query or path where the page cannot set a header); the `Host` must be 127.0.0.1 or localhost on this port and an
//! `Origin`, when sent, this server's. Cross-site requests with the custom header need a preflight this server never
//! answers. The token is kept in `<config>/browser-token`; the page gets it in the launch URL.
//!
//! Checks: `BSPICE_BROWSER_PORT` picks the first port, `BSPICE_BROWSER_IDLE_S` the idle time, `BSPICE_BROWSER_NO_OPEN`
//! keeps the default browser closed (the
//! check reads the port from `<config>/browser.json` and the token from `<config>/browser-token`; point `APPDATA` at a
//! scratch folder so neither is the user's).
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponse, InvokeResponseBody};
use tauri::{Listener, Manager, Runtime};

/// The command-line flag that starts this mode.
pub const FLAG: &str = "--browser";
/// First port tried. Fixed, because the page's settings and autosave copy belong to its origin (host and port).
pub const PORT: u16 = 47810;
/// Ports tried after it when it is taken.
const PORTS: u16 = 10;
/// The process quits this long after the last tab closed (or after start, when no tab ever connected).
pub const IDLE: Duration = Duration::from_secs(90);

/// [`IDLE`], or `BSPICE_BROWSER_IDLE_S` seconds (checks).
fn idle() -> Duration {
    std::env::var("BSPICE_BROWSER_IDLE_S")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(IDLE)
}

/// Native live engine calls answered (the ping reports it, for checks).
static LIVE_CALLS: AtomicU64 = AtomicU64::new(0);
/// The Tauri events the page listens to (`listen` in the UI; `file.changed` in watcher.rs is an agent-hub event, not one
/// of these). `agent://request` goes to the newest tab only: one answer per request.
const EVENTS: &[&str] = &[
    "agent://request",
    "app://open-files",
    "app://recent",
    "app://save-and-close",
    "file://changed",
    "file://error",
    "update://progress",
];
const HEAD_MAX: usize = 64 * 1024;
/// 单个导入请求保留的旧版绝对上限（1 GiB）；只有已通过令牌校验的 `import_file` 使用。
const BODY_MAX: usize = 1 << 30;
/// 普通 IPC 请求的请求体上限（256 MiB），覆盖大型电路 JSON，但不沿用旧的 1 GiB 通用额度。
const BODY_IPC_MAX: usize = 256 << 20;
/// CSV 分块写入请求的上限（32 MiB）；界面每次只发送数 MB，超限请求无需继续占用内存。
const BODY_CSV_MAX: usize = 32 << 20;
/// 原生实时引擎 `new` / `edit` 等调用的请求体上限（256 MiB）。
const BODY_LIVE_MAX: usize = 256 << 20;
/// 静态页面、事件流和 ping 等路由允许的少量附带字节；正常 GET/HEAD 请求为 0。
const BODY_NONE_MAX: usize = 64 << 10;

static ACTIVE: AtomicBool = AtomicBool::new(false);

/// True when this process was started with `--browser`.
pub fn requested() -> bool {
    std::env::args().skip(1).any(|a| a == FLAG)
}

/// True in the browser-mode process (set by [`start`]).
pub fn active() -> bool {
    ACTIVE.load(Ordering::Relaxed)
}

fn state_path() -> PathBuf {
    crate::commands::config_dir().join("browser.json")
}

fn token_path() -> PathBuf {
    crate::commands::config_dir().join("browser-token")
}

/// Generate this install's browser-mode access token from the operating system's CSPRNG.
///
/// 背景：旧实现混合 `RandomState`、时间戳和 PID，输出可被推测，不能作为控制 API 的全权凭证。
/// 这里复用 `bs_cli` 的 CSPRNG 实现，与 Agent 令牌保持同一安全等级。
///
/// 安全失败模式：随机源不可用时**终止启动**，绝不回退到时间种子或空串。空令牌会让
/// `token_matches(None, "")` 意外通过，把控制 API 暴露给任何本地进程；崩溃比放行安全。
///
/// @returns 64 个小写十六进制字符的随机令牌。
/// @throws 操作系统随机源失败时 panic，并在消息中说明原因。
/// @example
/// let t = random_token();
/// assert_eq!(t.len(), 64);
fn random_token() -> String {
    match bs_cli::hub::try_random_token() {
        Ok(token) => token,
        Err(e) => panic!("BetterSPICE browser mode cannot generate a secure access token: {e}"),
    }
}

/// The token of this install (created on first use).
fn token() -> &'static str {
    static T: OnceLock<String> = OnceLock::new();
    T.get_or_init(|| token_at(&token_path()))
}

/// The token kept in the file `p`, or a new one kept there. Only the user can read the file (on Linux and macOS
/// `std::fs::write` leaves it readable by every account): whoever has the token runs every app command. A file others
/// could read (an older version wrote it so, or another account put it there) is not trusted: its token may be known,
/// so a new one replaces it.
fn token_at(p: &std::path::Path) -> String {
    if private_to_user(p) {
        if let Some(t) = std::fs::read_to_string(p).ok().map(|t| t.trim().to_string()).filter(|t| t.len() >= 32 && t.chars().all(|c| c.is_ascii_hexdigit())) {
            return t;
        }
    }
    let t = random_token();
    if let Err(e) = keep_token(p, &t) {
        log!("BetterSPICE browser mode: cannot keep the token in {}: {e} (a new one each start)", p.display());
    }
    t
}

/// Write the token to a new file that is private from the start (mode 0600 in a 0700 folder it creates), then move it
/// over `p`, so there is no moment the token is readable by others.
fn keep_token(p: &std::path::Path, t: &str) -> std::io::Result<()> {
    if let Some(d) = p.parent() {
        let mut b = std::fs::DirBuilder::new();
        b.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
        b.create(d)?;
    }
    let tmp = p.with_extension(format!("new{}", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    let r = o.open(&tmp).and_then(|mut f| f.write_all(t.as_bytes())).and_then(|()| std::fs::rename(&tmp, p));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}

/// Is the file `p` there with no access for the group or others (Linux, macOS)? Windows keeps the user's settings
/// folder private.
fn private_to_user(p: &std::path::Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).is_ok_and(|m| m.permissions().mode() & 0o077 == 0)
    }
    #[cfg(not(unix))]
    p.is_file()
}

fn url_for(port: u16) -> String {
    format!("http://127.0.0.1:{port}/?bs={}", token())
}

/// The address of a browser-mode process that already runs (its state file names the port and it answers there).
pub fn running_url() -> Option<String> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(state_path()).ok()?).ok()?;
    let port = u16::try_from(v.get("port")?.as_u64()?).ok()?;
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(400)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    write!(s, "GET /bs-ping HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-BS-Token: {}\r\nConnection: close\r\n\r\n", token()).ok()?;
    let mut r = String::new();
    let _ = s.read_to_string(&mut r);
    r.contains("betterspice-browser").then(|| url_for(port))
}

/// Opens `url` in the default browser.
pub fn open_url(url: &str) {
    // checks (tools/qa) drive the page themselves and must never open a tab in the user's browser
    if std::env::var_os("BSPICE_BROWSER_NO_OPEN").is_some() {
        log!(
            "BetterSPICE: BSPICE_BROWSER_NO_OPEN is set, no browser opened for {}",
            url.split('?').next().unwrap_or(url)
        );
        return;
    }
    #[cfg(target_os = "windows")]
    let r = {
        use std::os::windows::process::CommandExt;
        // rundll32 hands the URL to the registered browser without a console window or cmd's parsing of & and ^
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(0x0800_0000)
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(url).spawn();
    if let Err(e) = r {
        log!(
            "BetterSPICE browser mode: cannot open the browser ({e}). Open {} yourself",
            url.split('?').next().unwrap_or(url)
        );
    }
}

/// View > Open in browser (the window): a tab of the running browser-mode process, else start one.
#[tauri::command]
pub fn browser_open() -> Result<(), String> {
    if let Some(url) = running_url() {
        open_url(&url);
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| format!("cannot find the app: {e}"))?;
    let mut c = std::process::Command::new(exe);
    c.arg(FLAG)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    c.spawn()
        .map(|_| ())
        .map_err(|e| format!("cannot start BetterSPICE in browser mode: {e}"))
}

/// The BetterSPICE website (Help > BetterSPICE website).
pub const WEBSITE: &str = "https://bspicesim.com";

/// Help > BetterSPICE website: the website in the default browser. Only that address: the window cannot ask to open
/// anything else through it. `BSPICE_BROWSER_NO_OPEN` keeps the browser closed for checks, as for browser mode.
#[tauri::command]
pub fn open_website() -> Result<String, String> {
    open_url(WEBSITE);
    Ok(WEBSITE.to_string())
}

/// Help > Report a problem: the project's new-issue page. Only that address: the window gives the query (`title=..&body=..`,
/// already percent-encoded) and nothing else, and a query with any other character is refused.
pub const ISSUES: &str = "https://github.com/arwidcool/BetterSPICE/issues/new";

fn issue_url(query: &str) -> Result<String, String> {
    let q = query.trim_start_matches('?');
    if q.len() > 8000
        || !q
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~%=&".contains(&b))
    {
        return Err("The issue address can carry only a title and a body.".into());
    }
    Ok(if q.is_empty() {
        ISSUES.to_string()
    } else {
        format!("{ISSUES}?{q}")
    })
}

#[tauri::command]
pub fn open_issue_page(query: Option<String>) -> Result<String, String> {
    let url = issue_url(query.as_deref().unwrap_or(""))?;
    open_url(&url);
    Ok(ISSUES.to_string())
}

#[cfg(test)]
mod issue_tests {
    use super::*;
    #[test]
    fn the_issue_address_takes_only_a_title_and_a_body() {
        assert_eq!(issue_url("").unwrap(), ISSUES);
        assert_eq!(
            issue_url("?title=a%20b&body=x").unwrap(),
            format!("{ISSUES}?title=a%20b&body=x")
        );
        assert!(issue_url("body=x#frag").is_err());
        assert!(issue_url("body=x y").is_err());
        assert!(issue_url(&"a".repeat(8001)).is_err());
    }
}

/* ------------------------------------------------------------------ open tabs (event streams) */

struct Tabs {
    next: u64,
    tabs: Vec<(u64, Sender<String>)>,
    /// When the last tab closed, or the start: the idle clock.
    since: Instant,
}

fn tabs() -> &'static Mutex<Tabs> {
    static T: OnceLock<Mutex<Tabs>> = OnceLock::new();
    T.get_or_init(|| {
        Mutex::new(Tabs {
            next: 1,
            tabs: Vec::new(),
            since: Instant::now(),
        })
    })
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn broadcast(event: &str, payload: &str) {
    let msg = json!({ "event": event, "payload": serde_json::from_str::<Value>(payload).unwrap_or_else(|_| Value::String(payload.to_string())) }).to_string();
    let mut t = lock(tabs());
    if event == "agent://request" {
        if let Some((_, tx)) = t.tabs.last() {
            let _ = tx.send(msg);
        }
        return;
    }
    t.tabs.retain(|(_, tx)| tx.send(msg.clone()).is_ok());
}

/* ------------------------------------------------------------------ the server */

/// Starts browser mode: the server, the event forwarding, the idle exit. Returns the page's address (with the token).
pub fn start<R: Runtime>(app: tauri::AppHandle<R>) -> Result<String, String> {
    let mut last = String::new();
    // checks run their own copy on another port (BSPICE_BROWSER_PORT), beside a browser-mode app the user may have open
    let first = std::env::var("BSPICE_BROWSER_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .filter(|p| *p > 0)
        .unwrap_or(PORT);
    let listener = (first..first.saturating_add(PORTS))
        .find_map(|p| match TcpListener::bind(("127.0.0.1", p)) {
            Ok(l) => Some(l),
            Err(e) => {
                last = format!("port {p}: {e}");
                None
            }
        })
        .ok_or_else(|| {
            format!(
                "no free port from {first} to {} ({last})",
                first.saturating_add(PORTS - 1)
            )
        })?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    ACTIVE.store(true, Ordering::Relaxed);
    let _ = std::fs::create_dir_all(crate::commands::config_dir());
    let _ = std::fs::write(
        state_path(),
        json!({ "port": port, "pid": std::process::id() }).to_string(),
    );
    for &ev in EVENTS {
        app.listen_any(ev, move |e| broadcast(ev, e.payload()));
    }
    let a = app.clone();
    std::thread::Builder::new()
        .name("bs-browser-accept".into())
        .spawn(move || {
            for s in listener.incoming().flatten() {
                let a = a.clone();
                let _ = s.set_read_timeout(Some(Duration::from_secs(30)));
                let _ = std::thread::Builder::new()
                    .name("bs-browser-conn".into())
                    .spawn(move || serve_conn(a, s, port));
            }
        })
        .map_err(|e| e.to_string())?;
    let a = app.clone();
    let wait = idle();
    let _ = std::thread::Builder::new()
        .name("bs-browser-idle".into())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(if wait.as_secs() < 20 { 1 } else { 5 }));
                let idle = {
                    let t = lock(tabs());
                    t.tabs.is_empty() && t.since.elapsed() >= wait
                };
                if idle {
                    log!(
                        "BetterSPICE browser mode: no tab open for {} s, quitting",
                        wait.as_secs()
                    );
                    let _ = std::fs::remove_file(state_path());
                    a.exit(0);
                    return;
                }
            }
        });
    log!("BetterSPICE browser mode on http://127.0.0.1:{port}/");
    Ok(url_for(port))
}

#[derive(Debug, PartialEq, Eq)]
struct Req {
    method: String,
    path: String,
    query: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

/// 请求解析或准入失败的具体类别；服务层据此选择 400、403、404 或 413。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HttpFailure {
    /// 请求行、请求头、长度或分块格式损坏，或连接在读完前关闭。
    BadRequest,
    /// 请求头总大小超过 [`HEAD_MAX`]，或单行超过剩余额度。
    HeadTooLarge,
    /// `Host` 不是本监听地址。
    WrongHost,
    /// 浏览器提供的 `Origin` 不是本服务来源。
    WrongOrigin,
    /// 路由存在，但方法或令牌不符合该路由要求。
    Forbidden,
    /// 路由不存在；为避免把未读取的请求体当成下一条请求，响应后必须关闭连接。
    NotFound,
    /// 声明长度或实际分块内容超过该路由限额；发生在按声明长度分配内存之前。
    BodyTooLarge,
}

/// 路由及其最小必要请求体额度；鉴权方式由路由类型决定。
#[derive(Debug, PartialEq, Eq)]
enum RouteKind {
    /// `/ipc/<cmd>`：只接受 POST 和 `X-BS-Token` 请求头。
    Ipc { cmd: String, body_max: usize },
    /// `/events`：只接受查询参数 `t` 中的令牌。
    Events,
    /// `/bslive/<token>/<op>`：令牌位于路径中，op 可为空。
    Live { token: String },
    /// `/bs-ping`：只接受 `X-BS-Token` 请求头。
    Ping,
    /// 静态 GET/HEAD 资源，不要求令牌；只允许少量附带请求体。
    Asset,
    /// 其它路径或方法：按 404 处理。
    NotFound,
}

/// 从 buffered reader 读取一行，并强制该行不超过 `cap` 字节。
///
/// 背景/约束：`BufRead::read_line` 会持续扩容，不能在读完后才检查长度；这里用 `Take` 最多读取
/// `cap + 1` 字节，防止单个超长请求行或请求头先耗尽内存。只读取请求头，不读取请求体，也不修改网络超时。
///
/// 参数：`r` 为带缓冲的连接读取器；`cap` 为本行允许的最大字节数，请求行还会受总请求头余额约束。
///
/// 返回值：成功时返回包含行尾的字符串；EOF 返回 [`HttpFailure::BadRequest`]，超限返回
/// [`HttpFailure::HeadTooLarge`]，UTF-8 或底层 I/O 错误返回 [`HttpFailure::BadRequest`]。
///
/// 异常/失败行为：不分配超过 `cap + 1` 字节的行缓冲；错误向上传递，由调用方关闭连接。
///
/// 示例：`let line = read_line_bounded(&mut reader, 8192)?;`
fn read_line_bounded<B: BufRead>(r: &mut B, cap: usize) -> Result<String, HttpFailure> {
    let mut line = String::new();
    let n = r
        .take(cap.saturating_add(1) as u64)
        .read_line(&mut line)
        .map_err(|_| HttpFailure::BadRequest)?;
    if n == 0 {
        return Err(HttpFailure::BadRequest);
    }
    if n > cap || !line.ends_with('\n') {
        return Err(HttpFailure::HeadTooLarge);
    }
    Ok(line)
}

/// 只解析 HTTP 请求行与请求头，不读取、不分配请求体。
///
/// 背景/约束：旧实现先按 `Content-Length` 分配最多 1 GiB，再检查 Host/Origin/token，未认证请求可借此
/// 制造内存压力。本函数在空行处立即返回，`Req.body` 保持空向量；调用方必须先完成准入和路由限额检查，
/// 再调用 [`read_body`]。请求行与全部请求头合计不超过 [`HEAD_MAX`]。
///
/// 参数：`r` 为同一 TCP 连接上的 buffered reader，允许其后已经存在下一条请求的字节。
///
/// 返回值：成功返回 `body` 为空的 [`Req`]；空连接返回 [`HttpFailure::BadRequest`]（调用方按无请求关闭），
/// 请求头损坏、EOF 或超限时返回对应错误。
///
/// 异常/失败行为：不读取请求体；请求行缺少方法或目标、请求头非 UTF-8、I/O 失败均拒绝连接。
///
/// 示例：`let req = read_head(&mut reader)?; assert!(req.body.is_empty());`
fn read_head<B: BufRead>(r: &mut B) -> Result<Req, HttpFailure> {
    let line = read_line_bounded(r, HEAD_MAX)?;
    let first_n = line.len();
    let mut parts = line.split_whitespace();
    let method = parts.next().ok_or(HttpFailure::BadRequest)?.to_string();
    let target = parts.next().ok_or(HttpFailure::BadRequest)?.to_string();
    // HTTP/1.1 请求行必须恰好包含 method、target、version 三段。额外空白由 split_whitespace 容忍，
    // 但缺失版本或混入第四段不能被静默忽略，否则后续路由和 framing 判断会基于畸形输入。
    let version = parts.next().ok_or(HttpFailure::BadRequest)?;
    if !version.starts_with("HTTP/") || parts.next().is_some() {
        return Err(HttpFailure::BadRequest);
    }
    let mut headers = HashMap::new();
    let mut head = first_n;
    loop {
        let left = HEAD_MAX.saturating_sub(head);
        if left == 0 {
            return Err(HttpFailure::HeadTooLarge);
        }
        let h = read_line_bounded(r, left)?;
        head += h.len();
        if head > HEAD_MAX {
            return Err(HttpFailure::HeadTooLarge);
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            // 重复的 framing 头不能由 HashMap 静默覆盖。即使两个 Content-Length 数值相同，也拒绝，
            // 避免直连服务器与任何可能的中间层采用不同解析顺序。普通重复头仍沿用原先最后值语义。
            if (key == "content-length" || key == "transfer-encoding") && headers.contains_key(&key) {
                return Err(HttpFailure::BadRequest);
            }
            headers.insert(key, v.trim().to_string());
        }
    }
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target, String::new()),
    };
    Ok(Req {
        method,
        path,
        query,
        headers,
        body: Vec::new(),
    })
}

/// 判断 `Host` 请求头是否精确等于本机回环地址和当前端口。
///
/// 背景/约束：DNS rebinding 防护不能只检查后缀；比较忽略 ASCII 大小写，但不接受额外端口、用户信息或路径。
/// 参数：`host` 为已转为小写名称的请求头原值；`port` 为监听端口。
/// 返回值：仅当 Host 为 `127.0.0.1:<port>` 或 `localhost:<port>` 时返回 true，缺失或其它值均为 false。
/// 异常/失败行为：无 I/O、不 panic；`None` 返回 false。
/// 示例：`assert!(host_allowed(Some("127.0.0.1:47810"), 47810));`
fn host_allowed(host: Option<&str>, port: u16) -> bool {
    let own = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    host.is_some_and(|h| own.iter().any(|o| o.eq_ignore_ascii_case(h)))
}

/// 判断 `Origin` 是否为本服务器的 HTTP 来源，或请求未发送 Origin。
///
/// 背景/约束：浏览器可能省略 Origin；一旦提供，就必须精确匹配 `http://127.0.0.1:<port>` 或
/// `http://localhost:<port>`，忽略 ASCII 大小写但不接受末尾斜杠、其它 scheme 或域名后缀。
/// 参数：`origin` 为请求头原值；`port` 为监听端口。
/// 返回值：`None` 返回 true；匹配本服务来源返回 true，否则 false。
/// 异常/失败行为：无网络和文件访问，不 panic。
/// 示例：`assert!(!origin_allowed(Some("https://127.0.0.1:47810"), 47810));`
fn origin_allowed(origin: Option<&str>, port: u16) -> bool {
    let own = [
        format!("http://127.0.0.1:{port}"),
        format!("http://localhost:{port}"),
    ];
    origin.is_none_or(|o| own.iter().any(|h| o.eq_ignore_ascii_case(h)))
}

/// 按路径和方法识别路由，并给出该路由的请求体上限。
///
/// 背景/约束：`import_file` 的内存字节数组仍需要旧版 1 GiB 兼容额度；普通 IPC、CSV 分块、实时引擎和
/// 静态请求分别使用更小额度。此函数只做字符串分类，不检查令牌、不读取 body，也不执行命令。
/// 参数：`req` 为已解析请求头的请求；`cmd` 从 `/ipc/` 后的原始路径取得，不进行百分号解码，以保持旧行为。
/// 返回值：返回 [`RouteKind`]；未知路径或非 GET/HEAD 的静态候选返回 `NotFound`。
/// 异常/失败行为：无失败结果；空 cmd、空 live op 分别归入 IPC 和 Live，由后续既有逻辑处理。
/// 示例：`let route = classify(&req); assert_eq!(route.body_max(), BODY_IPC_MAX);`
fn classify(req: &Req) -> RouteKind {
    if let Some(cmd) = req.path.strip_prefix("/ipc/") {
        let body_max = match cmd {
            "import_file" => BODY_MAX,
            "csv_begin" | "csv_append" => BODY_CSV_MAX,
            _ => BODY_IPC_MAX,
        };
        RouteKind::Ipc {
            cmd: cmd.to_string(),
            body_max,
        }
    } else if req.path == "/events" {
        RouteKind::Events
    } else if let Some(rest) = req.path.strip_prefix("/bslive/") {
        let (token, _op) = rest.split_once('/').unwrap_or((rest, ""));
        RouteKind::Live {
            token: token.to_string(),
        }
    } else if req.path == "/bs-ping" {
        RouteKind::Ping
    } else if req.method == "GET" || req.method == "HEAD" {
        RouteKind::Asset
    } else {
        RouteKind::NotFound
    }
}

impl RouteKind {
    /// 返回当前路由允许的最大请求体字节数。
    ///
    /// 背景/约束：鉴权和声明长度预检共用同一限额，避免服务层与测试各自维护一套数字。
    /// 参数：`self` 为已识别的路由；IPC 使用分类时按命令选择的值，其余路由使用固定额度。
    /// 返回值：字节上限；`NotFound` 返回 0，因为未知路由的 body 不会被读取。
    /// 异常/失败行为：无失败或副作用。
    /// 示例：`assert_eq!(RouteKind::Ping.body_max(), BODY_NONE_MAX);`
    fn body_max(&self) -> usize {
        match self {
            RouteKind::Ipc { body_max, .. } => *body_max,
            RouteKind::Events | RouteKind::Ping | RouteKind::Asset => BODY_NONE_MAX,
            RouteKind::Live { .. } => BODY_LIVE_MAX,
            RouteKind::NotFound => 0,
        }
    }

    /// 按路由原有令牌位置检查请求是否已授权。
    ///
    /// 背景/约束：`/ipc` 与 `/bs-ping` 使用 `X-BS-Token`，`/events` 只接受查询参数 `t`，
    /// `/bslive` 使用路径首段；静态资源保持公开。IPC 还必须为 POST。比较使用常量时间实现。
    /// 参数：`self` 为路由；`req` 提供方法、查询和请求头；`want` 为当前安装的预期令牌，测试可传入固定值。
    /// 返回值：路由允许该方法且令牌匹配时 true；静态 GET/HEAD 始终 true；未知路由 false。
    /// 异常/失败行为：缺失、畸形或长度不同的令牌均返回 false，不读取令牌文件、不产生网络副作用。
    /// 示例：`assert!(route.authorized(&req, &"a".repeat(64)));`
    fn authorized(&self, req: &Req, want: &str) -> bool {
        let header_token = req.headers.get("x-bs-token").map(String::as_str);
        match self {
            RouteKind::Ipc { .. } => req.method == "POST" && token_matches(header_token, want),
            RouteKind::Events => token_matches(query_get(&req.query, "t"), want),
            RouteKind::Live { token } => token_matches(Some(token), want),
            RouteKind::Ping => token_matches(header_token, want),
            RouteKind::Asset => true,
            RouteKind::NotFound => false,
        }
    }
}

/// 在读取任何请求体之前完成 Host、Origin、路由、令牌和声明长度检查。
///
/// 背景/约束：这是修复“未认证超大 Content-Length 先分配 body”的核心纯函数。检查顺序固定为
/// Host → Origin → 路由 → 授权 → Transfer-Encoding/Content-Length  framing 与长度；因此未认证请求即使声明
/// 超大长度也只会得到 `Forbidden`，不会进入 body 分配。对 chunked 请求只能先拒绝同时携带 CL 的歧义 framing，
/// 实际块大小由 [`read_chunked`] 在读取时继续限幅。
/// 参数：`req` 为仅含请求头的请求；`port` 为实际监听端口；`want_token` 为惰性令牌提供者，生产环境传
/// `token` 函数，测试传入返回固定字符串的闭包。
/// 返回值：准入成功返回该路由的 body 上限；失败返回 [`HttpFailure`]，调用方不得继续读取或分派 body。
/// 异常/失败行为：未知路由返回 `NotFound`；错误 Host/Origin/令牌分别返回对应错误；非法长度、CL 与 chunked
/// 并存或声明长度超过上限返回 `BadRequest`/`BodyTooLarge`。本函数不分配 body；提供者只在 Host/Origin、
/// 路由检查通过且不是公开静态资源时调用，错误 Host/Origin 不会触发令牌文件读写。
/// 示例：`let limit = admit(&req, port, token)?; assert!(limit <= BODY_MAX);`
fn admit<F, T>(req: &Req, port: u16, want_token: F) -> Result<usize, HttpFailure>
where
    F: FnOnce() -> T,
    T: AsRef<str>,
{
    if !host_allowed(req.headers.get("host").map(String::as_str), port) {
        return Err(HttpFailure::WrongHost);
    }
    if !origin_allowed(req.headers.get("origin").map(String::as_str), port) {
        return Err(HttpFailure::WrongOrigin);
    }
    let route = classify(req);
    if route == RouteKind::NotFound {
        return Err(HttpFailure::NotFound);
    }
    if route != RouteKind::Asset && !route.authorized(req, want_token().as_ref()) {
        return Err(HttpFailure::Forbidden);
    }
    let limit = route.body_max();
    let chunked = req
        .headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
    let length = req
        .headers
        .get("content-length")
        .map(|v| v.parse::<usize>().map_err(|_| HttpFailure::BadRequest))
        .transpose()?;
    if chunked && length.is_some() {
        return Err(HttpFailure::BadRequest);
    }
    if length.is_some_and(|n| n > limit) {
        return Err(HttpFailure::BodyTooLarge);
    }
    Ok(limit)
}

/// 读取已准入请求的 body，并在分配和复制过程中执行路由限额。
///
/// 背景/约束：固定长度请求先再次检查 `Content-Length`，然后才 `vec![0; len]`；chunked 请求逐块检查
/// 累计长度，防止声明长度伪造或多个块绕过上限。调用方必须已经通过 [`admit`]。
/// 参数：`r` 为连接 buffered reader；`headers` 为同一请求的请求头；`limit` 为该路由允许的最大字节数。
/// 返回值：成功返回完整 body；连接提前结束、长度非法或 chunked 格式错误返回 `BadRequest`，超限返回
/// `BodyTooLarge`。
/// 异常/失败行为：固定长度超限时不分配 body；chunked 超限前已分配的累计缓冲随错误释放，不返回部分内容。
/// 示例：`let body = read_body(&mut reader, &req.headers, 4096)?;`
fn read_body<B: BufRead>(
    r: &mut B,
    headers: &HashMap<String, String>,
    limit: usize,
) -> Result<Vec<u8>, HttpFailure> {
    let chunked = headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
    if chunked {
        return read_chunked(r, limit);
    }
    let len = headers
        .get("content-length")
        .map(|v| v.parse::<usize>().map_err(|_| HttpFailure::BadRequest))
        .transpose()?
        .unwrap_or(0);
    if len > limit {
        return Err(HttpFailure::BodyTooLarge);
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body)
        .map_err(|_| HttpFailure::BadRequest)?;
    Ok(body)
}

/// 读取一个 chunked 请求体（RFC 9112 7.1），跳过 trailer，并强制累计上限。
///
/// 背景/约束：块声明大小不可信；每次先做加法溢出和剩余额度检查，再扩容和 `read_exact`，因此声明一个
/// 超大块或发送多个累计超限块都不会得到无界缓冲。块大小行本身限制为 8192 字节，trailer 也逐行限长。
/// 参数：`r` 为连接 buffered reader；`limit` 为整个解压后 body 的最大累计字节数，不含 chunk  framing。
/// 返回值：读到最后一个零块和空 trailer 后返回完整 body；EOF、非法十六进制、损坏 CRLF 或超长行返回
/// `BadRequest`，累计大小超过 `limit` 或发生整数溢出返回 `BodyTooLarge`。
/// 异常/失败行为：不返回部分 body；错误后连接必须关闭，避免把剩余字节误解析为下一请求。
/// 示例：`let bytes = read_chunked(&mut reader, 1 << 20)?;`
fn read_chunked<B: BufRead>(r: &mut B, limit: usize) -> Result<Vec<u8>, HttpFailure> {
    let mut body = Vec::new();
    loop {
        let line = read_line_bounded(r, 8192)?;
        let size = usize::from_str_radix(line.trim().split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| HttpFailure::BadRequest)?;
        if size == 0 {
            loop {
                let t = read_line_bounded(r, HEAD_MAX)?;
                if t.trim().is_empty() {
                    return Ok(body);
                }
            }
        }
        let next = body
            .len()
            .checked_add(size)
            .ok_or(HttpFailure::BodyTooLarge)?;
        if next > limit {
            return Err(HttpFailure::BodyTooLarge);
        }
        let at = body.len();
        body.resize(next, 0);
        r.read_exact(&mut body[at..])
            .map_err(|_| HttpFailure::BadRequest)?;
        let mut crlf = [0u8; 2];
        r.read_exact(&mut crlf)
            .map_err(|_| HttpFailure::BadRequest)?;
    }
}

/// Ends a connection after a refusal without a reset: stop sending, then read what the client still sends.
fn close(out: &mut TcpStream) {
    let _ = out.shutdown(std::net::Shutdown::Write);
    let _ = out.set_read_timeout(Some(Duration::from_millis(500)));
    let mut sink = [0u8; 4096];
    while matches!(out.read(&mut sink), Ok(n) if n > 0) {}
}

fn query_get<'a>(q: &'a str, key: &str) -> Option<&'a str> {
    q.split('&')
        .find_map(|kv| kv.strip_prefix(key).and_then(|v| v.strip_prefix('=')))
}

/// 常量时间比较请求令牌与调用方提供的预期令牌。
///
/// 背景/约束：相同长度时逐字节按位或累计差异，避免普通字符串比较在首个不同字符处提前返回；长度不同
/// 仍立即拒绝。此函数不访问文件系统或全局令牌状态，供服务层和无副作用回归测试复用。
/// 参数：`t` 为请求中的可选令牌；`want` 为当前安装或测试注入的预期令牌。
/// 返回值：仅当两者均存在、长度相同且所有字节相等时为 true。
/// 异常/失败行为：`t` 为 `None` 或长度不同返回 false，不 panic。
/// 示例：`assert!(token_matches(Some("abc"), "abc"));`
fn token_matches(t: Option<&str>, want: &str) -> bool {
    let want = want.as_bytes();
    t.is_some_and(|t| {
        t.len() == want.len() && t.bytes().zip(want).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
    })
}

const CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";

/// 向浏览器写一个完整的 HTTP/1.1 响应。
///
/// 背景/约束：所有响应统一带 `Cache-Control: no-store`、nosniff 和 frame 拒绝头；413 使用 RFC 9110
/// 的 “Content Too Large” 原因短语。此函数不关闭 socket，调用方按请求 keep-alive 或错误类别决定。
/// 参数：`s` 为已克隆的 TCP 输出流；`status` 为状态码；`ctype` 为 Content-Type；`body` 为完整响应字节；
/// `extra` 为附加响应头（目前用于 IPC 的 `X-BS-Error`），值必须已经是安全的 header 文本。
/// 返回值：响应头、body 和 flush 全部成功时 true；任一写入失败时 false。
/// 异常/失败行为：不 panic、不转换状态码；写失败由调用方关闭连接。
/// 示例：`if !respond(&mut out, 403, "text/plain", b"no token", &[]) { return; }`
fn respond(
    s: &mut TcpStream,
    status: u16,
    ctype: &str,
    body: &[u8],
    extra: &[(&str, String)],
) -> bool {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        410 => "Gone",
        413 => "Content Too Large",
        _ => "Error",
    };
    let mut h = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n",
        body.len()
    );
    for (k, v) in extra {
        h.push_str(&format!("{k}: {v}\r\n"));
    }
    h.push_str("\r\n");
    s.write_all(h.as_bytes()).is_ok() && s.write_all(body).is_ok() && s.flush().is_ok()
}

/// 处理一个浏览器 TCP 连接上的串行 HTTP 请求。
///
/// 背景/约束：连接可按 keep-alive 处理多个请求，但每个请求都必须先读请求头并完成 Host/Origin/token、
/// 路由和长度检查，然后才读取 body；未知路由或认证失败后关闭连接，避免把未读 body 误当下一请求。
/// `/events` 进入原有长连接事件循环后不返回；`/bslive/<token>/<op>` 的 token 仍保留在原路径位置。
/// 参数：`app` 为 Tauri 应用句柄，供 IPC/静态资源命令使用；`stream` 为已设置读超时的接入 socket；
/// `port` 为本次监听端口，用于精确 Host/Origin 校验。
/// 返回值：无；对端关闭、写入失败、严重请求错误、认证失败或需要关闭时返回。
/// 异常/失败行为：坏请求头返回 400，Host/Origin/token 失败返回 403，未知路由返回 404，声明或实际 body
/// 超限返回 413；截断的 body 直接关闭。任何失败都不会把未认证 body 分派给 IPC。
/// 示例：由 `start` 对每个 accept 的连接调用 `std::thread::spawn(move || serve_conn(app, stream, port));`。
fn serve_conn<R: Runtime>(app: tauri::AppHandle<R>, stream: TcpStream, port: u16) {
    let Ok(mut out) = stream.try_clone() else {
        return;
    };
    let mut r = BufReader::new(stream);
    loop {
        let mut req = match read_head(&mut r) {
            Ok(req) => req,
            Err(HttpFailure::BadRequest) => return,
            Err(_) => {
                let _ = respond(&mut out, 400, "text/plain", b"bad request", &[]);
                close(&mut out);
                return;
            }
        };
        let route = classify(&req);
        let limit = match admit(&req, port, token) {
            Ok(limit) => limit,
            Err(HttpFailure::WrongHost) => {
                respond(&mut out, 403, "text/plain", b"wrong host", &[]);
                close(&mut out);
                return;
            }
            Err(HttpFailure::WrongOrigin) => {
                respond(&mut out, 403, "text/plain", b"wrong origin", &[]);
                close(&mut out);
                return;
            }
            Err(HttpFailure::Forbidden) => {
                respond(&mut out, 403, "text/plain", b"no token", &[]);
                close(&mut out);
                return;
            }
            Err(HttpFailure::NotFound) => {
                respond(&mut out, 404, "text/plain", b"not found", &[]);
                close(&mut out);
                return;
            }
            Err(HttpFailure::BodyTooLarge) => {
                respond(&mut out, 413, "text/plain", b"request body too large", &[]);
                close(&mut out);
                return;
            }
            Err(_) => {
                respond(&mut out, 400, "text/plain", b"bad request", &[]);
                close(&mut out);
                return;
            }
        };
        req.body = match read_body(&mut r, &req.headers, limit) {
            Ok(body) => body,
            Err(HttpFailure::BodyTooLarge) => {
                respond(&mut out, 413, "text/plain", b"request body too large", &[]);
                close(&mut out);
                return;
            }
            Err(_) => {
                close(&mut out);
                return;
            }
        };
        let ok = match route {
            RouteKind::Ipc { cmd, .. } => {
                let (status, ctype, body, rejected) = ipc(&app, &cmd, &req);
                // a rejected command is an answer, not a failed request: the browser would log a 400 as a resource error
                let extra: &[(&str, String)] = if rejected {
                    &[("X-BS-Error", String::new())]
                } else {
                    &[]
                };
                respond(&mut out, status, ctype, &body, extra)
            }
            RouteKind::Events => {
                // SSE 没有请求体可读，生命周期由事件通道和写失败决定；清除普通请求的读超时，
                // 避免影响后续对 cloned stream 的状态或让连接继承不必要的 30 秒读限制。
                let _ = out.set_read_timeout(None);
                events(out);
                return;
            }
            RouteKind::Live { .. } => {
                let rest = req.path.strip_prefix("/bslive/").unwrap_or_default();
                let (_tok, op) = rest.split_once('/').unwrap_or((rest, ""));
                live(&mut out, op, &req)
            }
            RouteKind::Ping => {
                let tabs = lock(tabs()).tabs.len();
                let live = LIVE_CALLS.load(Ordering::Relaxed);
                respond(
                    &mut out,
                    200,
                    "text/plain",
                    format!(
                        "betterspice-browser {} tabs={tabs} live={live}",
                        env!("CARGO_PKG_VERSION")
                    )
                    .as_bytes(),
                    &[],
                )
            }
            RouteKind::Asset => asset(&app, &mut out, &req.path),
            RouteKind::NotFound => unreachable!("admit rejects unknown routes before body reads"),
        };
        if !ok
            || req
                .headers
                .get("connection")
                .is_some_and(|c| c.eq_ignore_ascii_case("close"))
        {
            close(&mut out);
            return;
        }
    }
}

/// A command through Tauri's own dispatcher, as the hidden host webview's page would send it.
/// (status, content type, body, rejected): a rejection (the command's error, or arguments it cannot take) comes back
/// with status 200 and the `X-BS-Error` header; the page's invoke rejects with the body.
fn ipc<R: Runtime>(
    app: &tauri::AppHandle<R>,
    cmd: &str,
    req: &Req,
) -> (u16, &'static str, Vec<u8>, bool) {
    let fail = |m: String| {
        (
            200,
            "application/json",
            Value::String(m).to_string().into_bytes(),
            true,
        )
    };
    let Some(webview) = app.get_webview_window("main") else {
        return fail("the browser-mode host is gone".into());
    };
    let url = match webview.url() {
        Ok(u) => u,
        Err(e) => return fail(format!("the browser-mode host has no address: {e}")),
    };
    let raw = req
        .headers
        .get("content-type")
        .is_some_and(|c| c.starts_with("application/octet-stream"));
    let body = if raw {
        InvokeBody::Raw(req.body.clone())
    } else if req.body.is_empty() {
        InvokeBody::Json(json!({}))
    } else {
        match serde_json::from_slice(&req.body) {
            Ok(v) => InvokeBody::Json(v),
            Err(e) => return fail(format!("the arguments are not JSON: {e}")),
        }
    };
    let (tx, rx) = channel::<InvokeResponse>();
    let request = tauri::webview::InvokeRequest {
        cmd: cmd.to_string(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url,
        body,
        headers: tauri::http::HeaderMap::new(),
        invoke_key: app.invoke_key().to_string(),
    };
    webview.on_message(
        request,
        Box::new(move |_w, _cmd, response, _ok, _err| {
            let _ = tx.send(response);
        }),
    );
    match rx.recv() {
        Ok(InvokeResponse::Ok(InvokeResponseBody::Json(s))) => {
            (200, "application/json", s.into_bytes(), false)
        }
        Ok(InvokeResponse::Ok(InvokeResponseBody::Raw(b))) => {
            (200, "application/octet-stream", b, false)
        }
        Ok(InvokeResponse::Err(e)) => (200, "application/json", e.0.to_string().into_bytes(), true),
        Err(_) => fail(format!("\"{cmd}\" gave no answer")),
    }
}

/// The event stream of one tab, until it closes.
fn events(mut out: TcpStream) {
    let (tx, rx) = channel::<String>();
    let id = {
        let mut t = lock(tabs());
        let id = t.next;
        t.next += 1;
        t.tabs.push((id, tx.clone()));
        id
    };
    // the browser hangs up when the tab closes or reloads: notice it at once (a write only fails a ping or two later),
    // so the tab count and the idle clock are right
    if let Ok(mut rd) = out.try_clone() {
        let _ = std::thread::Builder::new()
            .name("bs-browser-tab".into())
            .spawn(move || {
                let mut sink = [0u8; 256];
                while matches!(rd.read(&mut sink), Ok(n) if n > 0) {}
                let _ = tx.send(String::new());
            });
    }
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: keep-alive\r\n\r\n: open\n\n";
    let mut alive = out.write_all(head.as_bytes()).is_ok() && out.flush().is_ok();
    while alive {
        let chunk = match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(m) if m.is_empty() => break,
            Ok(m) => format!("data: {m}\n\n"),
            Err(RecvTimeoutError::Timeout) => ": ping\n\n".to_string(),
            Err(RecvTimeoutError::Disconnected) => break,
        };
        alive = out.write_all(chunk.as_bytes()).is_ok() && out.flush().is_ok();
    }
    let mut t = lock(tabs());
    t.tabs.retain(|(i, _)| *i != id);
    if t.tabs.is_empty() {
        t.since = Instant::now();
    }
}

/// A native live engine call (live_native.rs), answered on this connection.
fn live(out: &mut TcpStream, op: &str, req: &Req) -> bool {
    LIVE_CALLS.fetch_add(1, Ordering::Relaxed);
    let uri = format!(
        "http://bslive.localhost/{op}{}{}",
        if req.query.is_empty() { "" } else { "?" },
        req.query
    );
    let method = if req.method == "OPTIONS" {
        tauri::http::Method::OPTIONS
    } else {
        tauri::http::Method::POST
    };
    let Ok(request) = tauri::http::Request::builder()
        .method(method)
        .uri(uri)
        .body(req.body.clone())
    else {
        return respond(out, 400, "text/plain", b"bad live call", &[]);
    };
    let (tx, rx) = channel();
    crate::live_native::handle_with(
        request,
        Box::new(move |r| {
            let _ = tx.send(r);
        }),
    );
    match rx.recv() {
        Ok(r) => {
            let status = r.status().as_u16();
            let session = r
                .headers()
                .get("x-bslive-session")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let extra: Vec<(&str, String)> = session
                .map(|s| vec![("x-bslive-session", s)])
                .unwrap_or_default();
            respond(out, status, "application/octet-stream", r.body(), &extra)
        }
        Err(_) => respond(out, 410, "text/plain", b"session ended", &[]),
    }
}

fn mime_of(path: &str) -> &'static str {
    match path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "ico" => "image/x-icon",
        "txt" | "csv" => "text/plain; charset=utf-8",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// Validate a decoded asset path before either resolver sees it. Only normal relative path components are allowed;
/// in particular `%2e%2e%2f` must not survive decoding and become a parent traversal.
fn asset_relative(decoded: &str) -> Option<&std::path::Path> {
    if decoded.contains('\0') || decoded.contains('\\') { return None; }
    let rel = std::path::Path::new(decoded.trim_start_matches('/'));
    if rel.as_os_str().is_empty() || !rel.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return None;
    }
    Some(rel)
}

/// Resolve an existing dev-dist file and refuse symlinks or any other target outside the distribution root.
fn dev_asset(root: &std::path::Path, rel: &std::path::Path) -> Option<Vec<u8>> {
    let root = std::fs::canonicalize(root).ok()?;
    let file = std::fs::canonicalize(root.join(rel)).ok()?;
    if !file.starts_with(&root) || !file.is_file() { return None; }
    std::fs::read(file).ok()
}

/// A file of the UI: embedded in the app, or from `BSPICE_UI_DIST` (dev builds load the UI from a dev server).
fn asset<R: Runtime>(app: &tauri::AppHandle<R>, out: &mut TcpStream, path: &str) -> bool {
    let path = if path == "/" { "/index.html" } else { path };
    let decoded = percent_decode(path);
    let Some(rel) = asset_relative(&decoded) else {
        return respond(out, 404, "text/plain", b"not found", &[]);
    };
    let (bytes, mime) = match app.asset_resolver().get(decoded.clone()) {
        Some(a) => (a.bytes, a.mime_type),
        None => match std::env::var_os("BSPICE_UI_DIST")
            .map(PathBuf::from)
            .and_then(|d| dev_asset(&d, rel))
        {
            Some(b) => (b, mime_of(&decoded).to_string()),
            None => return respond(out, 404, "text/plain", b"not found", &[]),
        },
    };
    let mut extra = vec![];
    if mime.starts_with("text/html") {
        // the app's rules, written here: Tauri's computed policy lists a hash for every file (55 kB of header). The UI has
        // no inline script; 'self' covers /ipc, /events and /bslive. Never inside a frame.
        extra.push(("Content-Security-Policy", CSP.to_string()));
    }
    respond(out, 200, &mime, &bytes, &extra)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn decodes_paths_and_reads_queries() {
        assert_eq!(percent_decode("/assets/a%20b.js"), "/assets/a b.js");
        assert_eq!(percent_decode("/x%2"), "/x%2");
        assert_eq!(query_get("a=1&t=abc&s=2", "t"), Some("abc"));
        assert_eq!(query_get("tt=1", "t"), None);
    }

    #[test]
    fn tokens_are_long_hex_and_differ() {
        // (token() itself is not called: it keeps its file in the user's settings folder)
        let t = random_token();
        assert_eq!(t.len(), 64);
        assert!(t.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t, random_token());
    }

    /// 测试用固定令牌，仅存在于当前进程内存，不读取或创建用户的 browser-token。
    const TEST_TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /// 从原始 HTTP 报文中解析请求头并完成测试端口的准入。
    ///
    /// 背景/约束：回归测试不能调用真实 `token()`，以免访问用户配置目录；此辅助函数统一注入固定令牌。
    /// 参数：`raw` 为从请求行开始的完整报文；`port` 为 Host/Origin 期望端口；`token` 为预期令牌。
    /// 返回值：成功返回 `(请求头, body 上限)`；失败返回 [`HttpFailure`]。不读取 body。
    /// 异常/失败行为：请求头格式错误或准入失败时原样返回错误。
    /// 示例：`let (req, limit) = admit_raw(raw, 47810, TEST_TOKEN).unwrap();`
    fn admit_raw(raw: &[u8], port: u16, token: &str) -> Result<(Req, usize), HttpFailure> {
        let mut cursor = std::io::Cursor::new(raw);
        let req = read_head(&mut cursor)?;
        let limit = admit(&req, port, || token.to_string())?;
        Ok((req, limit))
    }

    /// 验证 Content-Length、chunked、trailer、keep-alive 和截断 body 的旧行为。
    ///
    /// 背景/约束：请求现在分为 `read_head`、`admit`、`read_body` 三步，合法浏览器请求仍须能在同一连接
    /// 连续读取，chunked 扩展和 trailer 不得进入 body。参数：无；所有报文均为内存字节。
    /// 返回值：无；断言失败时 panic。异常/失败行为：不访问网络、用户令牌文件或真实 Tauri 状态。
    /// 示例：`cargo test -p betterspice --lib browser::tests::reads_requests_with_a_length_or_in_chunks`。

    /// Only the user can read the token: whoever has it runs every app command while browser mode runs. A file an
    /// older version left readable by others (or another account put there) is replaced by a new token.
    #[cfg(unix)]
    #[test]
    fn the_token_file_is_private_to_the_user() {
        use std::os::unix::fs::PermissionsExt;
        let d = std::env::temp_dir().join(format!("bs-browser-token-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let p = d.join("config").join("browser-token");
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let t = token_at(&p);
        assert_eq!(t.len(), 64);
        assert_eq!(mode(&p), 0o600, "token file");
        assert_eq!(mode(p.parent().unwrap()), 0o700, "token folder");
        assert_eq!(token_at(&p), t, "the token is kept");
        // a file others could read (an older version wrote it so, or another account put it there): its token may be
        // known, so a new one replaces it
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        let t2 = token_at(&p);
        assert_ne!(t2, t, "a token others could read is kept");
        assert_eq!(std::fs::read_to_string(&p).unwrap(), t2, "the new token is kept");
        assert_eq!(mode(&p), 0o600, "an older readable file");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn reads_requests_with_a_length_or_in_chunks() {
        let raw = b"POST /ipc/app_info?x=1 HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\r\nContent-Length: 2\r\n\r\n{}GET / HTTP/1.1\r\nHost: 127.0.0.1:47810\r\n\r\n";
        let mut r = std::io::Cursor::new(&raw[..]);
        let mut a = read_head(&mut r).expect("first head");
        let limit =
            admit(&a, 47810, || TEST_TOKEN.to_string()).expect("authenticated first request");
        a.body = read_body(&mut r, &a.headers, limit).expect("first body");
        assert_eq!(
            (
                a.method.as_str(),
                a.path.as_str(),
                a.query.as_str(),
                a.body.as_slice()
            ),
            ("POST", "/ipc/app_info", "x=1", &b"{}"[..])
        );
        assert_eq!(
            a.headers.get("host").map(String::as_str),
            Some("127.0.0.1:47810")
        );
        let b = read_head(&mut r).expect("second, same connection");
        assert_eq!(
            (b.method.as_str(), b.path.as_str(), b.body.len()),
            ("GET", "/", 0)
        );
        let limit = admit(&b, 47810, || -> String {
            panic!("static assets must not load the token")
        })
        .expect("public static request");
        assert_eq!(limit, BODY_NONE_MAX);
        assert!(read_head(&mut r).is_err());
        let raw = b"POST /ipc/x HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"a\"\r\n3;ext=1\r\n:1}\r\n0\r\nX-Trailer: y\r\n\r\nGET /z HTTP/1.1\r\nHost: 127.0.0.1:47810\r\n\r\n";
        let mut r = std::io::Cursor::new(&raw[..]);
        let a = read_head(&mut r).expect("chunked head");
        let limit = admit(&a, 47810, || TEST_TOKEN.to_string()).expect("chunked admission");
        assert_eq!(
            read_body(&mut r, &a.headers, limit).expect("chunked"),
            b"{\"a\":1}"
        );
        assert_eq!(read_head(&mut r).expect("after the chunks").path, "/z");
        // a cut-off body is no request; the header and declared length are valid
        let raw = b"POST /ipc/x HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\r\nContent-Length: 9\r\n\r\n{}";
        let mut r = std::io::Cursor::new(&raw[..]);
        let a = read_head(&mut r).expect("truncated body head");
        let limit = admit(&a, 47810, || TEST_TOKEN.to_string()).unwrap();
        assert!(read_body(&mut r, &a.headers, limit).is_err());
    }

    /// 证明四种需要令牌的路由在未认证时不会按 1 GiB Content-Length 分配或读取 body。
    ///
    /// 背景/约束：这是本次安全修复的核心回归测试；游标位置必须停在请求头末尾，确保没有提前消费 body。
    /// 参数：无；覆盖 `/ipc`、`/bs-ping`、`/events` 和 `/bslive` 的原始令牌位置。
    /// 返回值：无；任一断言失败时 panic。
    /// 异常/失败行为：测试只构造内存请求，不创建令牌文件；预期所有路由返回 `Forbidden`。
    /// 示例：`cargo test -p betterspice --lib browser::tests::unauthenticated_large_length_is_refused_before_body_allocation`。
    #[test]
    fn unauthenticated_large_length_is_refused_before_body_allocation() {
        for (target, token_header) in [
            ("/ipc/app_info", ""),
            ("/bs-ping", ""),
            ("/events?t=wrong", ""),
            ("/bslive/wrong/new", ""),
        ] {
            let raw = format!(
                "POST {target} HTTP/1.1\r\nHost: 127.0.0.1:47810\r\n{token_header}Content-Length: 1073741824\r\n\r\n"
            );
            let mut cursor = std::io::Cursor::new(raw.as_bytes());
            let req = read_head(&mut cursor).expect("headers only");
            assert!(req.body.is_empty(), "{target}");
            let failure = admit(&req, 47810, || TEST_TOKEN.to_string()).unwrap_err();
            assert_eq!(failure, HttpFailure::Forbidden, "{target}");
            assert_eq!(
                cursor.position(),
                raw.len() as u64,
                "body bytes were not consumed or copied: {target}"
            );
        }
    }

    /// 验证 Host/Origin 的精确匹配和三种原有 token 传递形式。
    ///
    /// 背景/约束：修复不得破坏 `/events?t=`、`/bslive/<token>/` 和静态 `/?bs=` 启动形式，同时必须拒绝
    /// 恶意 Host、Origin 和缺失令牌。参数：无；使用固定端口 47810 和测试令牌。
    /// 返回值：无；断言失败时 panic。异常/失败行为：所有输入均在内存中，不触发真实令牌读取。
    /// 示例：`admit_raw` 对错误 Host 返回 `WrongHost`，对合法 `/events` 返回 `BODY_NONE_MAX`。
    #[test]
    fn host_origin_and_token_keep_their_original_forms() {
        assert_eq!(
            admit_raw(
                b"GET /bs-ping HTTP/1.1\r\nHost: evil.example:47810\r\n\r\n",
                47810,
                TEST_TOKEN
            ),
            Err(HttpFailure::WrongHost)
        );
        assert_eq!(admit_raw(b"GET /bs-ping HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nOrigin: http://evil.example\r\n\r\n", 47810, TEST_TOKEN), Err(HttpFailure::WrongOrigin));
        assert_eq!(
            admit_raw(
                b"GET /bs-ping HTTP/1.1\r\nHost: 127.0.0.1:47810\r\n\r\n",
                47810,
                TEST_TOKEN
            ),
            Err(HttpFailure::Forbidden)
        );
        assert_eq!(admit_raw(format!("GET /events?t={TEST_TOKEN} HTTP/1.1\r\nHost: localhost:47810\r\nOrigin: http://localhost:47810\r\n\r\n").as_bytes(), 47810, TEST_TOKEN).unwrap().1, BODY_NONE_MAX);
        assert_eq!(admit_raw(format!("POST /bslive/{TEST_TOKEN}/new HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nContent-Length: 2\r\n\r\n").as_bytes(), 47810, TEST_TOKEN).unwrap().1, BODY_LIVE_MAX);
        assert_eq!(
            admit_raw(
                b"GET /?bs=anything HTTP/1.1\r\nHost: 127.0.0.1:47810\r\n\r\n",
                47810,
                TEST_TOKEN
            )
            .unwrap()
            .1,
            BODY_NONE_MAX
        );
    }

    /// 验证认证后的声明长度、路由额度、chunked 实际大小和歧义 framing 均被强制检查。
    ///
    /// 背景/约束：普通 ping 只允许少量 body，CSV 分块使用独立上限，`import_file` 保留 1 GiB 兼容额度；
    /// chunked 不能因没有 Content-Length 而绕过限制。参数：无；不分配声明为 1 GiB 的缓冲区，只做预检。
    /// 返回值：无；断言失败时 panic。异常/失败行为：超限返回 `BodyTooLarge`，CL 与 TE 并存返回 `BadRequest`。
    /// 示例：`cargo test ... authenticated_declared_and_chunked_bodies_are_limited`。
    #[test]
    fn authenticated_declared_and_chunked_bodies_are_limited() {
        let raw = format!(
            "POST /bs-ping HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: {TEST_TOKEN}\r\nContent-Length: {}\r\n\r\n",
            BODY_NONE_MAX + 1
        );
        assert_eq!(
            admit_raw(raw.as_bytes(), 47810, TEST_TOKEN),
            Err(HttpFailure::BodyTooLarge)
        );
        let raw = format!(
            "POST /ipc/csv_append HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: {TEST_TOKEN}\r\nContent-Length: {}\r\n\r\n",
            BODY_CSV_MAX + 1
        );
        assert_eq!(
            admit_raw(raw.as_bytes(), 47810, TEST_TOKEN),
            Err(HttpFailure::BodyTooLarge)
        );
        let raw = format!(
            "POST /ipc/import_file HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: {TEST_TOKEN}\r\nContent-Length: {BODY_MAX}\r\n\r\n"
        );
        assert_eq!(
            admit_raw(raw.as_bytes(), 47810, TEST_TOKEN).unwrap().1,
            BODY_MAX
        );
        let raw = format!(
            "POST /ipc/x HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: {TEST_TOKEN}\r\nTransfer-Encoding: chunked\r\n\r\n10001\r\n"
        );
        let mut cursor = std::io::Cursor::new(raw.as_bytes());
        let req = read_head(&mut cursor).unwrap();
        let limit = admit(&req, 47810, || TEST_TOKEN.to_string()).unwrap();
        assert_eq!(
            read_body(&mut cursor, &req.headers, BODY_NONE_MAX.min(limit)),
            Err(HttpFailure::BodyTooLarge)
        );
        let both = format!(
            "POST /ipc/x HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-BS-Token: {TEST_TOKEN}\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n"
        );
        assert_eq!(
            admit_raw(both.as_bytes(), 47810, TEST_TOKEN),
            Err(HttpFailure::BadRequest)
        );
    }

    /// 验证重复 framing 头和畸形请求行在读取 body 前被拒绝。
    ///
    /// 背景/约束：HashMap 会覆盖重复头，必须在插入前单独拦截 Content-Length 与 Transfer-Encoding。
    /// 请求行必须有 method、target、HTTP version 三段，防止缺失版本或额外字段被静默接受。
    /// 参数：无；所有输入均为内存字节。返回值：无；断言失败时 panic。
    /// 异常/失败行为：只调用只读解析函数，不监听端口或访问令牌文件。
    /// 示例：重复 CL 的报文由 `read_head` 返回 `BadRequest`。
    #[test]
    fn duplicate_framing_headers_and_malformed_request_lines_are_refused() {
        let duplicate_length = b"POST /ipc/x HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}";
        let mut cursor = std::io::Cursor::new(duplicate_length.as_slice());
        assert_eq!(read_head(&mut cursor), Err(HttpFailure::BadRequest));

        let duplicate_te = b"POST /ipc/x HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nTransfer-Encoding: chunked\r\nTransfer-Encoding: chunked\r\n\r\n";
        let mut cursor = std::io::Cursor::new(duplicate_te.as_slice());
        assert_eq!(read_head(&mut cursor), Err(HttpFailure::BadRequest));

        for request_line in [
            "GET /\r\nHost: 127.0.0.1:47810\r\n\r\n",
            "GET / HTTP/1.1 extra\r\nHost: 127.0.0.1:47810\r\n\r\n",
            "GET / NOT-HTTP/1.1\r\nHost: 127.0.0.1:47810\r\n\r\n",
        ] {
            let mut cursor = std::io::Cursor::new(request_line.as_bytes());
            assert_eq!(read_head(&mut cursor), Err(HttpFailure::BadRequest));
        }
    }

    /// 验证超长请求头在读取阶段被总额度和单行额度拒绝。
    ///
    /// 背景/约束：不能先把整个超大 header 读入 String 再检查；本测试构造超过 `HEAD_MAX` 的单个值。
    /// 参数：无；输入为内存中的 GET 报文。返回值：无；预期 `HeadTooLarge`，断言失败时 panic。
    /// 异常/失败行为：不关闭真实连接、不访问磁盘。示例：`read_head(&mut Cursor::new(raw))` 返回该错误。
    #[test]
    fn oversized_head_is_bounded_before_header_storage() {
        let raw = format!(
            "GET / HTTP/1.1\r\nHost: 127.0.0.1:47810\r\nX-Big: {}\r\n\r\n",
            "x".repeat(HEAD_MAX + 100)
        );
        let mut cursor = std::io::Cursor::new(raw.as_bytes());
        assert_eq!(read_head(&mut cursor), Err(HttpFailure::HeadTooLarge));
    }

    #[test]
    fn decoded_asset_paths_stay_inside_the_ui_root() {
        assert!(asset_relative("/assets/index-123.js").is_some());
        assert!(asset_relative("/guide/guide-zh.json").is_some());
        assert_eq!(percent_decode("/%2e%2e%2fCargo.toml"), "/../Cargo.toml");
        for bad in ["/../Cargo.toml", "/a/../../secret", "/a\\..\\secret", "/\0hidden", "/"] {
            assert!(asset_relative(bad).is_none(), "accepted unsafe/empty path: {bad:?}");
        }
        let root = std::env::temp_dir().join(format!("bs-dev-asset-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("assets/app.js"), "ok").unwrap();
        assert_eq!(dev_asset(&root, Path::new("assets/app.js")).as_deref(), Some(b"ok".as_slice()));
        assert!(dev_asset(&root, Path::new("../outside.txt")).is_none());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn mime_types() {
        assert_eq!(mime_of("/a/b.wasm"), "application/wasm");
        assert!(mime_of("/index.html").starts_with("text/html"));
    }
}
