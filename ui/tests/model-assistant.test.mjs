// 模型助手纯函数回归测试。运行：node --test ui/tests/model-assistant.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchAssistantModels, understandQuery, squashAssistantMpn } from '../src/panels/model-assistant/search.ts';
import { parseChangeRequest, validateParameterChanges, validateNewMpn, suggestedMpn, buildDerivedPart, diffParams, canonicalParams } from '../src/panels/model-assistant/derivative.ts';

const lm358 = { mpn: 'LM358', desc: 'Dual low-power operational amplifier', mfr: 'TI', kind: 'opamp', type: 'opamp', status: 'ok', pins: [1, 2, 3, 4, 8] };
const tl072 = { mpn: 'TL072', desc: 'Low noise JFET-input operational amplifier', mfr: 'TI', kind: 'opamp', type: 'opamp', status: 'ok', pins: [1, 2, 3, 4, 8] };
const irf540 = { mpn: 'IRF540N', desc: 'N-channel power MOSFET 100V 33A', kind: 'nmos', type: 'nmos', status: 'ok', pins: [1, 2, 3] };
const tip41 = { mpn: 'TIP41C', desc: 'NPN power transistor', kind: 'npn', type: 'npn', status: 'ok' };
const zener = { mpn: 'BZX55C5V1', desc: '5.1 V Zener diode', kind: 'zener', type: 'diode', variant: 'zener', status: 'ok' };
const schottky = { mpn: '1N5819', desc: '40 V Schottky rectifier', kind: 'schottky', type: 'diode', variant: 'schottky', status: 'ok' };
const all = [lm358, tl072, irf540, tip41, zener, schottky];

test('中文类别、修饰词、引脚和规格被解析，且具体器件优先于泛化词', () => {
  const q = understandQuery('低功耗 8脚 运算放大器 10MHz');
  assert.deepEqual(q.kinds, ['opamp']);
  assert.equal(q.pinCount, 8);
  assert.ok(q.specs.includes('10mhz'));
  assert.ok(q.phrases.includes('low power'));
  assert.equal(q.remaining.includes('power'), false);
  assert.deepEqual(understandQuery('稳压二极管 5.1V').kinds, ['zener']);
  assert.deepEqual(understandQuery('NPN 三极管').kinds, ['npn']);
  assert.deepEqual(understandQuery('N沟道 MOS管').kinds, ['nmos']);
  assert.deepEqual(understandQuery('MOSFET').kinds.sort(), ['nmos', 'pmos']);
});

test('中文自然语言返回同类候选，验证状态和匹配理由可见', () => {
  const r = searchAssistantModels('低功耗运放', all);
  assert.equal(r.results[0].model.mpn, 'LM358');
  assert.ok(r.results[0].score > 0);
  assert.ok(r.results[0].reasons.some(x => x.code === 'category'));
  assert.ok(r.results[0].reasons.some(x => x.code === 'verified'));
  assert.equal(r.scanned, all.length);
  assert.ok(r.results.every(x => x.model.kind === 'opamp'));
});

test('功能修饰词按完整短语匹配，power supply 噪声不能冒充 low power', () => {
  const noisy = { mpn: 'NOISY', desc: 'CONNECTIONS FOLLOW 3-2-7-4-6 power supply convention', kind: 'opamp', type: 'opamp', status: 'ok' };
  const lowPower = { mpn: 'LOWPOWER', desc: 'Dual low power operational amplifier', kind: 'opamp', type: 'opamp', status: 'ok' };
  const r = searchAssistantModels('低功耗运放', [noisy, lowPower]);
  assert.equal(r.results[0].model.mpn, 'LOWPOWER');
  assert.ok(r.results[0].reasons.some(x => x.params?.term === 'low power'));
});

test('中文类别句中的 NMOS 缩写不会被当成型号前缀加分', () => {
  const generic = { mpn: '2N7002', desc: 'N-channel MOSFET', kind: 'nmos', type: 'nmos', status: 'ok' };
  const fake = { mpn: 'NMOS01_PARTS', desc: 'load switch', kind: 'nmos', type: 'nmos', status: 'ok' };
  const r = searchAssistantModels('N沟道 MOS管', [generic, fake]);
  assert.equal(r.query.mpnQuery, undefined);
  assert.ok(r.results.every(x => !x.reasons.some(y => y.code === 'mpn')));
});

test('精确型号优先，即使查询没有器件类别词；分隔符不影响匹配', () => {
  assert.equal(squashAssistantMpn('LM-358/A'), 'lm358a');
  const r = searchAssistantModels('lm 358', all);
  assert.equal(r.results[0].model.mpn, 'LM358');
  assert.equal(r.results[0].score >= 1000, true);
  assert.ok(r.results[0].reasons.some(x => x.code === 'mpn'));
});

