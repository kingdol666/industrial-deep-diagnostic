// CORS policy — explicit allowlist instead of the reflect-everything default.
//
// Before: app.use(cors())  → Access-Control-Allow-Origin: * for every caller.
// After:  only configured origins receive CORS headers. A non-listed browser
//         origin still reaches the API (CORS is a browser-side gate, the
//         middleware never blocks), but the response is unreadable to it.
//         Requests without an Origin header (curl, probes, server-to-server,
//         same-origin navigations) always pass untouched.
//
// Allowlist resolution: CORS_ORIGINS env (comma-separated) wins over
// config.server.cors_origins so production operators can pin origins without
// editing YAML.

/** Resolve the effective allowlist → string[] of origins. */
export function resolveAllowedOrigins({ env = process.env, config } = {}) {
  const raw = typeof env?.CORS_ORIGINS === 'string' ? env.CORS_ORIGINS.trim() : '';
  if (raw) {
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
  }
  const configured = config?.server?.cors_origins;
  const origins = Array.isArray(configured)
    ? configured
      .filter((origin) => typeof origin === 'string' && origin.trim())
      .map((origin) => origin.trim())
    : [];
  // The configured frontend port is this application's own origin. Include its
  // loopback forms automatically so running the UI on a non-default port does
  // not require a hand-maintained CORS_ORIGINS env (CSRF trusted-origin check
  // shares this list).
  const port = Number(config?.frontend?.port);
  if (Number.isInteger(port) && port > 0 && port <= 65535) {
    for (const host of ['localhost', '127.0.0.1']) {
      const origin = `http://${host}:${port}`;
      if (!origins.includes(origin)) origins.push(origin);
    }
  }
  return origins;
}

/** Options object for the `cors` package. */
export function buildCorsOptions({ env = process.env, config } = {}) {
  const allowed = new Set(resolveAllowedOrigins({ env, config }));
  return {
    origin(origin, callback) {
      // No Origin header → not a cross-origin browser request.
      if (!origin) return callback(null, true);
      return callback(null, allowed.has(origin));
    },
  };
}
