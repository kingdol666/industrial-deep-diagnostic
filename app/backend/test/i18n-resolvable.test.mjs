// Static guard: every i18n key the frontend references must resolve in BOTH
// locale files.
//
// The `memoryProposals` block was once mis-nested inside `tabs` while
// HumanReviewPanel.vue addressed it as a top-level namespace — the human
// review panel rendered raw key paths and nothing noticed, because the brace
// and vue-import guards only scan for syntax hazards, not for resolvability.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '..', '..', 'frontend', 'src');

async function loadLocale(name) {
  const mod = await import(pathToFileURL(join(SRC, 'i18n', name)).href);
  return mod.default ?? mod;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== 'i18n') walk(full, out);
    } else if (/\.(vue|js)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

// `$t('a.b')`, `t('a.b')`, or a template literal that interpolates a suffix:
// `$t(`a.kind_${x}`)` — only the part before `${` is static, so the last
// dotted segment is dropped and the owning namespace itself must exist.
const KEY = /\$?\bt\(\s*(['"`])([^'"`]*?)(\$\{|['"`])/g;

function resolve(messages, path) {
  let node = messages;
  for (const segment of path.split('.')) {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, segment)) return undefined;
    node = node[segment];
  }
  return node;
}

test('every i18n key referenced by the frontend resolves in zh and en', async () => {
  const locales = { zh: await loadLocale('zh.js'), en: await loadLocale('en.js') };
  const missing = [];
  for (const file of walk(SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(KEY)) {
      const raw = match[2].trim();
      const interpolated = match[3] === '${';
      if (!/^[A-Za-z_][\w.]*\.?$/.test(raw)) continue;
      const namespaceOnly = interpolated || raw.endsWith('.');
      let path = raw;
      if (interpolated) path = raw.replace(/\.[\w]*$/, '');
      else if (namespaceOnly) path = raw.slice(0, -1);
      if (path === '') continue;
      for (const [name, messages] of Object.entries(locales)) {
        const value = resolve(messages, path);
        const ok = namespaceOnly
          ? value !== undefined && typeof value === 'object'
          : value !== undefined && typeof value !== 'object';
        if (!ok) missing.push(`${name}:${path}  <- ${relative(SRC, file)}`);
      }
    }
  }
  assert.deepEqual([...new Set(missing)].sort(), [], 'unresolvable i18n keys');
});
