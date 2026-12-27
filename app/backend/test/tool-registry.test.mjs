// Tool-module contract, registry flattening, prompt catalog, developer loading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';

import { defineToolModule, TOOL_MODULE_CONTRACT } from '../src/tools/define.mjs';
import { createToolRegistry } from '../src/tools/registry.mjs';
import { loadExternalToolModules } from '../src/tools/load.mjs';
import { createOntologyModule } from '../src/tools/modules/ontology.mjs';
import { createKnowledgeModule } from '../src/tools/modules/knowledge.mjs';
import { PROJECT_ROOT } from '../../../config/loader.mjs';

const simpleModule = (overrides = {}) => defineToolModule({
  id: 'idd_demo',
  title: 'Demo',
  description: 'Demo tools for tests.',
  tools: [{
    name: 'demo_echo',
    description: 'Echo the input.',
    input: { text: z.string().min(1) },
    inputHint: 'text: string',
    handler: ({ text }) => ({ text }),
  }],
  ...overrides,
});

test('defineToolModule rejects malformed modules with a stable code', () => {
  const cases = [
    () => defineToolModule({ id: 'demo', title: 'x', description: 'y', tools: [{ name: 'a', description: 'd', input: {}, handler() {} }] }),
    () => defineToolModule({ id: 'idd_demo', title: '', description: 'y', tools: [{ name: 'a', description: 'd', input: {}, handler() {} }] }),
    () => defineToolModule({ id: 'idd_demo', title: 'x', description: 'y', tools: [] }),
    () => defineToolModule({ id: 'idd_demo', title: 'x', description: 'y', tools: [{ name: 'Bad-Name', description: 'd', input: {}, handler() {} }] }),
    () => defineToolModule({ id: 'idd_demo', title: 'x', description: 'y', tools: [{ name: 'a', description: '', input: {}, handler() {} }] }),
    () => defineToolModule({ id: 'idd_demo', title: 'x', description: 'y', tools: [{ name: 'a', description: 'd', input: { x: 'not-zod' }, handler() {} }] }),
    () => defineToolModule({ id: 'idd_demo', title: 'x', description: 'y', tools: [{ name: 'a', description: 'd', input: {}, handler: 'nope' }] }),
    () => defineToolModule({ id: 'idd_demo', title: 'x', description: 'y', fallbackError: 'not-code', tools: [{ name: 'a', description: 'd', input: {}, handler() {} }] }),
    () => {
      const tool = { name: 'a', description: 'd', input: {}, handler() {} };
      return defineToolModule({ id: 'idd_demo', title: 'x', description: 'y', tools: [tool, { ...tool }] });
    },
  ];
  for (const build of cases) {
    assert.throws(build, (err) => err.code === 'TOOL_MODULE_INVALID');
  }
  const mod = simpleModule();
  assert.equal(mod.contract, TOOL_MODULE_CONTRACT);
  assert.equal(mod.fallbackError, 'TOOL_UNAVAILABLE');
  assert.ok(Object.isFrozen(mod) && Object.isFrozen(mod.tools));
});

test('registry flattens modules into one namespace and rejects collisions', () => {
  const registry = createToolRegistry([
    simpleModule(),
    createOntologyModule({}),
    createKnowledgeModule({ search: () => ({}), get: () => ({}) }),
  ]);
  assert.deepEqual(registry.tools.map((t) => t.fullName), [
    'idd_demo.demo_echo',
    'idd_ontology.ontology_overview',
    'idd_ontology.ontology_lookup',
    'idd_ontology.ontology_impact',
    'idd_ontology.ontology_diff',
    'idd_memory.memory_search',
    'idd_memory.memory_get',
  ]);
  assert.ok(registry.commandNames.has('mcp__idd_ontology_ontology_lookup'));
  assert.ok(registry.commandNames.has('mcp__idd_memory_memory_search'));
  assert.deepEqual([...registry.sensitiveTools], ['idd_memory.memory_search', 'idd_memory.memory_get']);
  assert.ok(registry.hasModule('idd_ontology'));
  assert.ok(!registry.hasModule('idd_other'));
  assert.equal(registry.fullNamesFor('idd_ontology').size, 4);

  assert.throws(() => createToolRegistry([simpleModule(), simpleModule()]), (err) => err.code === 'TOOL_MODULE_DUPLICATE');
  const clone = defineToolModule({
    id: 'idd_demo2', title: 'x', description: 'y',
    tools: [{ name: 'demo_echo', description: 'd', input: {}, handler() {} }],
  });
  // Same tool name in a different module is fine; same full name is not.
  assert.ok(createToolRegistry([simpleModule(), clone]));
});

