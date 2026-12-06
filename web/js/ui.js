// In-app dialogs (alert, confirm, prompt) that look the same on Mac and Windows. They return
// promises: `if (!(await ACT.ui.confirm('Delete it?'))) return;`
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);

  // The open dialogs, newest last. Only the newest answers Return and Escape: one Return used to answer every
  // open dialog, hidden ones first (audit ACT-F08). This listener is added before any other script's, so it
  // runs first, and the keys it answers go no further: not to Preferences, About or the screen behind.
  const stack = [];
  let next = 0;
  document.addEventListener(
    'keydown',
    (e) => {
      const top = stack[stack.length - 1];
      if (!top) return;
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        top.answer(e.key === 'Enter' ? !top.safe : false);
      } else if (e.key === 'Tab') {
        // Tab goes round the dialog's own controls, not to the page behind it.
        const stops = [...top.root.querySelectorAll('input, button')];
        const at = stops.indexOf(document.activeElement);
        e.preventDefault();
        e.stopImmediatePropagation();
        stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length].focus();
      }
    },
    true,
  );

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
    return stack.length > 0 || !document.getElementById('prefs').hidden || !document.getElementById('about').hidden;
  }

  ACT.ui = {
    alert: (message) => open({ message, ok: 'OK' }).then(() => undefined),
    confirm: (message, opts) => open(Object.assign({ message, ok: 'OK', cancel: 'Cancel' }, opts || {})),
    prompt: (message, value) => open({ message, input: value || '', ok: 'OK', cancel: 'Cancel' }),
    modalOpen,
  };
})((window.ACT = window.ACT || {}));
