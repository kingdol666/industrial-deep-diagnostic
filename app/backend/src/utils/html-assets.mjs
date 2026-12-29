import { posix } from 'node:path';

// The parent viewer fetches the original document and figures with its own
// session. A report is authored content: never interpolate a bearer/session
// token into HTML, links, chart scripts, or image URLs.
export function protectReport(res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', [
    'sandbox allow-scripts allow-modals',
    "default-src 'none'", "base-uri 'none'", "object-src 'none'",
    "frame-ancestors 'self'", "form-action 'none'",
    "img-src 'self' data: blob:", "style-src 'unsafe-inline' 'self'",
    "font-src 'self' data:", "script-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com",
  ].join('; '));
}

// Harness HTML is served away from its asset directory. Resolve relative
// attributes against the actual document (including nested reports) without
// modifying JavaScript strings or moving fragment-only links.
export function rewriteHtmlAssetUrls(html, runName, file = '') {
  if (!html || !runName) return html;
  const base = '/api/files/workspace/asset/' + encodeURIComponent(runName) + '/';
  const directory = posix.dirname(file.replaceAll('\\', '/'));
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<[a-z][^>]*>/gi, tag => {
    if (/^<(script|style)\b/i.test(tag)) return tag;
    return tag.replace(/(\s(?:src|href)\s*=\s*)(["'])([^"']+)\2/gi, (match, attr, quote, raw) => {
      const url = raw.trim();
      if (!url || /^(?:[a-z][a-z0-9+.-]*:|[\\/#?])/i.test(url)) return match;
      const path = url.split(/[?#]/, 1)[0].replaceAll('\\', '/');
      const target = posix.normalize(posix.join(directory, path));
      if (target === '..' || target.startsWith('../')) return match;
      return attr + quote + base + target + url.slice(path.length) + quote;
    });
  });
}

export function isHtmlContentType(contentType) {
  return typeof contentType === 'string' && contentType.includes('text/html');
}