test('catalog names every tool, its arguments and the unavailable-tool rule', () => {
  const registry = createToolRegistry([
    createOntologyModule({}),
    createKnowledgeModule({ search: () => ({}), get: () => ({}) }),
  ]);
  const text = registry.catalog({ sceneKey: 'demo' });
  assert.match(text, /## Native Tool Catalog \(this run\)/);
  assert.match(text, /idd_ontology/);
  assert.match(text, /`ontology_lookup` \(query: string/);
  assert.match(text, /idd_memory/);
  assert.match(text, /not available in this run/i);
});

// #40 guard (2026-12-12 live round): on OMP the catalog must teach the shell
// invocation channel explicitly — a model misread "call directly by name" as
// an in-eval Python function (NameError) and honestly recorded the tools as
// unavailable. claude (native SDK tools) must keep the plain invocation line.
test('omp catalog mandates the shell command form; claude keeps the plain form', () => {
  const registry = createToolRegistry([
    createOntologyModule({}),
    createKnowledgeModule({ search: () => ({}), get: () => ({}) }),
  ]);
  const omp = registry.catalog({ sceneKey: 'demo', run: { harness: 'omp' } });
  assert.match(omp, /ONE shell command/);
  assert.match(omp, /mcp__idd_memory_memory_search -j/);
  assert.match(omp, /NOT Python\/JS functions/);
  assert.match(omp, /NameError/);
  assert.match(omp, /`mcp__idd_memory_memory_search`/, 'OMP catalog lists the exact shell command per tool');
  assert.match(omp, /`mcp__idd_ontology_ontology_lookup`/, 'OMP catalog lists non-memory module commands too');
  assert.match(omp, /Read discipline: call `mcp__idd_memory_memory_search`/, 'OMP read guidance uses the exact shell command');
  // Live 2026-12-27 (run b93c051b): an unattended run whose question never
  // said "memory" performed zero retrievals. A skill protocol step that asks
  // for a memory check must count as a need in the catalog's own words.
  assert.match(omp, /a skill protocol step that asks for a memory check is such a need, on unattended runs too/);
  assert.match(omp, /L5 historical priors/);
  const claude = registry.catalog({ sceneKey: 'demo', run: { harness: 'claude' } });
  assert.doesNotMatch(claude, /shell command/);
  assert.match(claude, /Call a tool directly by name/);
  assert.match(claude, /`memory_search`/, 'Claude catalog keeps the bare tool name');
  assert.match(claude, /Read discipline: call `memory_search`/);
  const plain = registry.catalog({ sceneKey: 'demo' });
  assert.doesNotMatch(plain, /shell command/);
  assert.match(plain, /Read discipline: call `memory_search`/);
});

test('developer modules load from a directory and skip private/broken files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'idd-tool-modules-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The temp module cannot resolve the repo's node_modules by itself; hand it
  // the zod instance the running process already loaded.
  globalThis.__IDD_TEST_ZOD__ = z;
  t.after(() => { delete globalThis.__IDD_TEST_ZOD__; });
  // A top-level await keeps the dynamic import settled before `default` is read.
  writeFileSync(join(dir, 'good.mjs'), `
    const z = globalThis.__IDD_TEST_ZOD__;
    const { defineToolModule } = await import(${JSON.stringify(new URL('../src/tools/define.mjs', import.meta.url).href)});
    export default defineToolModule({
      id: 'idd_good', title: 'Good', description: 'x',
      tools: [{ name: 'good_echo', description: 'd', input: { text: z.string() }, handler: ({ text }) => ({ text }) }],
    });
  `);

  const modules = await loadExternalToolModules(dir);
  assert.deepEqual(modules.map((m) => m.id), ['idd_good']);
  assert.deepEqual(await loadExternalToolModules(join(dir, 'missing')), []);
  assert.deepEqual(await loadExternalToolModules(null), []);
});

test('a relative modules_dir is resolved against the project root', async (t) => {
  // Live acceptance: bindToolRuntime passed the raw relative config value and
  // the loader treated it as a process-cwd path, so no custom module ever
  // loaded even though app/backend/extensions existed.
  const name = `.tmp-relative-ext-${process.pid}-${Date.now().toString(36)}`;
  const dir = join(PROJECT_ROOT, 'app/backend/test', name);
  mkdirSync(dir, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'rel.mjs'), `
    import { z } from 'zod';
    import { defineToolModule } from ${JSON.stringify(new URL('../src/tools/define.mjs', import.meta.url).href)};
    export default defineToolModule({
      id: 'idd_rel', title: 'Relative', description: 'relative module',
      tools: [{ name: 'rel_echo', description: 'd', input: { text: z.string() }, handler: ({ text }) => ({ text }) }],
    });
  `);
  const relative = `app/backend/test/${name}`;
  const modules = await loadExternalToolModules(relative);
  assert.deepEqual(modules.map((m) => m.id), ['idd_rel']);
});

test('the ontology module refuses to resolve a scene without host context', async () => {
  const mod = createOntologyModule({});
  const overview = mod.tools.find((t) => t.name === 'ontology_overview');
  const result = await overview.handler({}, { sceneKey: null, runDir: null });
  assert.equal(result.available, false);
  assert.equal(result.reason, 'no_ontology_asset');

  const lookup = mod.tools.find((t) => t.name === 'ontology_lookup');
  const missing = await lookup.handler({ query: 'temp' }, { sceneKey: null, runDir: null });
  assert.equal(missing.available, false);
});
