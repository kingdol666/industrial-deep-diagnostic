// Template for a developer-authored tool module.
//
// Copy this file to `app/backend/src/tools/modules/<name>.mjs` (built-in) or to
// the directory named by `config.tools.modules_dir`, then restart the backend.
// Files whose name starts with `_` are never auto-loaded.
//
// Rules:
//   - `id` must be `idd_<token>` — it becomes the MCP server name. Claude sees
//     `mcp__<id>__<tool>`, OMP sees `mcp__<id>_<tool>`.
//   - `input` is a zod raw shape; the runner parses and strips unknown keys.
//   - `handler(input, ctx)` may use ctx.run/ctx.sceneKey (host-bound) but must
//     never trust a model-supplied run/line/user id.
//   - Return JSON-serializable data. Throw an Error with a stable `code` for
//     expected failures; unexpected messages never reach the model.
//   - Mark `sensitive: true` when results contain private run/memory bodies;
//     the event stream then redacts input and result for the UI.
import { z } from 'zod';
import { defineToolModule } from '../define.mjs';

export default defineToolModule({
  id: 'idd_example',
  title: 'Example tools',
  description: 'Demonstration module — delete or rename before enabling in production.',
  tools: [
    {
      name: 'echo_context',
      title: 'Echo run context',
      description: 'Return the host-bound run id and scene key. Useful to verify the tool transport without leaking data.',
      input: {
        note: z.string().trim().max(120).optional().describe('Optional note echoed back'),
      },
      inputHint: 'note?: string',
      handler: ({ note }, ctx) => ({
        run_id: ctx?.run?.run_id ?? null,
        scene_key: ctx?.sceneKey ?? null,
        note: note ?? null,
      }),
    },
  ],
});
