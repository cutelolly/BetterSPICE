// 模型助手与真实 .bspart 解析器的集成测试。运行：node --test ui/tests/model-assistant-integration.test.mjs
// 使用仓库现有的 Vite SSR 加载器解析 @ 别名、无扩展名导入和 parts/templates/index.json。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
after(() => vite.close());
const { bspartToDraft } = await vite.ssrLoadModule('/src/editor/bspart.ts');
const { buildDerivedPart, validateParameterChanges } = await vite.ssrLoadModule('/src/panels/model-assistant/derivative.ts');
const { hinted } = await vite.ssrLoadModule('/src/panels/inspector/paramHints.ts');

const opampDefs = [
  { key: 'gbw', unit: 'Hz', min: 1 },
  { key: 'slew', unit: 'V/s', min: 0 },
  { key: 'rail', unit: 'V' },
];

test('派生的 opamp 文档通过真实 bspartToDraft 并保留修改值、剔除厂商引用', () => {
  const doc = buildDerivedPart({
    mpn: 'LM358-LOCAL-TEST', sourceMpn: 'LM358', type: 'opamp', variant: '5pin',
    sourceParams: { gbw: 1e6, slew: 0.5, lib: 'vendor.lib', modelId: 'vendor', pinmap: [0, 1] },
    defs: opampDefs,
    changes: [{ key: 'gbw', value: 2e6, raw: '2MHz' }], existingNames: [],
  });
  const draft = bspartToDraft(doc);
  assert.equal(draft.ref, 'LM358-LOCAL-TEST');
  assert.equal(draft.type, 'opamp');
  assert.equal(draft.variant, '5pin');
  assert.equal(draft.p.gbw, 2e6);
  assert.equal(draft.p.slew, 0.5);
  assert.equal(draft.p.lib, undefined);
  assert.equal(draft.p.modelId, undefined);
  assert.equal(draft.p.pinmap, undefined);
});

test('Inspector 动态 limit 阻止 reg.eff=0 和大于 1，合法比例可通过', () => {
  const raw = { key: 'eff', label: 'Efficiency', unit: '%', def: 0.9, min: 0, max: 100 };
  const effective = hinted('reg', raw);
  assert.deepEqual(effective.limit, { gt: 0, le: 1 });
  assert.match(validateParameterChanges([{ key: 'eff', value: 0, raw: '0' }], [effective])[0], /大于 0/);
  assert.match(validateParameterChanges([{ key: 'eff', value: 1.2, raw: '1.2' }], [effective])[0], /小于等于 1/);
  assert.deepEqual(validateParameterChanges([{ key: 'eff', value: 0.9, raw: '0.9' }], [effective]), []);
});

test('派生的 reg/ldo 文档通过真实 bspartToDraft 并设置 kind', () => {
  const defs = [{ key: 'vset', unit: 'V', min: 0, max: 30 }, { key: 'ilim', unit: 'A', min: 0 }];
  const doc = buildDerivedPart({
    mpn: 'AMS1117-LOCAL-TEST', sourceMpn: 'AMS1117', type: 'reg', variant: 'ldo',
    sourceParams: { vset: 3.3, ilim: 1, lib: 'x' }, defs,
    changes: [{ key: 'vset', value: 5, raw: '5V' }], existingNames: [],
  });
  const draft = bspartToDraft(doc);
  assert.equal(draft.type, 'reg');
  assert.equal(draft.variant, 'ldo');
  assert.equal(draft.p.kind, 'ldo');
  assert.equal(draft.p.vset, 5);
});
