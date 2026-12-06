// The top-right pane. Left: TERMINAL (the program's output, with typed input), PROBLEMS (compiler
// errors and warnings) and the console screen (GENESIS or NES, for those tracks). Right, only with a
// tutor character: the character's window, always open.
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);
  let root, termEl, problemsEl, consoleEl, inputRow, inputEl, tabsEl, badgeEl;
  let running = false;
  // The run this terminal shows: the one this page started last. Its events can arrive before
  // run.start replies with its number, so until then they wait in `early`. A reset makes the page's
  // earlier run (and run.start's late reply for it) count for nothing (audit ACT-F07, review LB02).
  let runId = null;
  let early = [];
  let generation = 0;
  let programText = '';
  let buildText = '';
  let diagnostics = [];
  let last = null; // summary of the last build/run for the tutor
  let mode = 'run'; // 'run' or 'build' (Build Only)
  let buildSteps = false; // Preferences > Terminal: also show the compiler command, timing and exit codes
  const stateListeners = []; // told the error and warning counts after each build

  function init(el) {
    root = el;
    root.innerHTML = `
      <div class="out-left">
      <div class="panel-tabs">
        <div class="ptab active" data-tab="terminal">TERMINAL</div>
        <div class="ptab" data-tab="problems">PROBLEMS <span class="pbadge" hidden></span></div>
        <div class="ptab" data-tab="console" hidden>GENESIS</div>
        <div class="pspacer"></div>
        <button class="picon" data-act="ask-error" title="Ask the tutor about this" hidden>Ask the tutor about this</button>
        <button class="picon" data-act="clear" title="Clear">⌫</button>
      </div>
      <div class="panel-body">
        <div class="term" data-view="terminal" tabindex="0"><pre class="term-out"></pre>
          <div class="term-input" hidden><span class="term-prompt">›</span><input type="text" spellcheck="false" autocomplete="off" aria-label="Input for the program"></div>
        </div>
        <div class="problems" data-view="problems" hidden></div>
        <div class="console-pane" data-view="console" hidden>
          <div class="console-screen"><div class="console-msg">
            <div class="console-title"></div>
            <div class="console-body"></div>
            <div class="console-sub">Until then, the tutor teaches with explanations, diagrams and code you reason through.</div>
          </div></div>
        </div>
      </div>
      </div>
      <div class="out-split" hidden></div>
      <div class="out-scene" hidden>
        <div class="panel-tabs"><div class="ptab active scene-name">CHARACTER</div></div>
        <div class="panel-body"><div class="scene"></div></div>
      </div>`;
    tabsEl = root.querySelector('.panel-tabs');
    termEl = root.querySelector('.term-out');
    problemsEl = root.querySelector('.problems');
    consoleEl = root.querySelector('.console-pane');
    inputRow = root.querySelector('.term-input');
    inputEl = inputRow.querySelector('input');
    badgeEl = root.querySelector('.pbadge');
    ACT.scene.init(root.querySelector('.scene'));
    // The character window follows the space it's given (window size, splitters, the lesson tabs).
    new ResizeObserver(() => fitScene()).observe(root.parentElement);

    tabsEl.setAttribute('role', 'tablist');
    tabsEl.querySelectorAll('.ptab').forEach((t) => {
      t.addEventListener('click', () => show(t.dataset.tab));
      ACT.util.pressable(t, 'tab', () => show(t.dataset.tab));
    });
    root.querySelector('[data-act="clear"]').addEventListener('click', clear);
    root.querySelector('[data-act="ask-error"]').addEventListener('click', () => ACT.app.askAboutProblem());
    // Typing to the program. If it has just ended, there's no one to read it: that's not an error.
    const send = (text) => ACT.native.call('run.stdin', { text }).catch(() => {});
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        send(`${inputEl.value}\n`);
        inputEl.value = '';
      } else if (e.key === 'd' && e.ctrlKey) {
        e.preventDefault();
        if (inputEl.value) send(inputEl.value);
        inputEl.value = '';
        send('\u0004');
      } else if (e.key === 'c' && e.ctrlKey) {
        e.preventDefault();
        ACT.app.stop();
      }
    });
    root.querySelector('.term').addEventListener('click', () => {
      if (running && !window.getSelection().toString()) inputEl.focus();
    });

    ACT.native.on(
      'run.phase',
      mine((ev) => {
        // Beginners see just their program's output; the build steps show when Preferences asks for them.
        if (ev.phase === 'build' && buildSteps) write(`<span class="t-cmd">$ ${esc(ev.command)}</span>\n`);
        if (ev.phase === 'run') {
          if (buildSteps) write(`<span class="t-dim">Running…</span>\n`);
          inputRow.hidden = false;
          setTimeout(() => inputEl.focus(), 0);
        }
      }),
    );
    ACT.native.on(
      'run.built',
      mine((ev) => {
        buildText = ev.output || '';
        diagnostics = ev.diagnostics || [];
        const errs = diagnostics.filter((d) => d.severity === 'error').length;
        const warns = diagnostics.filter((d) => d.severity === 'warning').length;
        // Compiler messages always show when the build fails (that's why nothing ran); warnings after a
        // good build are in PROBLEMS, and in the terminal only with build steps on.
        if (buildText.trim() && (!ev.ok || buildSteps)) write(colorizeDiagnostics(buildText));
        if (ev.ok && (buildSteps || mode === 'build'))
          write(
            `<span class="t-ok">Build succeeded</span><span class="t-dim">${warns ? ` with ${warns} warning${warns > 1 ? 's' : ''}` : ''}${buildSteps ? ` (${(ev.seconds || 0).toFixed(1)}s)` : ''}</span>\n`,
          );
        else if (!ev.ok)
          write(
            `<span class="t-err">Build failed: ${errs || 1} error${errs === 1 ? '' : 's'}${warns ? `, ${warns} warning${warns > 1 ? 's' : ''}` : ''}</span>\n`,
          );
        renderProblems();
        ACT.editor.setDiagnostics(diagnostics);
        last = { at: Date.now(), built: ev.ok, buildOutput: buildText, diagnostics, programOutput: '', exit: null };
        root.querySelector('[data-act="ask-error"]').hidden = ev.ok && !warns;
        if (!ev.ok && errs) show('problems');
      }),
    );
    ACT.native.on(
      'run.out',
      mine((ev) => {
        const t = clean(ev.text);
        programText += t;
        if (programText.length > 200000) programText = programText.slice(-150000);
        write(esc(t));
      }),
    );
    ACT.native.on(
      'run.exit',
      mine((ev) => {
        if (ev.phase === 'run') {
          let msg = '';
          if (ev.signal === 'Stopped') msg = '<span class="t-dim">Program stopped.</span>';
          else if (ev.signal) msg = `<span class="t-err">The program crashed: ${esc(ev.signal)}</span>`;
          else if (ev.code !== 0) msg = `<span class="t-warn">Program finished with exit code ${ev.code}</span>`;
          else if (buildSteps)
            msg = `<span class="t-dim">Program finished (exit code 0, ${(ev.seconds || 0).toFixed(2)}s)</span>`;
          else if (!programText) msg = '<span class="t-dim">(The program didn\'t print anything.)</span>';
          if (programText && !programText.endsWith('\n') && msg) write('\n');
          if (msg) write(msg + '\n');
          if (last) last.exit = { code: ev.code, signal: ev.signal || null };
          if (ev.signal || /AddressSanitizer|runtime error:/.test(programText))
            root.querySelector('[data-act="ask-error"]').hidden = false;
        }
        if (last) last.programOutput = programText.slice(-4000);
        setRunning(false);
      }),
    );
  }

  function clean(t) {
    // Terminal line endings and color codes aren't needed here.
    return String(t)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '')
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  }

  function colorizeDiagnostics(text) {
    return (
      text
        .split('\n')
        .map((l) => {
          const e = esc(l);
          if (/: (fatal )?error:/.test(l)) return `<span class="t-err">${e}</span>`;
          if (/: warning:/.test(l)) return `<span class="t-warn">${e}</span>`;
          if (/: note:/.test(l)) return `<span class="t-dim">${e}</span>`;
          return e;
        })
        .join('\n') + (text.endsWith('\n') ? '' : '\n')
    );
  }

  function write(html) {
    const atBottom =
      termEl.parentElement.scrollHeight - termEl.parentElement.scrollTop - termEl.parentElement.clientHeight < 40;
    termEl.insertAdjacentHTML('beforeend', html);
    if (termEl.childNodes.length > 4000) {
      while (termEl.childNodes.length > 3000) termEl.removeChild(termEl.firstChild);
    }
    if (atBottom) termEl.parentElement.scrollTop = termEl.parentElement.scrollHeight;
  }

  function renderProblems() {
    const errs = diagnostics.filter((d) => d.severity === 'error').length;
    const warns = diagnostics.filter((d) => d.severity === 'warning').length;
    badgeEl.hidden = !(errs + warns);
    badgeEl.textContent = errs + warns;
    if (!diagnostics.length) {
      problemsEl.innerHTML = '<div class="p-empty">No problems have been detected.</div>';
    } else {
      problemsEl.innerHTML = diagnostics
        .map(
          (d, i) => `
        <div class="p-row p-${d.severity}${ACT.editor.files.includes(d.file) ? '' : ' p-other'}" data-i="${i}">
          <span class="p-icon">${d.severity === 'error' ? '⊗' : d.severity === 'warning' ? '⚠' : 'ⓘ'}</span>
          <span class="p-msg">${esc(d.message)}</span>
          <span class="p-loc">${esc(d.file)} [Ln ${d.line}, Col ${d.column}]</span>
        </div>`,
        )
        .join('');
      problemsEl.querySelectorAll('.p-row').forEach((r) => {
        const d = diagnostics[+r.dataset.i];
        // A note about a system header (stdio.h) or another file that isn't the lesson's (ACT-F13).
        if (r.classList.contains('p-other')) {
          r.title = `${d.file} isn't one of this lesson's files`;
          return;
        }
        const go = () => ACT.editor.revealLine(d.file, d.line, d.column);
        r.addEventListener('click', go);
        ACT.util.pressable(r, 'button', go);
      });
    }
    stateListeners.forEach((fn) => fn({ errors: errs, warnings: warns }));
  }

  function show(tab) {
    tabsEl.querySelectorAll('.ptab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === tab);
      t.setAttribute('aria-selected', String(t.dataset.tab === tab));
    });
    root.querySelectorAll('[data-view]').forEach((v) => {
      v.hidden = v.dataset.view !== tab;
    });
    root.querySelector('[data-act="clear"]').hidden = tab === 'console';
  }

  // The character's window: named after the character, hidden with no character.
  function setScene(c) {
    root.querySelector('.out-scene').hidden = !c;
    root.querySelector('.out-split').hidden = !c;
    root.querySelector('.scene-name').textContent = c ? c.name.toUpperCase() : 'CHARACTER';
    fitScene();
    ACT.scene.setVisible(!!c);
  }

  // With a character, its window is exactly the size of its background (the DS screen, 256x192, at a
  // whole-number scale), so there are no black bars: the top area's height snaps to that size and the
  // terminal takes the rest of the width.
  function fitScene() {
    if (!root) return;
    const scene = root.querySelector('.out-scene');
    if (scene.hidden) {
      root.style.height = '';
      scene.style.width = '';
      return;
    }
    const right = root.parentElement;
    const ws = document.getElementById('workspace');
    const pct = parseFloat(getComputedStyle(ws).getPropertyValue('--out-h')) || 50;
    const want = (right.clientHeight * pct) / 100;
    const head = scene.querySelector('.panel-tabs').offsetHeight || 35;
    const dpr = window.devicePixelRatio || 1;
    const outW = root.clientWidth;
    const maxW = Math.max(128, Math.min(outW * 0.62, outW - 220));
    let k = Math.max(1, Math.floor(Math.min(((want - head) * dpr) / 192, (maxW * dpr) / 256)));
    while (k > 1 && head + (192 * k) / dpr > right.clientHeight - 164) k--; // leave room for the chat
    root.style.height = `${head + (192 * k) / dpr}px`;
    scene.style.width = `${(256 * k) / dpr}px`;
  }

  function configure(o) {
    if ('buildSteps' in o) buildSteps = !!o.buildSteps;
  }

  function clear() {
    termEl.innerHTML = '';
    if (!running) {
      programText = '';
    }
  }

  // The console screen tab for the Genesis and NES tracks ('genesis', 'nes' or null for none).
  const CONSOLES = {
    genesis: {
      tab: 'GENESIS',
      title: 'Genesis preview',
      body: 'The built-in assembler and Genesis emulator come in a later version of ACT.',
      aspect: '320 / 224',
    },
    nes: {
      tab: 'NES',
      title: 'NES preview',
      body: 'The built-in assembler (ca65) and NES emulator come in a later version of ACT.',
      aspect: '256 / 240',
    },
  };
  function setConsole(kind) {
    const c = CONSOLES[kind];
    const tab = tabsEl.querySelector('[data-tab="console"]');
    tab.hidden = !c;
    if (c) {
      tab.textContent = c.tab;
      consoleEl.querySelector('.console-title').textContent = c.title;
      consoleEl.querySelector('.console-body').textContent = c.body;
      consoleEl.querySelector('.console-screen').style.aspectRatio = c.aspect;
    }
    show(c ? 'console' : 'terminal');
  }

  // A run event handler that sees only this terminal's run (see runId).
  function mine(handle) {
    return (ev) => {
      if (runId == null) {
        if (running) early.push([handle, ev]);
      } else if (ev.runId === runId) handle(ev);
    };
  }

  // A new run, before run.start: returns its generation, for setRunId.
  function begin(m) {
    mode = m || 'run';
    runId = null;
    early = [];
    programText = '';
    buildText = '';
    diagnostics = [];
    root.querySelector('[data-act="ask-error"]').hidden = true;
    termEl.innerHTML = '';
    show('terminal');
    setRunning(true);
    return ++generation;
  }

  function failStart(message) {
    write(`<span class="t-err">${esc(message)}</span>\n`);
    setRunning(false);
  }

  function setRunning(on) {
    running = on;
    if (!on) inputRow.hidden = true;
    ACT.app.setRunning(on);
  }

  // A fresh terminal for another lesson or course. A program still running is stopped, so it can't
  // carry on unseen with the Stop button gone (audit ACT-F07).
  function reset() {
    if (running) ACT.native.call('run.stop', runId != null ? { runId } : {}).catch(() => {});
    generation++;
    runId = null;
    early = [];
    last = null;
    diagnostics = [];
    programText = '';
    termEl.innerHTML = '';
    renderProblems();
    root.querySelector('[data-act="ask-error"]').hidden = true;
    setRunning(false);
  }

  // What the tutor sees about the last build and run.
  function summary() {
    if (!last) return null;
    const mins = Math.round((Date.now() - last.at) / 60000);
    const parts = [`Last build/run (${mins < 1 ? 'just now' : mins + ' min ago'}):`];
    if (!last.built) {
      parts.push('Build FAILED. Compiler output:');
      parts.push(last.buildOutput.slice(-3000));
    } else {
      if (last.diagnostics.length) parts.push('Built with warnings:\n' + last.buildOutput.slice(-2000));
      else parts.push('Built OK.');
      if (last.exit) {
        parts.push(last.exit.signal ? `Program CRASHED: ${last.exit.signal}` : `Program exit code: ${last.exit.code}`);
      } else if (running) parts.push('Program is still running.');
      parts.push(
        'Terminal output (program output and anything typed, as it appeared):\n' +
          (last.programOutput || programText || '(none)').slice(-3000),
      );
    }
    return parts.join('\n');
  }

  // run.start's reply: the number of the run begin() announced. The events that came before it are
  // shown now. Returns false if the terminal was reset or a newer run began since (that run isn't shown).
  function setRunId(id, gen) {
    if (gen !== generation) return false;
    runId = id;
    const waiting = early;
    early = [];
    for (const [handle, ev] of waiting) if (ev.runId === id) handle(ev);
    return true;
  }

  ACT.output = {
    init,
    show,
    clear,
    setScene,
    begin,
    setRunId,
    isGeneration: (gen) => gen === generation,
    failStart,
    setConsole,
    reset,
    fitScene,
    configure,
    summary,
    onState: (fn) => stateListeners.push(fn),
    get running() {
      return running;
    },
  };
})((window.ACT = window.ACT || {}));
