/* Exact offline preview: render the same exported PDF Blob, one page at a time. */
(() => {
  'use strict';
  const here = new URL('.', document.currentScript.src);
  const views = new WeakMap();
  let modulePromise;
  function pdfModule() {
    if (!modulePromise) modulePromise = import(new URL('vendor/pdf-preview.min.mjs', here).href)
      .then(module => {
        module.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf-preview.worker.min.mjs', here).href;
        return module;
      }).catch(error => { modulePromise = undefined; throw error; });
    return modulePromise;
  }
  function clear(container) {
    if (!container) return;
    const previous = views.get(container);
    if (previous) {
      views.delete(container);
      previous.render?.cancel();
      // Release the document, worker and any retained page buffers.
      if (previous.loading) void previous.loading.destroy().catch(() => {});
    }
    const canvas = container.querySelector('canvas');
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    container.replaceChildren();
  }
  function el(tag, text, attrs = {}) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  }
  async function mount(blob, container) {
    if (!(blob instanceof Blob) || !container) throw new Error('PDF для предпросмотра недоступен.');
    clear(container);
    const view = { loading: null, render: null, document: null, page: 0, busy: false };
    views.set(container, view);
    const active = () => views.get(container) === view;
    const navigation = el('div', '', { class: 'controls preview-nav', 'aria-label': 'Страницы PDF' });
    const prev = el('button', 'Предыдущая страница', { type: 'button', class: 'secondary' });
    const next = el('button', 'Следующая страница', { type: 'button', class: 'secondary' });
    const count = el('span', 'Загрузка страниц…', { role: 'status', 'aria-live': 'polite' });
    const canvas = el('canvas', '', { 'aria-label': 'Страница PDF', role: 'img' });
    prev.disabled = next.disabled = true;
    canvas.hidden = true;
    navigation.append(prev, count, next);
    container.replaceChildren(navigation, canvas);
    async function page(number) {
      if (!active() || view.busy || number < 1 || number > view.document.numPages) return;
      view.busy = true;
      prev.disabled = next.disabled = true;
      count.textContent = 'Открываем страницу…';
      let pageObject;
      try {
        pageObject = await view.document.getPage(number);
        if (!active()) return;
        const base = pageObject.getViewport({ scale: 1 });
        const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
        const desiredWidth = Math.min(1100, Math.max(320, container.clientWidth || 0));
        const viewport = pageObject.getViewport({ scale: desiredWidth * pixelRatio / base.width });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        view.render = pageObject.render({ canvas, canvasContext: canvas.getContext('2d', { alpha: false }), viewport });
        await view.render.promise;
        if (!active()) return;
        view.page = number;
        canvas.hidden = false;
        count.textContent = `Страница ${number} из ${view.document.numPages}`;
        canvas.setAttribute('aria-label', count.textContent);
      } finally {
        pageObject?.cleanup();
        if (active()) {
          view.busy = false;
          view.render = null;
          prev.disabled = view.page <= 1;
          next.disabled = !view.page || view.page >= view.document.numPages;
        }
      }
    }
    const navigationError = () => {
      if (active()) count.textContent = 'Страница недоступна. Откройте или скачайте PDF.';
    };
    prev.onclick = () => void page(view.page - 1).catch(navigationError);
    next.onclick = () => void page(view.page + 1).catch(navigationError);
    try {
      const [module, bytes] = await Promise.all([pdfModule(), blob.arrayBuffer()]);
      if (!active()) return;
      view.loading = module.getDocument({
        data: new Uint8Array(bytes), useWasm: false, useWorkerFetch: false,
        isEvalSupported: false, useSystemFonts: false, disableAutoFetch: true,
        disableStream: true, disableRange: true, stopAtErrors: true,
        enableXfa: false, disableFontFace: false
      });
      view.document = await view.loading.promise;
      if (!active()) return;
      await page(1);
    } catch (error) {
      if (!active()) return;
      clear(container);
      container.textContent = 'Предпросмотр недоступен. Откройте или скачайте PDF.';
      throw error;
    }
  }
  window.TO1Preview = Object.freeze({ mount, clear });
})();
