// Human-in-the-loop (HIL) protocol helpers — pure normalization + response
// builders shared by engine clients (OMP RPC, Claude SDK callbacks, ACP/Codex/
// OpenCode permission hooks) and the diagnosis/chat services.
//
// Canonical shapes:
//   request  { harness, nativeMethod, nativeId?, toolUseId?, kind, payload }
//   kinds    question | form | confirm | select | input | editor | approval
//   response { status: 'answered'|'cancelled'|'timeout', response: object }
//   question answers: { answers: { [questionId]: { selectedOptions, customInput } } }
//   form answers:     { data: { [fieldName]: string|number|boolean|string[] } }
//   confirm:          { confirmed: boolean }
//   select/input/editor: { value: string }
//   approval:         { approved: boolean, optionId?: string, message?: string }
//   cancel:           { cancelled: true }

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);
const RAW_TEXT_TAGS = new Set(['script', 'style']);
const CONTROL_TAGS = new Set(['input', 'select', 'textarea', 'button', 'booldeck']);

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'",
  mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
};

export function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, body) => {
    const lower = body.toLowerCase();
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower];
    if (lower.startsWith('#x')) {
      const n = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    if (lower.startsWith('#')) {
      const n = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return match;
  });
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(String(raw || '')))) {
    const name = m[1].toLowerCase();
    if (!name) continue;
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decodeEntities(value);
  }
  return attrs;
}

/** Minimal HTML parser sufficient for OMP ask-tool forms (no scripts/DOM). */
export function parseHtmlLite(html) {
  const source = String(html || '');
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  let i = 0;
  const appendText = (text) => {
    if (!text) return;
    const parent = stack[stack.length - 1];
    parent.children.push({ tag: '#text', text: decodeEntities(text) });
  };
  while (i < source.length) {
    const lt = source.indexOf('<', i);
    if (lt < 0) { appendText(source.slice(i)); break; }
    if (lt > i) appendText(source.slice(i, lt));
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<!', lt) || source.startsWith('<?', lt)) {
      const end = source.indexOf('>', lt + 2);
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < source.length) {
      const ch = source[j];
      if (quote) { if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j += 1;
    }
    if (j >= source.length) { appendText(source.slice(lt)); break; }
    const inside = source.slice(lt + 1, j).trim();
    i = j + 1;
    if (!inside) continue;
    if (inside.startsWith('/')) {
      const name = inside.slice(1).trim().toLowerCase().split(/\s+/)[0];
      for (let k = stack.length - 1; k >= 1; k -= 1) {
        if (stack[k].tag === name) { stack.length = k; break; }
      }
      continue;
    }
    const m = /^([a-zA-Z][\w:-]*)([\s\S]*)$/.exec(inside);
    if (!m) { appendText(`<${inside}>`); continue; }
    const tag = m[1].toLowerCase();
    const attrRaw = m[2] || '';
    const selfClosing = /\/\s*$/.test(attrRaw);
    const node = { tag, attrs: parseAttrs(attrRaw.replace(/\/\s*$/, '')), children: [] };
    stack[stack.length - 1].children.push(node);
    if (RAW_TEXT_TAGS.has(tag)) {
      const re = new RegExp(`</${tag}\\s*>`, 'ig');
      re.lastIndex = i;
      const cm = re.exec(source);
      const endIdx = cm ? cm.index : source.length;
      node.children.push({ tag: '#text', text: source.slice(i, endIdx) });
      i = cm ? cm.index + cm[0].length : source.length;
      continue;
    }
    if (!VOID_TAGS.has(tag) && !selfClosing) stack.push(node);
  }
  return root;
}

