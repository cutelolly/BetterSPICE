// Help > Report a problem: the text the user reads, copies, or sends to the issue page. Nothing is collected in the
// background and nothing leaves the PC unless the user clicks a button: this module only builds a string.
// The circuit's content is never in it unless the user ticks the box (then: each part's name, kind and value, no wires).
import { appInfo } from '@/agent/desktop-shell';
import { redactLogSecrets } from '@/agent/mcpLogs';
import { isDesktop, tauriInvoke } from '@/agent/desktop';
import { isBrowserMode } from '@/shell/browserMode';
import { IS_WEB_APP } from '@/web/mode';
import * as C from '@/state/circuit';
import { plotGlStatus, plotMode } from '@/panels/analysis/plotGl';

import { ISSUES_URL, LOG_LINES, type DiagFacts } from './diagnosticsText';
export * from './diagnosticsText';

function memoryText(): string {
  const n = navigator as unknown as { deviceMemory?: number; hardwareConcurrency?: number };
  const pm = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  const bits: string[] = [];
  if (n.deviceMemory) bits.push(`device memory about ${n.deviceMemory} GB`);
  if (pm) bits.push(`page heap ${Math.round(pm.usedJSHeapSize / 1048576)} of ${Math.round(pm.jsHeapSizeLimit / 1048576)} MB`);
  if (n.hardwareConcurrency) bits.push(`${n.hardwareConcurrency} logical processors`);
  return bits.join(', ') || 'not reported by this browser';
}

/** How the plot is drawn (graphics card or CPU) and which card the browser reports, when it says. */
function gpuText(): string {
  let card = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl && ext) card = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
  } catch { /* no WebGL */ }
  const mode = (() => { try { return String(plotMode()); } catch { return ''; } })();
  const st = plotGlStatus.peek();
  return [`plot ${mode || 'unknown'}`, st, card].filter(Boolean).join('; ');
}

export async function logTail(): Promise<string> {
  if (!isDesktop()) return '';
  try { return redactLogSecrets(await tauriInvoke<string>('log_tail', { lines: LOG_LINES })); } catch { return ''; }
}

export async function collectFacts(): Promise<DiagFacts> {
  const v = appInfo.value;
  const doc = C.root.peek();
  const commit = typeof __BS_COMMIT__ === 'string' ? __BS_COMMIT__ : '';
  return {
    version: v.version, commit,
    build: IS_WEB_APP ? 'web app' : isBrowserMode() ? 'desktop app, in a browser tab' : v.mode === 'desktop' ? 'desktop app' : 'browser',
    os: v.os || (typeof navigator !== 'undefined' ? navigator.platform : ''),
    engine: v.engine, ngspice: v.ngspice, webview: v.webview || '', tauri: v.tauri || '',
    desktop: isDesktop(), userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    gpu: gpuText(), memory: memoryText(),
    parts: doc.parts.length, sheets: (doc.sheets ?? []).length,
    log: await logTail(),
  };
}

