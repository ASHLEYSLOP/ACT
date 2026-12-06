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

  const damaged = new Map(); // path → the damaged text already reported this session (null: unreadable)
  // Damaged files ACT couldn't keep a copy of: not saved over until ACT is opened again (review LB10).
  const uncopied = new Set();
  // 2026-12-05-19-51-15, in local time.
  const stamp = (d) =>
    [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0'))
      .join('-');
  // The store goes through ACT.native.call as it is when used, so a self-test can stand in for the app.
  const app = (cmd, args) => ACT.native.call(cmd, args);
  const store = {
    read: (path) => app('store.read', { path }),
    write: (path, text) => app('store.write', { path, text }),
    list: (path) => app('store.list', { path }),
    remove: (path) => app('store.remove', { path }),
    // A JSON file, or `fallback` when it doesn't exist. If it can't be read or parsed, ACT says so and
    // starts that part fresh, keeping a byte-for-byte copy as <path>.bad-<local date and time> (audit
    // ACT-B06, review R4). Each damaged file is reported and copied once a session, however often it's
    // read (review R9). If no copy could be made, the file isn't saved over (see writeJSON).
    async readJSON(path, fallback) {
      let text = null;
      try {
        text = await app('store.read', { path });
        return text == null ? fallback : JSON.parse(text);
      } catch (e) {
        if (damaged.has(path) && damaged.get(path) === text) return fallback;
        damaged.set(path, text);
        const why = `ACT couldn't read ${path} (${e.message})`;
        try {
          const kept = await app('store.keepBad', { path, stamp: stamp(new Date()) });
          uncopied.delete(path);
          ACT.ui.alert(`${why}, so it started that part fresh. The damaged file was copied to ${kept}.`);
        } catch (err) {
          uncopied.add(path);
          ACT.ui.alert(
            `${why}, and couldn't keep a copy of it (${err.message}). It started that part fresh, and won't ` +
              'save over the file until you open ACT again.',
          );
        }
        return fallback;
      }
    },
    writeJSON: (path, obj) =>
      uncopied.has(path) ? Promise.resolve() : app('store.write', { path, text: JSON.stringify(obj, null, 2) }),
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

  // Something clicked with the mouse that isn't a <button> (a file tab, a lesson, a Problems row): it gets a
  // role for VoiceOver and a Tab stop, and Return or Space does what a click does (audit ACT-F12).
  function pressable(el, role, press) {
    el.setAttribute('role', role);
    el.tabIndex = 0;
    el.addEventListener('keydown', (e) => {
      if (e.target !== el || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      // Nothing behind a dialog, Preferences or About answers the keyboard (ACT-F08).
      if (ACT.ui.modalOpen() && !el.closest('.ui-dialog, #prefs, #about')) return;
      press();
    });
  }

  ACT.native = { call, on, receive };
  ACT.store = store;
  ACT.util = { uuid, escapeHTML, imageData, pressable };
})((window.ACT = window.ACT || {}));
