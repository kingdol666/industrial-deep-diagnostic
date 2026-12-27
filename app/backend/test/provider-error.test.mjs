// Provider error classification (2026-10-22 remediation, Phase B).
//
// The exact OMP failure observed: "Retry budget exhausted after 10 retries:
// 429 Budget has been exceeded! Key=… Current cost: 100.38, Max budget: 100.0"
// It must classify as quota (actionable: top up/switch key), not generic 429.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const {
  classifyProviderError, tagProviderError, withProviderCause, recordProviderError, getProviderError, resetProviderErrors,
} = await import('../src/services/provider-error.service.mjs');

describe('classifyProviderError', () => {
  test('OMP budget-exhausted text → provider_quota (quota wins over 429)', () => {
    const text = 'Retry budget exhausted after 10 retries: 429 Budget has been exceeded! '
      + 'Key=SA25218311 Current cost: 100.3821847999999, Max budget: 100.0';
    const c = classifyProviderError(text);
    assert.equal(c.code, 'provider_quota');
    assert.match(c.label, /预算|配额/);
  });

  test('LiteLLM budget table (HTTP 422, live 2026-12-27) → provider_quota, not unclassified', () => {
    // Wording seen on run cd93cbd5: no 429, no "Max budget" — only
    // "ExceededBudget" + "Key over 3h budget" + "type=budget_exceeded".
    const text = 'OMP assistant turn failed: 422 ExceededBudget: Key over 3h budget. '
      + 'Spend=$30.0366, Limit=$30.00 (type=budget_exceeded param=422)';
    const c = classifyProviderError(text);
    assert.equal(c.code, 'provider_quota');
    assert.match(c.matched, /ExceededBudget/i);
    assert.match(tagProviderError(text).text, /^\[provider_quota\] /);
    // A retry loop's own "budget" is not a quota: stays rate limiting.
    assert.equal(classifyProviderError('Retry budget exhausted after 10 retries: 429 Too Many Requests').code, 'provider_rate_limit');
  });

  test('generic 429 → provider_rate_limit', () => {
    assert.equal(classifyProviderError('HTTP 429 Too Many Requests').code, 'provider_rate_limit');
  });

  test('401/403 → provider_auth', () => {
    assert.equal(classifyProviderError('401 invalid api key').code, 'provider_auth');
    assert.equal(classifyProviderError('403 forbidden').code, 'provider_auth');
  });

  test('5xx / timeout → provider_unavailable', () => {
    assert.equal(classifyProviderError('503 Service Unavailable').code, 'provider_unavailable');
    assert.equal(classifyProviderError('OMP RPC handshake timeout (no ready event)').code, 'provider_unavailable');
  });

  test('non-provider text and empty input → null', () => {
    assert.equal(classifyProviderError('Agent ended without producing report.md'), null);
    assert.equal(classifyProviderError(''), null);
    assert.equal(classifyProviderError(null), null);
  });
});

describe('tagging + per-harness record', () => {
  test('tagProviderError prefixes the category for DB rows', () => {
    const tagged = tagProviderError('Budget has been exceeded');
    assert.equal(tagged.category.code, 'provider_quota');
    assert.match(tagged.text, /^\[provider_quota\] /);
    const plain = tagProviderError('some agent logic error');
    assert.equal(plain.category, null);
    assert.equal(plain.text, 'some agent logic error');
  });

  test('recordProviderError is per harness and returns the latest', () => {
    resetProviderErrors();
    recordProviderError('omp', 'Budget has been exceeded');
    recordProviderError('claude', '429 rate limit');
    assert.equal(getProviderError('omp').code, 'provider_quota');
    assert.equal(getProviderError('claude').code, 'provider_rate_limit');
    assert.equal(getProviderError('mock'), null);
    resetProviderErrors();
    assert.equal(getProviderError('omp'), null);
  });
});

describe('withProviderCause — terminal message of a provider-rejected run', () => {
  const guard = 'Agent ended without producing report.md (pipeline incomplete at end_turn) — marked failed to prevent false success';

  test('keeps the guard text, prefixes the category and names the root cause', () => {
    const text = withProviderCause(
      { code: 'provider_quota', label: 'provider 预算/配额已用尽', message: 'OMP assistant turn failed: 422 ExceededBudget: Key over 3h budget.' },
      guard,
    );
    assert.match(text, /^\[provider_quota\] Agent ended without producing report\.md/);
    assert.match(text, / — root cause: OMP assistant turn failed: 422 ExceededBudget/);
  });

  test('no provider failure (or an unclassified one) leaves the guard text untouched', () => {
    assert.equal(withProviderCause(null, guard), guard);
    assert.equal(withProviderCause({ code: null, message: 'some notice' }, guard), guard);
  });

  test('a long cause is bounded and a missing message falls back to the label', () => {
    const long = withProviderCause({ code: 'provider_unavailable', message: 'x'.repeat(2000) }, guard);
    assert.equal(long.length, `[provider_unavailable] ${guard} — root cause: `.length + 300);
    assert.match(withProviderCause({ code: 'provider_auth', label: 'provider 鉴权失败' }, guard), / — root cause: provider 鉴权失败$/);
  });
});
