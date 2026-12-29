import { reportImageUrl } from './reportAssets.js';

// The sandbox has an opaque origin. The parent fetches only approved image
// paths under the same authenticated run. No cookie, token, host bridge or
// broader API access is exposed to generated JavaScript.
const ECHARTS = /https:\/\/(?:cdn\.jsdelivr\.net\/npm\/echarts@[\w.-]+\/dist|unpkg\.com\/echarts@[\w.-]+\/dist|cdnjs\.cloudflare\.com\/ajax\/libs\/echarts\/[\w.-]+)\/echarts(?:\.min)?\.js/gi;
const POLICY = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function scriptUrl(module) {
  return dataUrl(new Blob([module.default], { type: 'text/javascript' }));
}

async function useLocalLibraries(doc) {
  // Replace known CDN references, including the dynamic loader in diagnostic
  // reports. Lazy raw imports keep vendor code out of the normal UI route.
  let charts;
  let staticChart = false;
  for (const script of doc.querySelectorAll('script')) {
    const src = script.getAttribute('src');
    if (src) {
      if (staticChart || !src.match(ECHARTS)) {
        script.remove();
        continue;
      }
      staticChart = true;
      charts ??= await scriptUrl(await import('echarts/dist/echarts.min?raw'));
      script.removeAttribute('integrity');
      script.src = charts;
    } else if (script.type === 'importmap' && script.textContent.includes('"three"')) {
      const [three, orbit] = await Promise.all([
        import('three?raw').then(scriptUrl),
        import('three/addons/controls/OrbitControls.js?raw').then(scriptUrl),
      ]);
      script.textContent = JSON.stringify({
        imports: { three, 'three/addons/controls/OrbitControls.js': orbit },
      });
    } else if (script.textContent.match(ECHARTS)) {
      charts ??= await scriptUrl(await import('echarts/dist/echarts.min?raw'));
      script.textContent = script.textContent.replace(ECHARTS, () => charts);
    }
  }
}

// Archived quick screens and case chapters predate mobile layouts. Constrain
// just their wide tables, preserving columns and the report's print styles.
function adaptLegacyLayouts(doc) {
  if (!doc.head.querySelector('meta[name="viewport"]')) {
    const viewport = doc.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width,initial-scale=1';
    doc.head.append(viewport);
  }
  for (const table of doc.querySelectorAll('body > table, .hcase > table, .panel > table, .rpt-panel > table, .panel > div:not([class]) > table')) {
    const wrap = doc.createElement('div');
    wrap.className = 'idd-table-scroll';
    wrap.tabIndex = 0;
    table.replaceWith(wrap);
    wrap.append(table);
  }
  const style = doc.createElement('style');
  style.textContent = `
    @media screen {
      .idd-table-scroll { max-width: 100%; min-width: 0; overflow-x: auto; }
      .idd-table-scroll table { overflow-wrap: normal; }
      #figureViewer[open] { position: fixed; inset: 0; box-sizing: border-box; margin: auto;
        width: min(94vw, 1440px); max-width: 94vw; max-height: 92dvh; overflow: auto; overscroll-behavior: contain; }
      #figureViewer form { position: sticky; top: 0; z-index: 1; margin: 0; display: flex; justify-content: flex-start; background: white; }
      #figureViewer form button { cursor: pointer; min-height: 36px; }
      #figureViewer img { display: block; max-width: 100%; max-height: 68dvh; object-fit: contain; }
      body > .cards { flex-wrap: wrap; }
      .rpt-grid-2 > *, .rpt-section, .rpt-sec { min-width: 0; }
      .hcase .hcase-sub, .hcase .hcase-ev { white-space: normal; overflow-wrap: anywhere; }
      body > .meta, body > footer, .rpt-content, .hcase { overflow-wrap: anywhere; }
    }
    @media screen and (max-width: 760px) {
      body:has(> .cards) { margin-inline: 4vw; overflow-wrap: anywhere; }
      body > .cards { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(min(120px, 100%), 1fr)); }
      body > .cards > .card { min-width: 0; padding: 10px; overflow-wrap: anywhere; }
      body > .idd-table-scroll > table { min-width: 680px; }
      .rpt-content, body > .rpt-sec, .rpt-scope .rpt-sec { max-width: 100%; overflow-x: auto; }
      body > .meta, body > footer { max-width: 100%; overflow-x: auto; }
    }`;
  doc.head.append(style);
}

