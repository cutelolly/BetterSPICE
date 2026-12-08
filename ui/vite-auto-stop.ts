/**
 * Vite 开发/预览服务器的无界面自动停止保护。
 *
 * 背景：此前用于界面验证的 Vite 进程在浏览器关闭后仍常驻，占用端口和内存。
 * 本插件只在 serve 阶段注入轻量心跳脚本，不进入任何生产构建产物。
 * 页面定期续租；最后一个页面正常关闭时立即注销，崩溃或强制结束则由心跳超时兜底。
 * 服务器只关闭当前 Vite 实例，不扫描、不结束其他 Node 进程。
 */
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** 页面心跳间隔，默认 15 秒；测试可通过环境变量缩短。 */
const HEARTBEAT_MS = positiveEnv('BETTERSPICE_VITE_HEARTBEAT_MS', 15_000);
/** 超过该时长没有任何页面心跳即视为全部关闭；默认 90 秒，容忍后台标签页节流。 */
const PAGE_TTL_MS = positiveEnv('BETTERSPICE_VITE_PAGE_TTL_MS', 90_000);
/** 最后一个页面注销后的宽限期，避免刷新或同源新页面加载间隙误停。 */
const CLOSE_GRACE_MS = positiveEnv('BETTERSPICE_VITE_CLOSE_GRACE_MS', 8_000);
/** 服务启动后一直没有页面打开时的退出时间；默认 10 分钟，避免长期无界面空转，同时留出启动浏览器的余量。 */
const EMPTY_STARTUP_MS = positiveEnv('BETTERSPICE_VITE_EMPTY_STARTUP_MS', 10 * 60_000);
/** 心跳与注销接口，使用不易与应用路由冲突的固定路径。 */
const ENDPOINT = '/__betterspice_vite_lifecycle';
/** 浏览器外部心跳脚本路径；dev 与 preview 共用，避免把大段脚本重复内联到每个 HTML。 */
const SCRIPT_PATH = '/__betterspice_vite_lifecycle.js';

/**
 * 读取正数毫秒环境变量。
 *
 * @param name 环境变量名。
 * @param fallback 未设置、非法或非正数时使用的默认毫秒数。
 * @returns 可用于 setTimeout 的正整数毫秒值。
 */
function positiveEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/**
 * 向当前 Vite 中间件链注册生命周期接口。
 *
 * @param server Vite 开发服务器或预览服务器，二者都有 middlewares 和 close。
 * @param isPreview 仅用于日志区分，不影响心跳协议。
 * @returns 供插件关闭时清理的函数；当前没有额外全局句柄，返回空函数保持接口明确。
 */
function attachLifecycle(server: ViteDevServer | PreviewServer, isPreview: boolean): () => void {
  const pages = new Map<string, number>();
  let closing: NodeJS.Timeout | null = null;
  let stopped = false;
  let firstSeenAt = 0;
  let lastHeartbeatAt = 0;
  const startedAt = Date.now();

  /**
   * 执行一次自动退出。
   *
   * @param reason 写入 Vite 日志的退出原因，便于确认不是构建错误。
   * @returns 无返回值；异步关闭失败时记录警告，不抛出到 HTTP 请求链路。
   */
  const shutdown = (reason: string): void => {
    if (stopped) return;
    stopped = true;
    if (closing) clearTimeout(closing);
    server.config.logger.info(`\n[betterspice-auto-stop] ${reason}. Stopping Vite (${isPreview ? 'preview' : 'dev'}).`);
    void server.close().catch(error => {
      server.config.logger.warn(`[betterspice-auto-stop] close failed: ${String(error)}`);
    });
  };

  /** 取消已经安排的“最后页面离开”退出。 */
  const cancelPendingClose = (): void => {
    if (closing) clearTimeout(closing);
    closing = null;
  };

  /**
   * 安排最后页面离开后的宽限退出；若期间有新心跳则会被取消。
   *
   * @returns 无返回值。
   */
  const scheduleClose = (): void => {
    if (closing || stopped) return;
    closing = setTimeout(() => {
      closing = null;
      const now = Date.now();
      for (const [id, seen] of pages) {
        if (now - seen > PAGE_TTL_MS) pages.delete(id);
      }
      if (pages.size === 0) shutdown('last browser page closed');
    }, CLOSE_GRACE_MS);
    closing.unref?.();
  };

  /**
   * 处理页面心跳、离开和状态查询。
   *
   * @param req Node HTTP 请求；只接受 GET/POST。
   * @param res Node HTTP 响应；始终返回简短 JSON，不缓存。
   * @returns 请求已被本接口处理时为 true，交给后续 Vite 中间件时为 false。
   */
  const handle = (req: IncomingMessage, res: ServerResponse): boolean => {
    const url = req.url?.split('?')[0];
    if (url === SCRIPT_PATH && req.method === 'GET') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(browserScript());
      return true;
    }
    if (url !== ENDPOINT) return false;
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.statusCode = 405;
      res.end('Method Not Allowed');
      return true;
    }
    let action = 'heartbeat';
    let id = '';
    try {
      const parsed = new URL(req.url ?? '', 'http://127.0.0.1');
      action = parsed.searchParams.get('action') ?? 'heartbeat';
      id = parsed.searchParams.get('id') ?? '';
    } catch {
      res.statusCode = 400;
      res.end('Bad Request');
      return true;
    }
    if (!id || !/^[A-Za-z0-9_-]{8,80}$/.test(id)) {
      res.statusCode = 400;
      res.end('Invalid page id');
      return true;
    }
    if (action === 'leave') {
      pages.delete(id);
      if (pages.size === 0) scheduleClose();
    } else if (action === 'heartbeat') {
      const now = Date.now();
      pages.set(id, now);
      if (firstSeenAt === 0) firstSeenAt = now;
      lastHeartbeatAt = now;
      cancelPendingClose();
    } else if (action === 'status') {
      // 仅供本地诊断；不暴露路径、源码或其他页面信息。
    } else {
      res.statusCode = 400;
      res.end('Unknown action');
      return true;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ ok: true, pages: pages.size }));
    return true;
  };

  server.middlewares.use((req, res, next) => {
    if (!handle(req, res)) next();
  });

  const sweep = setInterval(() => {
    if (stopped) return;
    const now = Date.now();
    for (const [id, seen] of pages) {
      if (now - seen > PAGE_TTL_MS) pages.delete(id);
    }
    if (pages.size === 0 && closing === null) {
      if (firstSeenAt === 0 && now - startedAt > EMPTY_STARTUP_MS) {
        shutdown('no browser page connected within the startup timeout');
      } else if (firstSeenAt !== 0 && now - lastHeartbeatAt >= PAGE_TTL_MS + CLOSE_GRACE_MS) {
        shutdown('all browser heartbeats expired');
      }
    }
  }, Math.max(1_000, Math.min(HEARTBEAT_MS, 15_000)));
  sweep.unref?.();

  return cancelPendingClose;
}

