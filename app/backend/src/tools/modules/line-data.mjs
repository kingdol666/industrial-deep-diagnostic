// Built-in line-data tools — authorized self-fetch for claude/omp runs.
//
// Handlers are created per attempt with the host-bound run/actor (same
// discipline as idd_memory): the model supplies only a configured source id,
// its declared params and a time window. URLs are never accepted; the source
// must belong to the run's line; fetches are capped per attempt.
//
// A fetched window lands inside the run that asked for it
// (`<runDir>/00_input/data/<tool>-<start>_<end>.csv` + sidecars), so the
// envelope's `data_path` is the CSV the analysis protocol consumes. Without a
// run directory it lands in the per-user cache and `stage_to_run` brings it in.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { defineToolModule } from '../define.mjs';
import { listDataSources, pullDataSource, ingestRoot } from '../../services/data-source.service.mjs';
import { lineApiFail } from '../../services/line-api/errors.mjs';
import { describeParam } from '../../services/line-api/contract.mjs';
import { isInside } from '../../utils/pathGuard.mjs';
import { PROJECT_ROOT } from '../../../../../config/loader.mjs';

const MAX_FETCHES_PER_ATTEMPT = 8;
const WATCH_WINDOW = 'watch_window.csv';

const failUnavailable = () => Object.assign(new Error('执行尝试已结束'), { code: 'LINE_DATA_UNAVAILABLE', status: 404 });

const toPosix = (value) => String(value).replace(/\\/g, '/');

