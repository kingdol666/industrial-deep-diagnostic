// Reading controls stay independent of the optional chart libraries.
(() => {
  const nav = document.querySelector('.rpt-nav');
  const entries = [...nav.querySelectorAll('a')].map(link => [link, document.getElementById(link.hash.slice(1))]).filter(row => row[1]);
  let frame;
  function track() {
    frame = 0;
    const current = entries.filter(([, section]) => section.getBoundingClientRect().top <= 128).pop() || entries[0];
    if (!current || current[0].matches('.is-on')) return;
    for (const [link] of entries) {
      link.classList.toggle('is-on', link === current[0]);
      if (link === current[0]) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    if (nav.scrollWidth > nav.clientWidth) {
      nav.scrollLeft = current[0].offsetLeft - nav.offsetLeft - 18;
    }
  }
  document.addEventListener('scroll', () => { if (!frame) frame = requestAnimationFrame(track); }, {passive: true});
  window.addEventListener('load', track);
  for (const table of document.querySelectorAll('#case-recall table')) {
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
    const rows = [...table.querySelectorAll('tbody tr')];
    if (heads.length && rows.every(row => row.cells.length === heads.length)) {
      table.classList.add('mobile-rows');
      for (const row of rows) [...row.cells].forEach((cell, i) => { cell.dataset.column = heads[i]; });
    }
  }
  const details = [...document.querySelectorAll('main details')];
  const toggle = document.getElementById('toggleDetails');
  function sync() {
    const open = details.every(el => el.open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? '收起全部' : '展开全部';
  }
  for (const d of details) d.addEventListener('toggle', sync);
  toggle.addEventListener('click', () => {
    const expand = !details.every(el => el.open);
    details.forEach(el => { el.open = expand; });
    sync();
  });
  const dialog = document.getElementById('figureViewer');
  document.querySelectorAll('.zoom-figure').forEach(button => {
    button.addEventListener('click', () => {
      const original = button.querySelector('img');
      const img = dialog.querySelector('img');
      img.src = original.currentSrc || original.src;
      img.alt = dialog.querySelector('p').textContent = original.alt;
      dialog.showModal();
    });
  });
  let closed = null;
  function preparePrint() {
    if (!closed) closed = details.filter(el => !el.open);
    closed.forEach(el => { el.open = true; });
    document.querySelectorAll('main img').forEach(img => { img.loading = 'eager'; });
  }
  window.addEventListener('beforeprint', preparePrint);
  window.addEventListener('afterprint', () => {
    (closed || []).forEach(el => { el.open = false; });
    closed = null;
  });
  document.getElementById('print').addEventListener('click', async () => {
    preparePrint();
    await Promise.allSettled([...document.querySelectorAll('main img')].map(img => img.decode()));
    window.print();
  });
})();
