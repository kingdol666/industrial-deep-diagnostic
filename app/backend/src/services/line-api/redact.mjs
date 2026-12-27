// Secret masking shared by the transport, the request builder and the console
// test bench. A response may echo what was sent (an error page repeating the
// URL with `?token=…`, a gateway echoing an Authorization header), so every
// byte that leaves the engine for a person or a model passes through here.
// No imports on purpose: fetch.mjs, request.mjs and console.mjs all use it.

const SECRET_MIN_LENGTH = 6;

/** Non-empty secret values worth masking; trivially short values would mangle ordinary text. */
function maskable(secrets) {
  return [...new Set((Array.isArray(secrets) ? secrets : [])
    .filter((value) => typeof value === 'string' && value.length >= SECRET_MIN_LENGTH))]
    .sort((a, b) => b.length - a.length);
}

/** Replace every occurrence of each secret (and its URL-encoded / base64 forms) with `***`. */
export function maskSecrets(text, secrets) {
  let out = typeof text === 'string' ? text : String(text ?? '');
  for (const secret of maskable(secrets)) {
    const forms = new Set([secret, encodeURIComponent(secret), encodeURI(secret)]);
    try { forms.add(Buffer.from(secret).toString('base64')); } catch { /* not reachable for strings */ }
    try { forms.add(Buffer.from(secret).toString('base64url')); } catch { /* older runtimes */ }
    for (const form of forms) {
      if (form && form.length >= 4) out = out.split(form).join('***');
    }
  }
  return out;
}

/** First `limit` characters of a decoded body, one line per record, secrets masked. */
export function snippetOf(text, secrets, limit = 4000) {
  const masked = maskSecrets(text, secrets);
  const clipped = masked.length > limit ? `${masked.slice(0, limit)}… [+${masked.length - limit} chars]` : masked;
  // Control characters other than tab / newline / carriage return have no place on a screen.
  return clipped.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}
