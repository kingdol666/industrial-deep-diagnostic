// Config loader must not expand ${VAR} placeholders inside YAML comments;
// default.yaml documents the syntax in a comment, which used to emit a
// misleading "missing environment variable VAR" warning on every boot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = join(here, '..');
const loaderUrl = pathToFileURL(join(here, '..', '..', '..', 'config', 'loader.mjs')).href;

test('config loader ignores ${VAR} inside YAML comments and starts warning-free', () => {
  const env = { ...process.env, RAG_AUTOSTART: '0' };
  delete env.CONFIG_STRICT;
  const script = `const { config } = await import(${JSON.stringify(loaderUrl)});`
    + 'console.log(JSON.stringify({ port: config.server.port, dataDir: config.data.dir }));';
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: backendDir,
    env,
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.equal(res.status, 0, res.stderr);
  const output = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(typeof output.port, 'number');
  assert.equal(typeof output.dataDir, 'string');
  assert.equal(
    /missing environment variable\(s\)[^\n]*\bVAR\b/.test(res.stderr),
    false,
    `comment placeholder must not be treated as a missing env var: ${res.stderr}`,
  );
});
