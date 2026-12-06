// Self-test (tools/selftest.sh): Stop always stops a program, even one that ignores the hang-up signal
// while typed input is waiting for it (audit ACT-B05), and program output keeps every character when a
// character is split between two reads (ACT-B10).
(async () => {
  const log = (t) => window.ACT_DEBUG?.(`TEST ${t}`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 30000)) {
      if (fn()) return true;
      await wait(100);
    }
    return false;
  };
  const check = (name, ok, detail) => log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${detail}`}`);
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd !== 'tutor.send') return real(cmd, args);
    setTimeout(
      () => ACT.native.receive({ kind: 'tutor.done', id: args.id, text: 'Hi!', model: 'claude-opus-5-5' }),
      100,
    );
    return Promise.resolve(true);
  })(ACT.native.call);
  const setCode = (code) =>
    window.monaco.editor
      .getModels()
      .find((m) => /main\.c/.test(m.uri.path))
      .setValue(code);
  const term = () => document.querySelector('.term-out').innerText;

  await until(() => document.querySelector('.hm-course[data-track="c"]'));
  document.querySelector('.hm-course[data-track="c"]').click();
  await until(() => document.body.classList.contains('at-select'));
  await wait(300);
  document.querySelector('.sel-dot[data-kind="none"]').click();
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'));
  await until(() => !ACT.chat.busy);

  // 1. Ignores SIGHUP and never reads input; three long typed lines fill the terminal's input queue.
  setCode(
    '#include <signal.h>\n#include <unistd.h>\n\nint main(void) {\n    signal(SIGHUP, SIG_IGN);\n    for (;;) sleep(1);\n}\n',
  );
  ACT.app.run('run');
  await until(() => !document.querySelector('.term-input').hidden, 20000);
  for (let i = 0; i < 3; i++) ACT.native.call('run.stdin', { text: `${'x'.repeat(600)}\n` });
  await wait(500);
  const t0 = Date.now();
  ACT.app.stop();
  const stopped = await until(() => !ACT.output.running, 5000);
  check('Stop ends a stubborn program', stopped, 'still running after 5 s');
  if (stopped) log(`stopped after ${Date.now() - t0} ms`);

  // 2. 150 KB of two- and three-byte characters arrive in many reads; none may be broken.
  setCode(
    '#include <stdio.h>\n\nint main(void) {\n    for (int i = 0; i < 20000; i++) fputs("é█", stdout);\n    puts("");\n    return 0;\n}\n',
  );
  ACT.app.run('run');
  await until(() => ACT.output.running, 10000);
  await until(() => !ACT.output.running, 20000);
  await wait(300);
  const text = term();
  const broken = (text.match(/�/g) || []).length;
  const accents = (text.match(/é/g) || []).length;
  check('split characters survive', broken === 0 && accents === 20000, `${broken} broken, ${accents} of 20000 é`);
  log('DONE');
})();
