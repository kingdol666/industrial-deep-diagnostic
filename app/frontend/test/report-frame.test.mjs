import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compileScript, parse } from 'vue/compiler-sfc';

// Execute the actual inline script as the opaque iframe would, without
// importing the workbench or granting the frame access to the parent DOM.
const source = readFileSync(new URL('../src/components/reports/ReportFrame.vue', import.meta.url), 'utf8');
const { scriptSetupAst } = compileScript(parse(source).descriptor, { id: 'report-frame' });
const literal = scriptSetupAst.flatMap(node => node.declarations ?? [])
  .find(node => node.id.name === 'previewScript').init;
const script = literal.quasis[0].value.cooked.match(/^<script>([\s\S]+)<\/script>$/)[1];

function preview() {
  let onMessage;
  const style = { textContent: '' };
  const events = [];
  const parent = {};
  runInNewContext(script, {
    innerWidth: 2158, innerHeight: 1323, Event,
    window: {
      parent,
      addEventListener(type, fn) { if (type === 'message') onMessage = fn; },
      dispatchEvent(event) { events.push(event.type); },
    },
    document: { createElement: () => style, head: { append() {} } },
  });
  return {
    style, events,
    send(width, height, source = parent, type = 'idd:report-size') {
      onMessage({ source, data: { type, width, height } });
    },
  };
}

test('report preview follows the CSS viewport on mixed-DPI screens without duplicate redraws', () => {
  const { style, events, send } = preview();
  send(2157, 1322); // Native dimensions, within pixel rounding.
  assert.deepEqual(events, []);
  send(1439, 882);
  assert.match(style.textContent, /@media screen/);
  assert.match(style.textContent, /--idd-w:1439px; --idd-h:882px/);
  assert.match(style.textContent, /max-width:var\(--idd-w\)/);
  assert.match(style.textContent, /#figureViewer\[open\].*100vw - var\(--idd-w\).*100vh - var\(--idd-h\)/);
  send(1439, 882);
  assert.deepEqual(events, ['resize']);
  send(2158, 1323);
  assert.equal(style.textContent, '');
  assert.deepEqual(events, ['resize', 'resize']);
});

test('report preview ignores other frames, unrelated messages and invalid dimensions', () => {
  const { style, events, send } = preview();
  send(1439, 882, {});
  send(1439, 882, undefined, 'other');
  for (const invalid of [0, -1, Infinity, NaN, '1439px', null]) {
    send(invalid, 882);
    send(1439, invalid);
  }
  assert.equal(style.textContent, '');
  assert.deepEqual(events, []);
});