/**
 * 创建无界面自动停止插件。
 *
 * @returns Vite 插件；dev 与 preview 各自在 configureServer/configurePreviewServer 中挂载。
 */
export function browserLifecycleAutoStop(): Plugin {
  return {
    name: 'betterspice-browser-lifecycle-auto-stop',
    apply: 'serve',
    configureServer(server) {
      attachLifecycle(server, false);
    },
    configurePreviewServer(server) {
      attachLifecycle(server, true);
      return () => {
        // preview 的静态文件中间件先于后置钩子注册，这里把 HTML 注入放到最终阶段。
        // 不依赖客户端 Accept 头（部分客户端只发 */*），而是按实际响应 Content-Type 判断是否为页面。
        server.middlewares.use((req, res, next) => {
          if (req.method !== 'GET') return next();
          const chunks: Buffer[] = [];
          const originalWrite = res.write.bind(res);
          const originalEnd = res.end.bind(res);
          let html = true;

          /** 判断当前响应是否为 HTML 页面；非 HTML（JS、WASM、字体、图片）一律直通，不缓冲。 */
          const isHtmlResponse = (): boolean => String(res.getHeader('content-type') ?? '').toLowerCase().includes('text/html');

          res.write = ((chunk: unknown, ...args: unknown[]) => {
            if (res.statusCode !== 200 || !isHtmlResponse()) {
              html = false;
              if (chunk) return originalWrite(chunk as string | Buffer, ...(args as []));
              return true;
            }
            if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
            return true;
          }) as typeof res.write;

          res.end = ((chunk?: unknown, ...args: unknown[]) => {
            if (!html || res.statusCode !== 200 || !isHtmlResponse()) {
              if (chunk) return originalEnd(chunk as string | Buffer, ...(args as []));
              return originalEnd();
            }
            if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
            const body = Buffer.concat(chunks).toString('utf8')
              .replace(/<head([^>]*)>/i, `<head$1><script src="${SCRIPT_PATH}"></script>`);
            res.removeHeader('Content-Length');
            res.setHeader('Content-Length', Buffer.byteLength(body));
            return originalEnd(body);
          }) as typeof res.end;
          next();
        });
      };
    },
    transformIndexHtml() {
      // dev 使用标准 HTML 转换；apply:'serve' 保证 build 不会包含监控代码。
      return [{ tag: 'script', attrs: { src: SCRIPT_PATH }, injectTo: 'head-prepend' }];
    },
  };
}

/**
 * 生成浏览器端心跳脚本。
 *
 * 说明：使用 sessionStorage 为每个标签页保存独立 id；同一标签页刷新后沿用 id。
 * pagehide 在正常关闭、刷新和往返缓存时触发，因此刷新后的新文档会立即重新 heartbeat，
 * 并取消宽限期内的退出。sendBeacon 用于关闭时的最后一次注销，失败时由服务端 TTL 兜底。
 *
 * @returns 可直接内联到 HTML 的 ES5 兼容脚本字符串。
 */
function browserScript(): string {
  return `(() => {
  try {
    if (window.__bsViteLifecycle) return;
    window.__bsViteLifecycle = true;
    var key = '__bs_vite_page_id';
    var id = '';
    try {
      id = sessionStorage.getItem(key) || '';
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) {
        id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2));
        sessionStorage.setItem(key, id);
      }
    } catch (_) {
      id = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
    }
    var endpoint = ${JSON.stringify(ENDPOINT)};
    var heartbeatMs = ${HEARTBEAT_MS};
    var send = function(action) {
      var url = endpoint + '?action=' + encodeURIComponent(action) + '&id=' + encodeURIComponent(id);
      if (action === 'leave' && navigator.sendBeacon) {
        try { navigator.sendBeacon(url); return; } catch (_) {}
      }
      try {
        if (fetch) fetch(url, { method: action === 'leave' ? 'POST' : 'GET', keepalive: action === 'leave', cache: 'no-store' }).catch(function() {});
      } catch (_) {}
    };
    send('heartbeat');
    var timer = setInterval(function() {
      if (document.visibilityState !== 'hidden') send('heartbeat');
    }, heartbeatMs);
    document.addEventListener('visibilitychange', function() {
      if (document.visibilityState === 'visible') send('heartbeat');
    });
    window.addEventListener('pagehide', function() {
      clearInterval(timer);
      send('leave');
    });
  } catch (_) { /* 生命周期监控失败不能影响应用本身 */ }
})();`;
}
