// Run from the repository root with node --test app/frontend/test/i18n.test.mjs.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { baseCompile } from '@intlify/message-compiler';
import { parse } from 'vue/compiler-sfc';
import { LINE_API_ERROR_CODES } from '../../backend/src/services/line-api/errors.mjs';
import { api, lineApiHint } from '../src/api/index.js';
import en from '../src/i18n/en.js';
import zh from '../src/i18n/zh.js';
import { setLocale, toggleLocale } from '../src/i18n/index.js';
import { getHarnessStatusLabel, getRunStatusLabel, getVerdictLabel, getVerdictTone } from '../src/utils/diagnosisRun.js';
import { formatTime, parseTimestamp } from '../src/utils/time.js';

function flatten(tree, path = '', output = {}) {
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === 'string') output[path + key] = value;
    else flatten(value, path + key + '.', output);
  }
  return output;
}

test('both locale catalogs compile and use the same interpolation arguments', (t) => {
  const chinese = flatten(zh);
  const english = flatten(en);
  const names = (s) => [...new Set(s.match(/\{\w+\}/g))].sort();
  const technical = new Set(['SHA-256', 'JSON', 'UTF-8', 'GBK', 'GB18030', 'API Token', 'HTML', 'English', 'v{version}']);
  assert.deepEqual(Object.keys(chinese).sort(), Object.keys(english).sort());
  for (const [key, message] of Object.entries(chinese)) {
    for (const text of [message, english[key]]) {
      baseCompile(text, { onError: (err) => assert.fail(key + ' ' + err.message) });
    }
    assert.deepEqual(names(message), names(english[key]), key);
    if (/[a-z]{3}/i.test(message) && !/\p{Script=Han}/u.test(message)) {
      assert.ok(technical.has(message), 'Untranslated Chinese label ' + key + ' ' + message);
    }
  }
  t.diagnostic(Object.keys(chinese).length + ' messages per language');
});

test('Vue text, tooltips, placeholders and accessible labels use translations', (t) => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const components = readdirSync(root, { recursive: true }).filter((file) => file.endsWith('.vue'));
  const attributes = new Set(['title', 'alt', 'aria-label', 'aria-description', 'aria-valuetext', 'placeholder']);
  // Transport identifiers, units and syntax examples keep their literal form.
  const technical = new Set([
    'name@example.com', 'DSP ·', 'GET', 'POST', 'env:LINE_API_TOKEN', 'env:LINE_API_USER',
    'env:LINE_API_PASS', 'YYYY-MM-DD HH:mm:ss', '← range.', 'my_scene_key', 'JSON ✗',
    'HTML', 'Authorization: Bearer idd_···', '/api/external/v1', 'https://…',
  ]);
  const violations = [];
  for (const file of components) {
    const { descriptor, errors } = parse(readFileSync(join(root, file), 'utf8'), { filename: file });
    assert.deepEqual(errors, [], file);
    function visit(node) {
      if (node.type === 2 || (node.type === 6 && attributes.has(node.name))) {
        const label = (node.value?.content || node.content || '').trim();
        if (/\p{Script=Han}|[a-z]{3}/iu.test(label) && !technical.has(label)) {
          violations.push(file + ':' + node.loc.start.line + ' ' + label);
        }
      }
      node.children?.forEach(visit);
      node.props?.forEach(visit);
    }
    if (descriptor.template) visit(descriptor.template.ast);
  }
  assert.deepEqual(violations, []);
  t.diagnostic(components.length + ' Vue components');
});

test('runtime locale changes update status, specialist conclusions and relative times', () => {
  const timestamp = Date.now() - 125000;
  setLocale('zh');
  assert.equal(getRunStatusLabel('queued'), '排队中');
  assert.equal(getVerdictLabel('pass'), '通过');
  assert.equal(getVerdictLabel('warn · 3 alerts'), '预警 · 3 条告警');
  assert.equal(getVerdictLabel('exploiting · round 2'), '局部寻优中 · 第 2 轮');
  assert.equal(formatTime(new Date(timestamp).toISOString()), '2 分钟前');
  assert.equal(toggleLocale(), 'en');
  assert.equal(getRunStatusLabel('queued'), 'Queued');
  assert.equal(getHarnessStatusLabel('READY_WITH_WARNINGS'), 'Ready with warnings');
  assert.equal(getVerdictLabel('C · 波动'), 'C · Fluctuating');
  assert.equal(getVerdictLabel('ok · 0 alerts'), 'OK · Alerts: 0');
  assert.equal(getVerdictLabel('A · rsm_ccd'), 'A · rsm_ccd');
  assert.equal(getVerdictLabel('自定义证据 · 批次 3'), '自定义证据 · 批次 3');
  assert.equal(getVerdictTone('pass'), 'green');
  assert.equal(getVerdictTone('NEEDS_REPAIR'), 'yellow');
  assert.equal(getVerdictTone('rejected'), 'red');
  assert.equal(getVerdictTone('exploiting · round 2'), 'neutral');
  assert.equal(formatTime(timestamp), '2m ago');
  assert.equal(formatTime('invalid timestamp'), 'invalid timestamp');
  assert.equal(+parseTimestamp('2026-06-01 01:00:00'), +parseTimestamp('2026-06-01T09:00:00+08:00'));
});

test('all registered line API hints have translations, unknown messages are preserved', () => {
  assert.deepEqual(Object.keys(en.lines.lineapi.hints).map((code) => 'LINEAPI_' + code).sort(), [...LINE_API_ERROR_CODES].sort());
  const failure = { code: 'LINEAPI_PARAM_REQUIRED', details: { param: 'line_id' }, hint: '补充 line_id' };
  setLocale('en');
  assert.equal(lineApiHint(failure), 'Provide line_id or a time range.');
  assert.equal(lineApiHint({ code: 'UNKNOWN', hint: 'raw' }), 'raw');
  setLocale('zh');
  assert.match(lineApiHint(failure), /请补充 line_id/);
});

test('network failures are localized while aborts remain distinguishable', async (t) => {
  setLocale('en');
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(api.authMe(), { code: 'NETWORK_ERROR', message: en.common.networkError });
  setLocale('zh');
  await assert.rejects(api.authMe(), { code: 'NETWORK_ERROR', message: zh.common.networkError });
  fetch.mock.mockImplementation(async () => { throw new DOMException('Aborted', 'AbortError'); });
  await assert.rejects(api.authMe(), { name: 'AbortError' });
});
