// Connects the screen to the app running on the phone. It takes the place of the small server that the computer has.
(() => {
  const worker = new Worker('worker.js'), waiting = new Map();
  let last = 0, install = null;
  worker.onmessage = ({ data: r }) => { waiting.get(r.id)?.({ ok: r.status === 200, answer: r.result }); waiting.delete(r.id); };
  worker.onerror = () => { for (const done of waiting.values()) done({ ok: false, answer: { problem: 'The app stopped. Close it and open it again.' } }); waiting.clear(); };
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); install = e; dispatchEvent(new Event('can-install')); });
  addEventListener('appinstalled', () => { install = null; });

  window.phone = {
    installed, apple,
    get canInstall() { return !!install; },
    async install() { await install?.prompt(); },
    async ask(path, data, headers = {}) {
      const bytes = data instanceof Blob ? await data.arrayBuffer() : new TextEncoder().encode(JSON.stringify(data ?? null)).buffer;
      // Asks the browser not to clear what is saved when the phone runs low on space.
      if (path === 'upload' || path === 'create' || path === 'restore') navigator.storage?.persist?.().catch(() => {});
      return new Promise((done) => { const id = ++last; waiting.set(id, done); worker.postMessage({ id, path, data: bytes, file: headers['x-file'] ?? '' }, [bytes]); });
    },
    /** Hands a file to the person: the share sheet on a phone (Files, Drive, AirDrop), a download elsewhere. True when it was handed over. */
    async give(name, type, bytes) {
      const file = new File([bytes], name, { type });
      if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      return true;
    },
  };

  if ('serviceWorker' in navigator && location.protocol === 'https:' || location.hostname === 'localhost') {
    let swapped = false;
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !swapped) { swapped = true; location.reload(); } });
    // A new version that arrived last time starts now, before the person begins to type.
    navigator.serviceWorker.register('offline.js').then((r) => { r.waiting?.postMessage('start'); }).catch(() => {});
  }
})();