export async function loadReportDocument(url, run, path, signal) {
  const response = await fetch(url, { cache: 'no-cache', signal, redirect: 'error' });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) throw new Error('HTML unavailable');
  const doc = document.implementation.createHTMLDocument('');
  doc.documentElement.innerHTML = await response.text();
  doc.querySelectorAll('base,meta[http-equiv],link,iframe,object,embed,source').forEach(el => el.remove());
  // Generated galleries use form method="dialog" for Close. In an isolated
  // frame even this local action is treated as a blocked form submission.
  for (const form of doc.querySelectorAll('dialog form[method="dialog"]')) {
    for (const btn of form.querySelectorAll('button')) {
      btn.type = 'button';
      btn.setAttribute('onclick', "this.closest('dialog').close()");
    }
  }
  // Never allow links in a generated document to load the workbench inside
  // the frame. In-page navigation and native details/dialog controls remain.
  for (const a of doc.querySelectorAll('a[href],area[href]')) {
    a.removeAttribute('target');
    if (!a.getAttribute('href').startsWith('#')) a.removeAttribute('href');
  }
  const meta = doc.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = POLICY;
  doc.head.prepend(meta);
  // A srcdoc inherits its embedding document's URL. Following "#section"
  // directly can load the workbench inside the opaque sandbox instead of
  // scrolling the report. Keep fragment navigation local to the document.
  const anchors = doc.createElement('script');
  anchors.textContent = `
    document.addEventListener('click', function(event) {
      const link = event.target.closest('a[href^="#"],area[href^="#"]');
      if (!link || event.defaultPrevented) return;
      event.preventDefault();
      const fragment = link.getAttribute('href').slice(1);
      if (!fragment) return window.scrollTo(0, 0);
      let id = fragment;
      try { id = decodeURIComponent(fragment); } catch {}
      const section = document.getElementById(id);
      if (!section) return;
      for (let el = section; el; el = el.parentElement) {
        if (el.tagName === 'DETAILS') el.open = true;
      }
      section.scrollIntoView({block: 'start'});
    }, true);
  `;
  meta.after(anchors);
  adaptLegacyLayouts(doc);

  const sources = new Map();
  let missing = 0;
  for (const img of doc.querySelectorAll('img')) {
    img.removeAttribute('srcset');
    if (!img.hasAttribute('src')) continue; // Empty zoom-dialog slot.
    const src = reportImageUrl(run, img.getAttribute('src'), path);
    if (src.startsWith('data:')) continue;
    img.removeAttribute('src');
    if (!src) {
      missing++;
      continue;
    }
    if (!sources.has(src)) sources.set(src, []);
    sources.get(src).push(img);
  }
  const jobs = [...sources.entries()];
  async function worker() {
    while (jobs.length) {
      const [src, images] = jobs.pop();
      try {
        const res = await fetch(src, { signal, redirect: 'error', cache: 'no-cache' });
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) throw new Error('Image unavailable');
        const data = await dataUrl(await res.blob());
        for (const img of images) img.setAttribute('src', data);
      } catch (err) {
        if (signal.aborted) throw err;
        missing += images.length;
      }
    }
  }
  await Promise.all([useLocalLibraries(doc), ...Array.from({ length: Math.min(4, jobs.length) }, worker)]);
  return { html: '<!doctype html>\n' + doc.documentElement.outerHTML, missing };
}