function collapse(text) {
  return String(text || '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
}

/** Text of a node, optionally skipping control descendants (for <label>). */
function textOf(node, { skipControls = false } = {}) {
  if (!node) return '';
  if (node.tag === '#text') return node.text || '';
  if (skipControls && CONTROL_TAGS.has(node.tag)) return '';
  if (node.tag === 'script' || node.tag === 'style') return '';
  return (node.children || []).map((child) => textOf(child, { skipControls })).join('');
}

function hasAttr(node, name) {
  return Object.prototype.hasOwnProperty.call(node.attrs || {}, name);
}

function numberAttr(node, name) {
  const raw = node.attrs?.[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function findChildren(node, tag, out = []) {
  for (const child of node.children || []) {
    if (child.tag === tag) out.push(child);
    if (child.children) findChildren(child, tag, out);
  }
  return out;
}

function findFirst(node, tag) {
  return findChildren(node, tag)[0] || null;
}

const TYPED_TEXT_INPUTS = new Set([
  'text', 'number', 'range', 'date', 'datetime-local', 'time', 'month', 'week',
  'email', 'url', 'password', 'search', 'tel', 'color',
]);

/**
 * Parse an OMP ask-tool `<form>` HTML string into structured fields/cards.
 * Handles fieldset/legend, label-wrapped controls, radio/checkbox groups,
 * select/option, textarea, typed inputs, hidden inputs and <booldeck> cards.
 */
export function parseOmpFormHtml(html) {
  const root = parseHtmlLite(html);
  const form = findFirst(root, 'form') || root;
  const fields = [];
  const cards = [];
  const hidden = {};
  const byName = new Map();

  const addField = (field) => {
    if (field.name && byName.has(field.name) && (field.type === 'radio' || field.type === 'checkbox')) {
      return byName.get(field.name);
    }
    fields.push(field);
    if (field.name) byName.set(field.name, field);
    return field;
  };

  const optionLabelFromNode = (node, fallback) => {
    const aria = node.attrs?.['aria-label'];
    const title = node.attrs?.title;
    return collapse(aria || title || fallback || '');
  };

  const handleControl = (node, ctx) => {
    const tag = node.tag;
    if (tag === 'fieldset' || tag === 'legend' || tag === 'label') {
      walk({ children: [node] }, ctx);
      return true;
    }
    if (tag === 'input') {
      const type = String(node.attrs?.type || 'text').toLowerCase();
      const name = node.attrs?.name || '';
      if (type === 'hidden') {
        if (name) hidden[name] = node.attrs?.value ?? '';
        return true;
      }
      if (type === 'radio' || type === 'checkbox') {
        if (!name) return true;
        const optionLabelRaw = ctx.labelText || optionLabelFromNode(node, node.attrs?.value || name);
        const optionValue = node.attrs?.value !== undefined ? node.attrs.value : optionLabelRaw;
        let field = byName.get(name);
        if (field && field.type !== type) field = null;
        if (!field) {
          field = addField({
            name,
            type,
            label: ctx.legend || optionLabelFromNode(node, name),
            section: ctx.legend || '',
            multiSelect: type === 'checkbox',
            required: false,
            options: [],
          });
        }
        if (!ctx.labelText && !field.label) field.label = ctx.legend || name;
        const existing = field.options.find((o) => o.label === optionLabelRaw && o.value === optionValue);
        const option = existing || {
          label: optionLabelRaw || optionValue || name,
          value: optionValue,
          checked: hasAttr(node, 'checked'),
        };
        if (hasAttr(node, 'checked')) option.checked = true;
        if (!existing) field.options.push(option);
        if (hasAttr(node, 'required')) field.required = true;
        if (type === 'checkbox' && field.options.length > 1) field.multiSelect = true;
        return true;
      }
      if (type === 'file' || type === 'image' || type === 'submit' || type === 'reset' || type === 'button') {
        return true;
      }
      if (!name) return true;
      const effectiveType = TYPED_TEXT_INPUTS.has(type) ? type : 'text';
      const label = ctx.labelText || optionLabelFromNode(node, node.attrs?.placeholder || name);
      addField({
        name,
        type: effectiveType,
        label,
        section: ctx.legend || '',
        placeholder: node.attrs?.placeholder || '',
        required: hasAttr(node, 'required') || node.attrs?.['aria-required'] === 'true',
        value: node.attrs?.value ?? '',
        min: numberAttr(node, 'min'),
        max: numberAttr(node, 'max'),
        step: numberAttr(node, 'step'),
        minLength: numberAttr(node, 'minlength'),
        maxLength: numberAttr(node, 'maxlength'),
        pattern: node.attrs?.pattern || undefined,
        disabled: hasAttr(node, 'disabled'),
      });
      return true;
    }
    if (tag === 'textarea') {
      const name = node.attrs?.name || '';
      if (!name) return true;
      const label = ctx.labelText || node.attrs?.['aria-label'] || ctx.legend || node.attrs?.placeholder || name;
      addField({
        name,
        type: 'textarea',
        label,
        section: ctx.legend || '',
        placeholder: node.attrs?.placeholder || '',
        required: hasAttr(node, 'required') || node.attrs?.['aria-required'] === 'true',
        rows: numberAttr(node, 'rows') || 3,
        value: textOf(node).replace(/^\n/, '').replace(/\s+$/, ''),
        minLength: numberAttr(node, 'minlength'),
        maxLength: numberAttr(node, 'maxlength'),
        disabled: hasAttr(node, 'disabled'),
      });
      return true;
    }
    if (tag === 'select') {
      const name = node.attrs?.name || '';
      if (!name) return true;
      const options = findChildren(node, 'option').map((opt) => {
        const label = collapse(textOf(opt));
        const value = opt.attrs?.value !== undefined ? opt.attrs.value : label;
        return { label, value, checked: hasAttr(opt, 'selected') };
      });
      if (options.length && !options.some((o) => o.checked)) options[0].checked = true;
      const multiple = hasAttr(node, 'multiple');
      addField({
        name,
        type: 'select',
        label: ctx.labelText || node.attrs?.['aria-label'] || ctx.legend || name,
        section: ctx.legend || '',
        placeholder: node.attrs?.['aria-label'] || '',
        required: hasAttr(node, 'required') || node.attrs?.['aria-required'] === 'true',
        multiple,
        multiSelect: multiple,
        options,
        value: multiple ? options.filter((o) => o.checked).map((o) => o.value) : (options.find((o) => o.checked)?.value ?? ''),
        disabled: hasAttr(node, 'disabled'),
      });
      return true;
    }
    if (tag === 'booldeck') {
      const deckYes = node.attrs?.yes || 'Yes';
      const deckNo = node.attrs?.no || 'No';
      for (const card of findChildren(node, 'card')) {
        const name = card.attrs?.name || '';
        const label = collapse(textOf(card));
        if (!name && !label) continue;
        cards.push({
          name,
          label: label || name,
          yes: card.attrs?.yes || deckYes,
          no: card.attrs?.no || deckNo,
        });
      }
      return true;
    }
    // Unknown containers (div/section/article/p/ul/…) are walked for controls.
    if (!VOID_TAGS.has(tag)) walk(node, ctx);
    return true;
  };

  const walk = (node, ctx) => {
    for (const child of node.children || []) {
      if (child.tag === '#text') continue;
      const tag = child.tag;
      if (tag === 'fieldset') {
        const legend = findFirst(child, 'legend');
        const legendText = legend ? collapse(textOf(legend)) : ctx.legend;
        walk(child, { ...ctx, legend: legendText || ctx.legend });
        continue;
      }
      if (tag === 'legend') continue;
      if (tag === 'label') {
        const labelText = collapse(textOf(child, { skipControls: true }));
        const walkLabelChildren = (parent) => {
          for (const c of parent.children || []) {
            if (c.tag === '#text') continue;
            const handled = handleControl(c, { ...ctx, labelText: labelText || ctx.labelText });
            if (!handled) walkLabelChildren(c);
          }
        };
        walkLabelChildren(child);
        continue;
      }
      handleControl(child, ctx);
    }
  };

  walk(form, { legend: '', labelText: '' });
  const rawText = collapse(textOf(form, { skipControls: true })).slice(0, 2000);
  return {
    fields,
    cards,
    hidden,
    valid: fields.some((f) => f.name) || cards.some((c) => c.name),
    rawText,
  };
}

export function normalizeOmpQuestions(questions) {
  return (Array.isArray(questions) ? questions : []).map((q, i) => ({
    id: String(q?.id ?? q?.name ?? `q${i + 1}`),
    question: String(q?.question ?? q?.prompt ?? ''),
    header: String(q?.header ?? ''),
    options: (Array.isArray(q?.options) ? q.options : []).map((opt) => (
      typeof opt === 'string'
        ? { label: opt, description: '', preview: '' }
        : {
            label: String(opt?.label ?? ''),
            description: String(opt?.description ?? ''),
            preview: String(opt?.preview ?? ''),
          }
    )),
    multiSelect: q?.multi === true || q?.multiSelect === true,
    recommended: Number.isInteger(q?.recommended) ? q.recommended : null,
  }));
}

export function normalizeClaudeQuestions(questions) {
  return (Array.isArray(questions) ? questions : []).map((q, i) => ({
    id: `q${i + 1}`,
    question: String(q?.question ?? ''),
    header: String(q?.header ?? ''),
    options: (Array.isArray(q?.options) ? q.options : []).map((opt) => ({
      label: String(opt?.label ?? ''),
      description: String(opt?.description ?? ''),
      preview: String(opt?.preview ?? ''),
    })),
    multiSelect: q?.multiSelect === true || q?.multi === true,
    recommended: null,
  }));
}

/**
 * Normalize an OMP `extension_ui_request` frame. Returns null for one-way /
 * non-interactive methods (notify/setStatus/setWidget/setTitle/...).
 */
export function normalizeOmpUiRequest(evt) {
  if (!evt || evt.type !== 'extension_ui_request' || !evt.method) return null;
  switch (evt.method) {
    case 'ask':
      return {
        kind: 'question',
        payload: {
          title: '',
          questions: normalizeOmpQuestions(evt.questions),
          nativeMethod: 'ask',
        },
      };
    case 'form': {
      const model = parseOmpFormHtml(evt.html || '');
      return {
        kind: 'form',
        payload: {
          title: '',
          fields: model.fields,
          cards: model.cards,
          hidden: model.hidden,
          rawText: model.rawText,
          nativeMethod: 'form',
        },
      };
    }
    case 'confirm':
      return {
        kind: 'confirm',
        payload: {
          title: String(evt.title || ''),
          message: String(evt.message || ''),
          nativeMethod: 'confirm',
        },
      };
    case 'select': {
      const options = Array.isArray(evt.options) ? evt.options : [];
      const details = Array.isArray(evt.optionDetails) ? evt.optionDetails : [];
      const checked = new Set(Array.isArray(evt.checkedIndices) ? evt.checkedIndices : []);
      return {
        kind: 'select',
        payload: {
          title: String(evt.title || ''),
          options: options.map((opt, i) => ({
            label: String(opt),
            value: String(opt),
            description: String(details[i]?.description || ''),
            checked: checked.has(i),
          })),
          selectionMarker: evt.selectionMarker === 'checkbox' ? 'checkbox' : 'radio',
          initialIndex: Number.isInteger(evt.initialIndex) ? evt.initialIndex : null,
          markableCount: Number.isInteger(evt.markableCount) ? evt.markableCount : null,
          approval: evt.approval === true,
          toolCallId: evt.toolCallId || null,
          timeout: Number.isFinite(evt.timeout) ? evt.timeout : null,
          nativeMethod: 'select',
        },
      };
    }
    case 'input':
      return {
        kind: 'input',
        payload: {
          title: String(evt.title || ''),
          placeholder: String(evt.placeholder || ''),
          secret: evt.secret === true,
          timeout: Number.isFinite(evt.timeout) ? evt.timeout : null,
          nativeMethod: 'input',
        },
      };
    case 'editor':
      return {
        kind: 'editor',
        payload: {
          title: String(evt.title || ''),
          prefill: String(evt.prefill || ''),
          nativeMethod: 'editor',
        },
      };
    case 'cancel':
      return { kind: 'cancel', payload: { targetId: String(evt.targetId || '') } };
    default:
      return null;
  }
}

function valueFromFlatAnswers(q, a) {
  if (a === undefined || a === null) return { selectedOptions: [], customInput: '' };
  if (typeof a === 'string') {
    const match = q.options.find((o) => o.label === a || o.value === a);
    return match
      ? { selectedOptions: [match.label], customInput: '' }
      : { selectedOptions: [], customInput: a };
  }
  if (Array.isArray(a)) {
    const selectedOptions = [];
    let customInput = '';
    for (const item of a) {
      const label = typeof item === 'string' ? item : (item?.label ?? item?.value ?? '');
      if (typeof label !== 'string' || !label) continue;
      const opt = q.options.find((o) => o.label === label || o.value === label);
      if (opt) {
        if (!selectedOptions.includes(opt.label)) selectedOptions.push(opt.label);
      } else {
        customInput = customInput ? `${customInput}, ${label}` : label;
      }
    }
    return { selectedOptions, customInput };
  }
  if (typeof a === 'object') {
    if (Array.isArray(a.selectedOptions) || typeof a.customInput === 'string') {
      const selectedOptions = [];
      let customInput = typeof a.customInput === 'string' ? a.customInput : '';
      for (const item of Array.isArray(a.selectedOptions) ? a.selectedOptions : []) {
        const label = typeof item === 'string' ? item : (item?.label ?? item?.value ?? '');
        if (typeof label !== 'string' || !label) continue;
        const opt = q.options.find((o) => o.label === label || o.value === label);
        if (opt) {
          if (!selectedOptions.includes(opt.label)) selectedOptions.push(opt.label);
        } else {
          customInput = customInput ? `${customInput}, ${label}` : label;
        }
      }
      return { selectedOptions, customInput };
    }
    if ('value' in a) return valueFromFlatAnswers(q, a.value);
  }
  return { selectedOptions: [], customInput: '' };
}

/** Canonicalize question answers (supports canonical id-keyed and legacy text-keyed maps). */
export function normalizeQuestionResponse(questions, rawResponse) {
  const answersSource = rawResponse?.answers && typeof rawResponse.answers === 'object'
    ? rawResponse.answers
    : rawResponse;
  const map = {};
  const list = [];
  for (const q of questions) {
    let a = answersSource?.[q.id];
    if (a === undefined) a = answersSource?.[q.question];
    if (a === undefined && rawResponse && typeof rawResponse === 'object' && !('answers' in rawResponse)) {
      a = rawResponse[q.id] ?? rawResponse[q.question];
    }
    let { selectedOptions, customInput } = valueFromFlatAnswers(q, a);
    if (selectedOptions.length && q.options.length) {
      selectedOptions = selectedOptions.filter((label) => q.options.some((o) => o.label === label));
    }
    if (!q.multiSelect) {
      if (customInput && selectedOptions.length) selectedOptions = [];
      if (selectedOptions.length > 1) selectedOptions = [selectedOptions[0]];
    }
    customInput = String(customInput || '').trim();
    const entry = { id: q.id, question: q.question, selectedOptions, customInput };
    map[q.id] = { selectedOptions, customInput };
    list.push(entry);
  }
  return { answers: map, list };
}

/** OMP `ask` method AnswersUiResponse. */
export function buildOmpAskAnswers(questions, response) {
  const { list } = normalizeQuestionResponse(questions, response);
  return list.map((a) => ({
    id: a.id,
    selectedOptions: a.selectedOptions,
    ...(a.customInput ? { customInput: a.customInput } : {}),
  }));
}

/** Claude AskUserQuestion `updatedInput.answers` (keyed by full question text). */
export function buildClaudeAskAnswers(questions, response) {
  const { list } = normalizeQuestionResponse(questions, response);
  const answers = {};
  list.forEach((a, i) => {
    const q = questions[i];
    if (q.multiSelect) {
      const values = [...a.selectedOptions, ...(a.customInput ? [a.customInput] : [])];
      answers[q.question] = values.join(', ');
    } else {
      answers[q.question] = a.selectedOptions[0] || a.customInput || '';
    }
  });
  return answers;
}

/** Normalize form data for an OMP `form` response. */
export function buildOmpFormData(fields, cards, rawResponse, hidden = {}) {
  const raw = rawResponse?.data && typeof rawResponse.data === 'object'
    ? rawResponse.data
    : (rawResponse?.values && typeof rawResponse.values === 'object' ? rawResponse.values : rawResponse || {});
  const data = {};
  for (const [k, v] of Object.entries(hidden || {})) {
    if (v !== undefined && v !== null) data[k] = String(v);
  }
  for (const f of Array.isArray(fields) ? fields : []) {
    if (!f?.name) continue;
    if (!Object.prototype.hasOwnProperty.call(raw, f.name)) continue;
    const v = raw[f.name];
    if (f.type === 'radio') {
      const picked = Array.isArray(v) ? v[0] : v;
      if (picked === undefined || picked === null || picked === '') continue;
      const opt = (f.options || []).find((o) => o.value === picked || o.label === picked);
      data[f.name] = opt ? opt.value : picked;
    } else if (f.type === 'checkbox') {
      // OMP's choice rule: multi only applies when there is more than one option;
      // a lone checkbox submits its option value (not an array).
      const multiple = f.multiSelect === true && (f.options || []).length > 1;
      if (multiple) {
        const list = Array.isArray(v) ? v : (v ? [v] : []);
        const mapped = list
          .map((x) => {
            const opt = (f.options || []).find((o) => o.value === x || o.label === x);
            return opt ? opt.value : x;
          })
          .filter((x) => x !== undefined && x !== null && x !== '');
        if (mapped.length) data[f.name] = mapped;
      } else {
        const checked = v === true || (Array.isArray(v) && v.length > 0)
          || (typeof v === 'string' && v !== '' && v !== 'false' && v !== '0');
        if (!checked) continue;
        const opt = (f.options || [])[0];
        const rawVal = Array.isArray(v) ? v[0] : (typeof v === 'boolean' ? opt?.value : v);
        const pickedOpt = (f.options || []).find((o) => o.value === rawVal || o.label === rawVal) || opt;
        if (pickedOpt) data[f.name] = pickedOpt.value;
      }
    } else if (f.type === 'select' && (f.multiple || f.multiSelect)) {
      const list = Array.isArray(v) ? v : (v === undefined || v === null || v === '' ? [] : [v]);
      const mapped = list
        .map((x) => {
          const opt = (f.options || []).find((o) => o.value === x || o.label === x);
          return opt ? opt.value : x;
        })
        .filter((x) => x !== undefined && x !== null && x !== '');
      if (mapped.length) data[f.name] = mapped;
    } else if (f.type === 'number' || f.type === 'range') {
      if (v === '' || v === undefined || v === null) continue;
      const n = Number(v);
      data[f.name] = Number.isFinite(n) ? n : String(v);
    } else {
      if (v === '' || v === undefined || v === null) continue;
      if (Array.isArray(v)) data[f.name] = v.map((x) => String(x));
      else if (typeof v === 'boolean' || typeof v === 'number') data[f.name] = v;
      else data[f.name] = String(v);
    }
  }
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c?.name) continue;
    if (!Object.prototype.hasOwnProperty.call(raw, c.name)) continue;
    const v = raw[c.name];
    if (typeof v === 'boolean') data[c.name] = v;
    else if (v === 'yes' || v === 'true' || v === '1') data[c.name] = true;
    else if (v === 'no' || v === 'false' || v === '0') data[c.name] = false;
  }
  return data;
}

function isCancelledResponse(response) {
  return response?.cancelled === true
    || response?.status === 'cancelled'
    || response?.status === 'timeout';
}

/** Build the OMP `extension_ui_response` frame for one canonical HIL request. */
export function buildOmpUiResponse({ kind, payload = {}, nativeId }, response) {
  const id = nativeId;
  if (isCancelledResponse(response)) {
    return {
      type: 'extension_ui_response',
      id,
      cancelled: true,
      ...(response?.status === 'timeout' ? { timedOut: true } : {}),
    };
  }
  if (kind === 'question') {
    return { type: 'extension_ui_response', id, answers: buildOmpAskAnswers(payload.questions || [], response) };
  }
  if (kind === 'form') {
    return {
      type: 'extension_ui_response',
      id,
      data: buildOmpFormData(payload.fields || [], payload.cards || [], response, payload.hidden || {}),
    };
  }
  if (kind === 'confirm') {
    return { type: 'extension_ui_response', id, confirmed: response?.confirmed === true };
  }
  if (kind === 'select') {
    const value = response?.value ?? response?.selected ?? '';
    if (value === undefined || value === null || value === '') {
      return { type: 'extension_ui_response', id, cancelled: true };
    }
    return { type: 'extension_ui_response', id, value: String(value) };
  }
  if (kind === 'input' || kind === 'editor') {
    return { type: 'extension_ui_response', id, value: String(response?.value ?? '') };
  }
  return { type: 'extension_ui_response', id, cancelled: true };
}

/** Claude SDK `canUseTool` callback: AskUserQuestion + permission approvals. */
export function buildClaudeCanUseTool(hil, { onWaitStart, onWaitEnd } = {}) {
  if (!hil || typeof hil.request !== 'function') return undefined;
  return async (toolName, input, options = {}) => {
    if (toolName === 'AskUserQuestion') {
      const questions = normalizeClaudeQuestions(input?.questions);
      let result;
      try {
        onWaitStart?.();
        result = await hil.request({
          harness: 'claude',
          nativeMethod: 'AskUserQuestion',
          nativeId: options?.requestId || options?.toolUseID || null,
          toolUseId: options?.toolUseID || null,
          kind: 'question',
          payload: { title: '', questions, nativeMethod: 'AskUserQuestion' },
        });
      } finally {
        onWaitEnd?.();
      }
      if (!result || result.status !== 'answered') {
        return { behavior: 'deny', message: result?.response?.message || 'User cancelled the question' };
      }
      const answers = buildClaudeAskAnswers(questions, result.response);
      return { behavior: 'allow', updatedInput: { questions: input.questions, answers } };
    }
    let result;
    try {
      onWaitStart?.();
      result = await hil.request({
        harness: 'claude',
        nativeMethod: 'permission',
        nativeId: options?.requestId || options?.toolUseID || null,
        toolUseId: options?.toolUseID || null,
        kind: 'approval',
        payload: {
          title: options?.title || String(toolName || 'Tool approval'),
          message: options?.description || options?.decisionReason || '',
          toolName: String(toolName || 'tool'),
          displayName: options?.displayName || String(toolName || 'tool'),
          input: input ?? {},
          approval: true,
          nativeMethod: 'canUseTool',
        },
      });
    } finally {
      onWaitEnd?.();
    }
    if (!result || result.status !== 'answered' || result.response?.approved === false) {
      return { behavior: 'deny', message: result?.response?.message || 'User denied the tool call' };
    }
    return { behavior: 'allow', updatedInput: input };
  };
}

/** Human-readable answer summary for transcript / audit events. */
export function formatHilAnswerText(kind, payload = {}, response = {}) {
  if (isCancelledResponse(response)) return '（已取消 / cancelled）';
  const val = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? ''));
  if (kind === 'question') {
    const { list } = normalizeQuestionResponse(payload.questions || [], response);
    return list.map((a) => {
      const text = a.selectedOptions.length ? a.selectedOptions.join(', ') : a.customInput;
      return `- ${a.question}: ${text || ''}`;
    }).join('\n');
  }
  if (kind === 'form') {
    const data = buildOmpFormData(payload.fields || [], payload.cards || [], response, payload.hidden || {});
    return Object.entries(data).map(([k, v]) => `- ${k}: ${val(v)}`).join('\n');
  }
  if (kind === 'confirm') return response?.confirmed ? '已确认 / confirmed' : '已拒绝 / declined';
  if (kind === 'select' || kind === 'input' || kind === 'editor') return val(response?.value);
  if (kind === 'approval') {
    if (response?.optionId) return `option: ${response.optionId}`;
    return response?.approved ? '已允许 / approved' : '已拒绝 / denied';
  }
  return '';
}

export { collapse as collapseText };