export function createLineDataModule({
  run = null, actor = null, active = () => true, resolveRunDir = null,
  pull = pullDataSource, sources = listDataSources,
}) {
  const lineId = run?.line_id ?? null;
  let fetchCount = 0;

  const lineSources = () => {
    // Without an authorized actor nothing is listed: the agent must not see a
    // source it could not pull.
    if (!lineId || !actor?.id) return [];
    return sources({ user: actor }).filter((source) => source.default_line_id === lineId && source.enabled !== false);
  };

  /**
   * The calling standard of one source. The registry view computes it
   * (`describeTool`); a bare `param_specs` list is classified here with the
   * same rule, so a card never shows a parameter without its origin.
   */
  const standardOf = (source) => {
    if (source.agent_params && source.required_params && source.fixed && source.auto) return source;
    const window = new Set(source.time_range ? [source.time_range.start_param, source.time_range.end_param] : []);
    const cards = (source.param_specs || []).map((param) => (param.origin ? param : describeParam(param, window)));
    const agent = cards.filter((card) => card.origin === 'agent');
    return {
      ...source,
      agent_params: source.agent_params || agent,
      required_params: source.required_params || agent.filter((card) => card.required).map((card) => card.name),
      fixed: source.fixed || { headers: [], params: cards.filter((card) => card.origin === 'fixed') },
      auto: source.auto || cards.filter((card) => card.origin === 'auto'),
    };
  };

  /** The model-facing card of one source: what it returns and what it takes. */
  const sourceCard = (source) => {
    const standard = standardOf(source);
    return {
      source_id: source.source_id,
      name: source.name || source.source_id,
      description: source.description || '',
      profile: source.profile,
      returns: source.returns || null,
      params: source.param_specs
        || (source.params || []).map((name) => ({ name, in: 'query', type: 'string', required: false })),
      time_range: source.time_range ?? null,
      default_intent: source.default_intent ?? null,
      sample_interval_s: source.sample_interval_s ?? null,
      // The calling standard: pass `agent_params` only (names in `required_params`
      // are mandatory); `fixed` / `auto` are already handled by the tool.
      agent_params: standard.agent_params,
      required_params: standard.required_params,
      fixed: standard.fixed,
      auto: standard.auto,
      method: source.method || null,
      body_encoding: source.body_encoding || null,
      call: source.call || null,
    };
  };

  /**
   * One line per source for the system-prompt index (list_sources stays
   * authoritative): only what the Agent has to decide — the agent params,
   * required ones starred, plus the parameter locations so the model knows
   * whether a value ends up in a query, a body, a form, a path or a header.
   */
  const indexLine = (source) => {
    const standard = standardOf(source);
    const bits = [source.profile === 'file' ? 'file' : source.profile];
    if (source.method) bits.push(source.method + (source.body_encoding && source.body_encoding !== 'none' ? `+${source.body_encoding}` : ''));
    if (source.time_range?.default_hours) bits.push(`default ${source.time_range.default_hours}h`);
    const names = (standard.agent_params || []).map((param) => `${param.name}${param.required ? '*' : ''}(${param.in})`);
    if (names.length) bits.push(`agent params: ${names.join(', ')}`);
    const fixed = (standard.fixed?.params || []).map((param) => param.name);
    if (fixed.length) bits.push(`fixed: ${fixed.join(', ')}`);
    const description = String(source.description || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return `- \`${source.source_id}\` — ${source.name || source.source_id}${description ? `: ${description}` : ''} [${bits.join(' · ')}]`;
  };

  return defineToolModule({
    id: 'idd_linedata',
    title: '产线数据接入',
    description: 'Fetch a CONFIGURED production-line API into THIS run\'s 00_input/data/ as a CSV bundle (data + report_context + manifest) and get its path. Named sources only — URLs are never accepted. Pass the returned data_path to the analysis protocol; do not paste the table into the prompt.',
    fallbackError: 'LINE_DATA_UNAVAILABLE',
    // The engine's typed failures are model-safe by contract (no secrets) and
    // carry the hint the agent needs to correct its next call.
    safeErrorCodes: /^(LINEAPI|DATA_SOURCE)_[A-Z0-9_]+$/,
    prompt: () => {
      const lines = [
        'Data discipline: call `list_sources` first. Each source card carries its CALLING STANDARD: `agent_params` = what YOU pass (each with description, unit, options and an example; names in `required_params` are mandatory), `fixed` = already set on the tool (fixed headers like Authorization, defaults — never pass them), `auto` = filled from `range` (never pass them). Copy the card\'s `call` object and replace the sample values. In `fetch_window` pass only the agent params, keyed by name, in `params`; give `range: {start,end}` when the question names a window and the source has `time_range` (omit for table sources). `fetch_window` lands the dataset inside this run (`00_input/data/`) and returns `data_path` + `column_names` + a short `preview` (first rows) — use that path as the analysis input; never invent a URL, a source id or a parameter name (undeclared ones are refused with the allowed list). Time-series source = primary analysis data; catalog/table sources such as node mapping, product schedule or test performance = supplementary context for the requested window. For node mapping tables, join process columns on `virtual_id` and use `physical_meaning` / `unit` / `meaning_confidence` instead of guessing column meaning. Pass at most 8 fetches per attempt.',
      ];
      // The index is a convenience: a registry problem must never block a spawn.
      let list = null;
      try { list = lineSources(); } catch { list = null; }
      if (!lineId || !actor?.id) {
        lines.push('This run has no authorized production line: no line data source is available — work with the files already in 00_input.');
      } else if (list?.length) {
        lines.push('Line data sources of this line — pass only the listed agent params (* = required; fixed/auto params are never passed):', ...list.map(indexLine));
      } else {
        lines.push('No line data source is configured for this line — do not invent one; work with the files already in 00_input.');
      }
      return lines.join('\n');
    },
    tools: [
      {
        name: 'list_sources',
        title: '列出可用数据源',
        description: 'List the configured line data sources for THIS line with their calling standard — agent_params (what you pass, with description/unit/example), required_params, fixed (already set on the tool), auto (filled from range), time_range and return shape — plus a ready-to-copy `call` example per source. Metadata only: no URLs or credentials.',
        input: {},
        inputHint: 'no arguments',
        handler: () => ({
          ok: true,
          line_id: lineId,
          max_fetches: MAX_FETCHES_PER_ATTEMPT,
          sources: lineSources().map(sourceCard),
        }),
      },
      {
        name: 'fetch_window',
        title: '拉取产线数据',
        description: 'Pull one window from a configured source into this run\'s 00_input/data/ and return the CSV path (data_path), rows, time range, sha256 and validation. The source must belong to this run\'s line. On failure the reply is { ok:false, code, message, retryable, hint } naming the parameter to fix.',
        input: {
          source_id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,40}$/).describe('Configured source id (see list_sources)'),
          params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
            .describe('ONLY the agent_params of the source (see list_sources), keyed by parameter name — body / query / form / path / header values as plain strings, numbers or booleans; the tool places each value where its definition says. Names in required_params are mandatory. Never pass fixed params, fixed headers or the window params.'),
          range: z.object({
            hours: z.number().positive().max(720).optional(),
            start: z.string().min(4).optional(),
            end: z.string().min(4).optional(),
          }).optional().describe('Time window for a source with time_range: { hours } back from now, or { start, end }. Fills the auto params. Omit for table sources.'),
        },
        inputHint: 'source_id: string, params?: { <agent_param_name>: value }, range?: { hours | start, end }',
        readOnly: false,
        handler: async ({ source_id, params, range }) => {
          if (!active()) throw failUnavailable();
          if (!actor?.id) {
            throw lineApiFail('LINEAPI_UNAUTHORIZED', '本作业未获得产线数据源授权（需绑定产线的作业）');
          }
          if (!lineSources().some((entry) => entry.source_id === source_id)) {
            throw lineApiFail('LINEAPI_TOOL_UNKNOWN', `数据源不存在、已停用或不属于本产线: ${source_id}`);
          }
          if (fetchCount >= MAX_FETCHES_PER_ATTEMPT) {
            throw lineApiFail('LINEAPI_BUDGET_EXCEEDED', `每次执行最多拉取 ${MAX_FETCHES_PER_ATTEMPT} 次`);
          }
          fetchCount += 1;
          const runDir = typeof resolveRunDir === 'function' ? resolveRunDir() : null;
          const pulled = await pull({
            user: actor, sourceId: source_id, params, range,
            purpose: 'agent', runId: run?.run_id ?? null,
            // Inside the run whenever the run already has its directory.
            ...(runDir ? { target: { kind: 'run', runDir } } : {}),
          });
          return { ...pulled, line_id: lineId, fetch_number: fetchCount, max_fetches: MAX_FETCHES_PER_ATTEMPT };
        },
      },
      {
        name: 'stage_to_run',
        title: '放入运行目录',
        description: 'Make a fetched window the run\'s fixed screening input: copies the CSV (and its report_context) to 00_input/watch_window.csv. Needed only by the watch quick-screen; a deep analysis reads data_path directly.',
        input: {
          data_path: z.string().trim().min(1).max(400).describe('data_path returned by fetch_window'),
        },
        inputHint: 'data_path: string',
        readOnly: false,
        handler: ({ data_path }) => {
          const runDir = typeof resolveRunDir === 'function' ? resolveRunDir() : null;
          if (!runDir) throw lineApiFail('LINEAPI_WRITE_FAILED', '运行目录尚不可用');
          const badPath = () => lineApiFail('LINEAPI_PARAM_INVALID', '文件不存在', { param: 'data_path', expected: 'fetch_window 返回的 data_path' });
          // Only a landed dataset of this deployment: project-relative, and
          // inside the data cache or already inside this run's 00_input.
          const rel = toPosix(data_path);
          if (isAbsolute(data_path) || /^[A-Za-z]:/.test(rel) || rel.split('/').includes('..')) throw badPath();
          const sourceFile = join(PROJECT_ROOT, rel);
          const inputDir = join(runDir, '00_input');
          if (!isInside(ingestRoot(), sourceFile) && !isInside(inputDir, sourceFile)) throw badPath();
          if (!existsSync(sourceFile)) throw badPath();

          mkdirSync(inputDir, { recursive: true });
          const targetCsv = join(inputDir, WATCH_WINDOW);
          if (toPosix(sourceFile) !== toPosix(targetCsv)) copyFileSync(sourceFile, targetCsv);
          const contextFile = `${sourceFile.replace(/\.csv$/i, '')}.report_context.json`;
          const targetContext = join(inputDir, 'report_context.json');
          let stagedContext = existsSync(targetContext) ? targetContext : null;
          if (!stagedContext && existsSync(contextFile)) {
            copyFileSync(contextFile, targetContext);
            stagedContext = targetContext;
          }
          return {
            ok: true,
            staged_csv: `00_input/${WATCH_WINDOW}`,
            staged_context: stagedContext ? '00_input/report_context.json' : null,
            in_run: isInside(inputDir, sourceFile),
          };
        },
      },
    ],
  });
}
