// Talks to the native side of the app (Tauri, src-tauri/src/bridge.rs): commands with replies,
// and events from the app (menus, program output, the tutor's reply as it streams).
(function (ACT) {
  const listeners = {};
  const tauri = () => window.__TAURI__;

  function call(cmd, args) {
    const T = tauri();
    if (!T) return Promise.reject(new Error('Not running inside ACT'));
    return T.core.invoke('bridge', { cmd, args: args || {} }).catch((err) => {
      throw err instanceof Error ? err : new Error(String(err));
    });
  }

  function on(kind, fn) {
    (listeners[kind] = listeners[kind] || []).push(fn);
  }

  function receive(ev) {
    (listeners[ev.kind] || []).forEach((fn) => {
      try {
        fn(ev);
      } catch (e) {
        console.error(e);
      }
    });
  }

  const store = {
    read: (path) => call('store.read', { path }),
    write: (path, text) => call('store.write', { path, text }),
    list: (path) => call('store.list', { path }),
    remove: (path) => call('store.remove', { path }),
    // A JSON file, or `fallback` when it doesn't exist. If it can't be read or parsed, ACT says so and
    // starts that part fresh, keeping a copy of the damaged text as <path>.bad-<date> (audit ACT-B06).
    async readJSON(path, fallback) {
      let text = null;
      try {
        text = await call('store.read', { path });
        return text == null ? fallback : JSON.parse(text);
      } catch (e) {
        const kept = text == null ? null : `${path}.bad-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
        if (kept) await call('store.write', { path: kept, text }).catch(() => {});
        ACT.ui.alert(
          `ACT couldn't read ${path} (${e.message}), so it started that part fresh.` +
            (kept ? ` The damaged file was copied to ${kept}.` : ''),
        );
        return fallback;
      }
    },
    writeJSON: (path, obj) => call('store.write', { path, text: JSON.stringify(obj, null, 2) }),
  };

  function uuid() {
    return crypto.randomUUID();
  }

  // The rule for building HTML from strings (innerHTML, insertAdjacentHTML): text from the tutor, from
  // you, from a file or from settings goes in only through escapeHTML (esc), through chat.js's md()
  // (which sanitizes), or as textContent. Only the app's own fixed strings and numbers it computed go in
  // as they are.
  function escapeHTML(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  }

  // Your avatar is stored in settings.json as a picture written into the text ("data:image/png;base64,…").
  // Anything else there (a hand-edited or damaged file) is not used, so it can't put markup or a web
  // address into the page.
  function imageData(s) {
    return typeof s === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(s) ? s : null;
  }

  // Events from the app arrive as one "act" event with a kind.
  if (tauri()) tauri().event.listen('act', (e) => receive(e.payload));

  // The page's title ("main.c — Lesson 1: Hello, World — Ashley's Code Tutor") is the window title.
  document.addEventListener('DOMContentLoaded', () => {
    const t = document.querySelector('title');
    if (!t) return;
    let last = '';
    const sync = () => {
      if (document.title && document.title !== last) {
        last = document.title;
        call('app.setTitle', { title: last }).catch(() => {});
      }
    };
    new MutationObserver(sync).observe(t, { childList: true, characterData: true, subtree: true });
    sync();
  });

  ACT.native = { call, on, receive };
  ACT.store = store;
  ACT.util = { uuid, escapeHTML, imageData };
})((window.ACT = window.ACT || {}));
