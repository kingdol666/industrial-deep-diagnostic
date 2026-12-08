// Built-in line-data tools — authorized self-fetch for claude/omp runs.
//
// Handlers are created per attempt with the host-bound run/actor (same
// discipline as idd_memory): the model supplies only a source id and flat
// params. URLs are never accepted; the source must belong to the run's line;
// fetches are capped per attempt.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { defineToolModule } from '../define.mjs';
import { listDataSources, pullDataSource } from '../../services/data-source.service.mjs';
import { PROJECT_ROOT } from '../../../../../config/loader.mjs';

const MAX_FETCHES_PER_ATTEMPT = 3;

export function createLineDataModule({
  run = null, actor = null, active = () => true, resolveRunDir = null,
  pull = pullDataSource, sources = listDataSources,
}) {
  const lineId = run?.line_id ?? null;
  let fetchCount = 0;

  const lineSources = () => {
    if (!lineId) return [];
    return sources().filter((source) => source.default_line_id === lineId);
  };

  return defineToolModule({
    id: 'idd_linedata',
    title: '产线数据接入',
    description: 'Fetch a CONFIGURED production-line window into a managed CSV bundle (data + report_context + manifest) for THIS line. Named sources only — URLs are never accepted. Pass the returned data_path/context to the analysis protocol; do not paste the table into the prompt.',
    fallbackError: 'LINE_DATA_UNAVAILABLE',
    prompt: () => 'Data discipline: call `list_sources` once, then `fetch_window` with a configured source id (at most 3 fetches). Use `stage_to_run` to place the bundle into this run\'s 00_input before running the screening protocol. Never invent a URL or a source id.',
    tools: [
      {
        name: 'list_sources',
        title: '列出可用数据源',
        description: 'List the configured line data sources for THIS line (metadata only — no URLs or credentials).',
        input: {},
        inputHint: 'no arguments',
        handler: () => ({ sources: lineSources(), line_id: lineId }),
      },
      {
        name: 'fetch_window',
        title: '拉取产线窗口',
        description: 'Pull one window from a configured source into a managed bundle; returns data_path, rows, sha256 and validation. The source must belong to this run\'s line.',
        input: {
          source_id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,40}$/).describe('Configured source id (see list_sources)'),
          params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional()
            .describe('Flat query params, e.g. window / from / to'),
        },
        inputHint: 'source_id: string, params?: object',
        readOnly: false,
        handler: async ({ source_id, params }) => {
          if (!actor?.id) throw Object.assign(new Error('执行尝试已结束'), { code: 'LINE_DATA_UNAVAILABLE', status: 404 });
          if (!active()) throw Object.assign(new Error('执行尝试已结束'), { code: 'LINE_DATA_UNAVAILABLE', status: 404 });
          const source = lineSources().find((entry) => entry.source_id === source_id);
          if (!source) {
            throw Object.assign(new Error('数据源不存在或不属于本产线'), { code: 'DATA_SOURCE_UNKNOWN', status: 404 });
          }
          if (fetchCount >= MAX_FETCHES_PER_ATTEMPT) {
            throw Object.assign(new Error(`每次执行最多拉取 ${MAX_FETCHES_PER_ATTEMPT} 次`), { code: 'LINE_DATA_BUDGET_EXCEEDED', status: 429 });
          }
          fetchCount += 1;
          const pulled = await pull({ user: actor, sourceId: source_id, params });
          return { ...pulled, line_id: lineId, fetch_number: fetchCount, max_fetches: MAX_FETCHES_PER_ATTEMPT };
        },
      },
      {
        name: 'stage_to_run',
        title: '放入运行目录',
        description: 'Copy a fetched bundle (data.csv + report_context.json) into this run\'s 00_input so the screening protocol consumes it. Returns the staged paths.',
        input: {
          data_path: z.string().trim().min(1).max(400).describe('data_path returned by fetch_window'),
        },
        inputHint: 'data_path: string',
        readOnly: false,
        handler: ({ data_path }) => {
          const runDir = typeof resolveRunDir === 'function' ? resolveRunDir() : null;
          if (!runDir) throw Object.assign(new Error('运行目录尚不可用'), { code: 'LINE_DATA_RUN_DIR_UNAVAILABLE', status: 409 });
          const sourceFile = join(PROJECT_ROOT, data_path);
          if (!existsSync(sourceFile)) {
            throw Object.assign(new Error('文件不存在'), { code: 'LINE_DATA_FILE_MISSING', status: 404 });
          }
          const inputDir = join(runDir, '00_input');
          mkdirSync(inputDir, { recursive: true });
          const targetCsv = join(inputDir, 'watch_window.csv');
          copyFileSync(sourceFile, targetCsv);
          const contextSource = String(data_path).replace(/\.csv$/i, '.report_context.json');
          const contextFile = join(PROJECT_ROOT, contextSource);
          let stagedContext = null;
          if (existsSync(contextFile)) {
            stagedContext = join(inputDir, 'report_context.json');
            copyFileSync(contextFile, stagedContext);
          }
          return { staged_csv: '00_input/watch_window.csv', staged_context: stagedContext ? '00_input/report_context.json' : null };
        },
      },
    ],
  });
}
