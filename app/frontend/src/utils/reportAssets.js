// Resolve only files in this run. Canonicalise each segment before encoding
// the API path so a Windows export, percent-encoded filename and nested report
// all have the same behaviour.
export function runAssetUrl(run, path) {
  if (!run || run === '.' || run === '..' || /[:/\\\0]/.test(run) || !path || /[:\\\0]/.test(path)) return '';
  const segments = path.split('/');
  if (segments.some(p => !p || p === '.' || p === '..')) return '';
  return '/api/files/workspace/asset/' + encodeURIComponent(run) + '/' + segments.map(encodeURIComponent).join('/');
}

export function reportImageUrl(run, source, documentPath = 'report.md') {
  if (/^data:image\/(?:png|gif|jpe?g|webp|avif);base64,/i.test(source)) return source;
  if (!source || typeof source !== 'string') return '';
  const prefix = '/api/files/workspace/asset/' + encodeURIComponent(run) + '/';
  let path = source.trim().split(/[?#]/)[0].replaceAll('\\', '/');
  const parts = documentPath.split('/').slice(0, -1);
  // Review rounds snapshot the document alone. Its 03_figures paths are
  // still run-relative. Other nested reports keep their own directory.
  if (parts[0] === '05_review' && /^(?:\.\/)*03_figures\//.test(path)) parts.length = 0;
  if (path.startsWith(prefix)) {
    path = path.slice(prefix.length);
    parts.length = 0;
  }
  if (path.startsWith('/')) return '';
  for (const raw of path.split('/')) {
    let part;
    try { part = decodeURIComponent(raw); } catch { return ''; }
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return '';
      parts.pop();
    } else {
      if (/[:/\\\0]/.test(part)) return '';
      parts.push(part);
    }
  }
  if (!/\.(?:png|gif|jpe?g|webp|avif|svg)$/i.test(parts.at(-1))) return '';
  return runAssetUrl(run, parts.join('/'));
}

// Keep the published primary document first. Review snapshots and chapter
// fragments remain accessible in the secondary list.
export function reportPriority(path) {
  if (/(?:^|\/)(?:05_review|archive|history|backup|case_recall)(?:\/|$)|_pre_fix/i.test(path)) return 3;
  if (/(?:^|\/)(?:diagnostic-report|line_stability_report|quick_screen_report|enhanced-analysis|report)\.html$/i.test(path)) return 0;
  return path.includes('/') ? 2 : 1;
}

export function heatmapPoints(data, xLabels, yLabels) {
  const index = (labels, value) => Number.isInteger(value) ? value : labels.indexOf(value);
  return data.map(point => [index(xLabels, point.x), index(yLabels, point.y), point.value])
    .filter(([x, y, value]) => x >= 0 && x < xLabels.length && y >= 0 && y < yLabels.length && Number.isFinite(value));
}
