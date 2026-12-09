// EditorCanvas: the schematic canvas (renderer + interaction). Mount it anywhere; it fills its parent.
import { useEffect, useRef } from 'preact/hooks';
import { Editor } from './editor';
import { registerEditor, exportSvg, exportPngDataUrl } from './export';
import { setReducedMotion } from './signals';
import * as C from '../state/circuit';
import * as S from '../state/sim';
import { consoleLog, viewMode } from '../state/ui';
import * as U from './userlib';
import { kindDeviceReport } from './bspart';
import { stressDoc } from './stress';

export interface EditorCanvasProps { class?: string; style?: any }

export function EditorCanvas(props: EditorCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ed = new Editor(host.current!);
    const unreg = registerEditor(ed);
    // dev builds, or any build opened with ?e2e=1 (tools/e2e): expose the editor state for tests
    if (import.meta.env.DEV || /[?&]e2e=1/.test(location.search)) {
      (window as any).__bsEditor = ed;
      (window as any).__bsState = { C, S, UI: { viewMode }, setReducedMotion, exportSvg, exportPngDataUrl, consoleLog, U, SE: () => import('../symbol-editor'), kindDeviceReport, stressDoc };
      import('../agent/bridge').then(m => { (window as any).__bsBridge = m; }).catch(e => console.error('e2e: agent bridge not loadable', e));
    }
    return () => { unreg(); ed.destroy(); };
  }, []);
  return <div ref={host} class={'bs-editor ' + (props.class || '')} style={{ position: 'relative', overflow: 'hidden', width: '100%', height: '100%', minWidth: 0, minHeight: 0, ...(props.style || {}) }} />;
}