test('MOS、三极管和二极管查询不会跨类别返回', () => {
  assert.deepEqual(searchAssistantModels('N沟道 MOS管', all).results.map(x => x.model.mpn), ['IRF540N']);
  assert.deepEqual(searchAssistantModels('NPN三极管', all).results.map(x => x.model.mpn), ['TIP41C']);
  const z = searchAssistantModels('稳压二极管', all);
  assert.deepEqual(z.results.map(x => x.model.mpn), ['BZX55C5V1']);
});

test('引脚数不同只产生警告，不把未知引脚误判为兼容', () => {
  const unknown = { ...lm358, mpn: 'OTHER', pins: undefined };
  const r = searchAssistantModels('8脚运放', [lm358, unknown]);
  const known = r.results.find(x => x.model.mpn === 'LM358');
  const missing = r.results.find(x => x.model.mpn === 'OTHER');
  assert.equal(known.warnings.includes('pin-count-differs'), true);
  assert.ok(missing.warnings.includes('pins-unknown'));
  assert.ok(r.results.every(x => !x.reasons.some(y => y.code === 'pins')));
  const eight = searchAssistantModels('8脚运放', [{ ...lm358, mpn: 'EIGHT', pins: [1, 2, 3, 4, 5, 6, 7, 8] }, lm358]);
  assert.ok(eight.results[0].reasons.some(y => y.code === 'pins'));
});

test('空查询和非法模型安全降级，limit 被限制在 1–50', () => {
  assert.deepEqual(searchAssistantModels('   ', all).results, []);
  const bad = [null, {}, { mpn: 'OK', kind: 'opamp' }];
  const r = searchAssistantModels('opamp', bad, 100);
  assert.equal(r.results.length, 1);
  assert.equal(r.scanned, 3);
  assert.equal(searchAssistantModels('opamp', [{ mpn: 'OK', kind: 'opamp' }], 0).results.length, 1);
});

const defs = [
  { key: 'vset', unit: 'V', min: 0, max: 30 },
  { key: 'ilim', unit: 'A', min: 0, max: 5 },
  { key: 'eff', unit: '%', min: 0, max: 100 },
  { key: 'freq', unit: 'Hz', min: 1 },
  { key: 'mode', options: ['pwm', 'pfm'] },
];

test('中文改模语句和单位换算生成受控变更', () => {
  const r = parseChangeRequest('把输出电压改为 5V，开关频率设为 100kHz', [{ key: 'vset', unit: 'V' }, { key: 'freq', unit: 'Hz' }]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.changes.length, 2);
  assert.equal(r.changes[0].key, 'vset');
  assert.equal(r.changes[0].value, 5);
  assert.equal(r.changes[1].value, 100000);
  assert.equal(parseChangeRequest('eff=85%', defs).changes[0].value, 85);
});

test('歧义、未知参数和未知单位被拒绝，不执行表达式', () => {
  const ambiguous = parseChangeRequest('把电压改为 5V', [{ key: 'v' }, { key: 'vset' }]);
  assert.ok(ambiguous.errors.length > 0);
  assert.equal(ambiguous.changes.length, 0);
  assert.ok(parseChangeRequest('lib=C:/evil.lib', defs).errors.length > 0);
  assert.ok(parseChangeRequest('vset=process.exit()', defs).errors.length > 0);
  assert.ok(parseChangeRequest('vset=5 furlong', defs).errors.length > 0);
});

test('显式单位必须匹配参数量纲，中文单位正确换算且不再静默丢弃', () => {
  const units = [
    { key: 'vset', unit: 'V' }, { key: 'r', unit: 'Ω' }, { key: 'ilim', unit: 'A' },
  ];
  assert.deepEqual(parseChangeRequest('r=5V', units).changes, []);
  assert.match(parseChangeRequest('r=5V', units).errors[0], /无法安全换算/);
  assert.deepEqual(parseChangeRequest('vset=500mA', units).changes, []);
  assert.equal(parseChangeRequest('vset=500mV', units).changes[0].value, 0.5);
  assert.equal(parseChangeRequest('vset=5毫伏', units).changes[0].value, 0.005);
  assert.equal(parseChangeRequest('ilim=500毫安', units).changes[0].value, 0.5);
  assert.equal(parseChangeRequest('r=1千欧', units).changes[0].value, 1000);
  assert.equal(parseChangeRequest('r=1MΩ', units).changes[0].value, 1e6);
  assert.equal(parseChangeRequest('r=1mΩ', units).changes[0].value, 1e-3);
  assert.equal(parseChangeRequest('vset=5', units).changes[0].value, 5);
  assert.deepEqual(parseChangeRequest('vset=5V', [{ key: 'vset' }]).changes, []);
  const slew = parseChangeRequest('slew=5V/s', [{ key: 'slew', unit: 'V/s' }]);
  assert.deepEqual(slew.changes, []);
  assert.match(slew.errors[0], /无法安全换算/);
});

