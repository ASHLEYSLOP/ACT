// In-app dialogs (alert, confirm, prompt) that look the same on Mac and Windows. They return
// promises: `if (!(await ACT.ui.confirm('Delete it?'))) return;`
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);

  // The open dialogs, newest last. Only the newest answers Return and Escape: one Return used to answer every
  // open dialog, hidden ones first (audit ACT-F08). This listener is added before any other script's, so it
  // runs first, and the keys it answers go no further: not to Preferences, About or the screen behind.
  const stack = [];
  let next = 0;
  const FOCUSABLE = 'input, select, textarea, button, a[href], [tabindex]:not([tabindex="-1"])';
  document.addEventListener(
    'keydown',
    (e) => {
      const top = stack[stack.length - 1];
      const panel = top ? top.root : openPanel();
      if (!panel) return;
      if (e.key === 'Tab') {
        // Tab goes round the dialog's (or Preferences' or About's) own controls, not to the page behind.
        const stops = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled && el.offsetParent);
        if (!stops.length) return;
        const at = stops.indexOf(document.activeElement);
        const to =
          at < 0 ? (e.shiftKey ? stops.length - 1 : 0) : (at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length;
        e.preventDefault();
        e.stopImmediatePropagation();
        stops[to].focus();
      } else if (top && (e.key === 'Escape' || e.key === 'Enter')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        // Return answers the button that has the focus (Tab to Cancel, then Return, cancels); from the text
        // field it's OK, or Cancel for a dangerous OK.
        const btn = document.activeElement?.closest?.('[data-v]');
        const yes = btn && top.root.contains(btn) ? btn.dataset.v === 'ok' : !top.safe;
        top.answer(e.key === 'Enter' ? yes : false);
      }
    },
    true,
  );

  // Preferences or About, when one is open.
  function openPanel() {
    return ['prefs', 'about'].map((id) => document.getElementById(id)).find((el) => el && !el.hidden) || null;
  }

  // safe: Return picks Cancel, not OK, and Cancel has the focus (for a dangerous OK, like leaving without
  // saving).
  function open({ message, input, ok, cancel, danger, safe }) {
    return new Promise((resolve) => {
      const root = document.createElement('div');
      const id = `ui-msg-${++next}`;
      root.className = 'ui-dialog';
      root.innerHTML = `
        <div class="ui-card" role="dialog" aria-modal="true" aria-labelledby="${id}">
          <div class="ui-msg" id="${id}">${esc(message)}</div>
          ${input != null ? `<input class="ui-input" type="text" spellcheck="false" value="${esc(input)}">` : ''}
          <div class="ui-btns">
            ${cancel ? `<button class="ui-btn" data-v="cancel">${esc(cancel)}</button>` : ''}
            <button class="ui-btn primary ${danger ? 'danger' : ''}" data-v="ok">${esc(ok || 'OK')}</button>
          </div>
        </div>`;
      document.body.appendChild(root);
      const field = root.querySelector('.ui-input');
      const entry = { root, safe, answer: null };
      const done = (v) => {
        stack.splice(stack.indexOf(entry), 1);
        root.remove();
        resolve(v);
      };
      entry.answer = (yes) => done(field ? (yes ? field.value : null) : yes);
      stack.push(entry);
      root
        .querySelectorAll('[data-v]')
        .forEach((b) => b.addEventListener('click', () => entry.answer(b.dataset.v === 'ok')));
      setTimeout(() => (field || root.querySelector(`[data-v="${safe ? 'cancel' : 'ok'}"]`)).focus(), 0);
      if (field) field.select();
    });
  }

  // Whether a dialog, Preferences or About is open. The menu's commands wait until it's closed (ACT-F08).
  function modalOpen() {
    return stack.length > 0 || openPanel() !== null;
  }

  ACT.ui = {
    alert: (message) => open({ message, ok: 'OK' }).then(() => undefined),
    confirm: (message, opts) => open(Object.assign({ message, ok: 'OK', cancel: 'Cancel' }, opts || {})),
    prompt: (message, value) => open({ message, input: value || '', ok: 'OK', cancel: 'Cancel' }),
    modalOpen,
  };
})((window.ACT = window.ACT || {}));