test('前缀参数键按最长完整标识符匹配，大写兆单位不再被当成毫', () => {
  const prefixDefs = [{ key: 'r' }, { key: 'r_end' }];
  const longest = parseChangeRequest('r_end=50', prefixDefs);
  assert.deepEqual(longest.errors, []);
  assert.equal(longest.changes[0].key, 'r_end');
  assert.equal(longest.changes[0].value, 50);
  const short = parseChangeRequest('r=50', prefixDefs);
  assert.equal(short.changes[0].key, 'r');
  const mega = [{ key: 'vset', unit: 'V' }, { key: 'ilim', unit: 'A' }];
  assert.equal(parseChangeRequest('vset=5MV', mega).changes[0].value, 5e6);
  assert.equal(parseChangeRequest('ilim=2MA', mega).changes[0].value, 2e6);
  assert.equal(parseChangeRequest('vset=5mV', mega).changes[0].value, 5e-3);
});

test('范围、有限数值、整数和枚举校验阻止危险或无效保存', () => {
  assert.deepEqual(validateParameterChanges([{ key: 'vset', value: 5, raw: '5V' }], defs), []);
  assert.match(validateParameterChanges([{ key: 'vset', value: 31, raw: '31V' }], defs)[0], /最大值/);
  assert.match(validateParameterChanges([{ key: 'vset', value: NaN, raw: 'NaN' }], defs)[0], /有限数值/);
  assert.match(validateParameterChanges([{ key: 'mode', value: 'shell', raw: 'shell' }], defs)[0], /只允许/);
  assert.match(validateParameterChanges([{ key: 'lib', value: 'x', raw: 'x' }], defs)[0], /不在/);
});

test('新型号拒绝路径、重名和空值，默认名称避开已有型号', () => {
  assert.equal(validateNewMpn(' LM358-CUSTOM ', ['LM358']), 'LM358-CUSTOM');
  assert.throws(() => validateNewMpn('../evil', []), /只能/);
  assert.throws(() => validateNewMpn('LM358', ['lm358']), /已存在/);
  assert.throws(() => validateNewMpn('', []), /不能为空/);
  assert.equal(suggestedMpn('LM358', ['LM358-CUSTOM']), 'LM358-CUSTOM-2');
});

test('派生文档只含 allowlist 参数，不复制厂商文件、模型 ID、引脚映射或等效电路', () => {
  const sourceParams = { vset: 3.3, ilim: 1, lib: 'vendor.lib', modelId: 'abc', modelText: '.SUBCKT EVIL', pinmap: [1, 2], unknown: 9, model: 'SOURCE' };
  const doc = buildDerivedPart({
    mpn: 'MY-LDO', sourceMpn: 'SOURCE', type: 'reg', variant: 'ldo', sourceParams, defs,
    changes: [{ key: 'vset', value: 5, raw: '5V' }], existingNames: [],
  });
  assert.equal(doc.bspart, '1.0');
  assert.equal(doc.kind, 'generic.device');
  const live = doc.model.live;
  assert.equal(live.device, 'reg');
  assert.equal(live.variant, 'ldo');
  assert.deepEqual(live.p, { vset: 5, ilim: 1 });
  assert.equal('lib' in live.p, false);
  assert.equal('modelId' in live.p, false);
  assert.equal('modelText' in live.p, false);
  assert.equal('pinmap' in live.p, false);
  assert.equal('unknown' in live.p, false);
  assert.match(doc.identity.description, /not a manufacturer-certified model/);
});

test('没有实际修改、非法 MPN 或 subckt 派生均被阻止', () => {
  const base = { mpn: 'MY-LDO', sourceMpn: 'SOURCE', type: 'reg', sourceParams: {}, defs, existingNames: [] };
  assert.throws(() => buildDerivedPart({ ...base, changes: [] }), /至少修改/);
  assert.throws(() => buildDerivedPart({ ...base, type: 'subckt', changes: [{ key: 'vset', value: 5, raw: '' }] }), /引脚/);
  assert.throws(() => buildDerivedPart({ ...base, changes: [{ key: 'vset', value: 99, raw: '' }] }), /最大值/);
});

test('厂商参数别名规范化且正式值优先', () => {
  const defsWithAlias = [{ key: 'cj0', aliases: ['cjo'] }, { key: 'vset' }];
  assert.deepEqual(canonicalParams({ cjo: 2e-12, vset: 3.3, lib: 'x' }, defsWithAlias), { cj0: 2e-12, vset: 3.3 });
  assert.deepEqual(canonicalParams({ cj0: 1e-12, cjo: 2e-12 }, defsWithAlias), { cj0: 1e-12 });
});

test('差异表只显示参数定义内实际变化的值', () => {
  const rows = diffParams({ vset: 3.3, lib: 'x' }, { vset: 5, ilim: 1, lib: 'y' }, defs);
  assert.deepEqual(rows, [{ key: 'ilim', before: undefined, after: 1 }, { key: 'vset', before: 3.3, after: 5 }]);
});
