// Live self-test of the main loop with the real tutor (it uses your Claude plan, so check.sh doesn't run
// it): open the C course, let the tutor introduce lesson 1, ask it to make the program ask for a name, run
// that, and type a name into the program.
//   ./build.sh && tools/selftest.sh tools/test_flow.js 600
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;
  const lastTutor = () => [...document.querySelectorAll('.msg.tutor')].pop()?.innerText || '';
  const errors = () => document.querySelectorAll('.msg.error').length;
  const idle = () => until(() => !ACT.chat.busy && !ACT.chat.typing, 300000, 'the tutor finished');

  await until(() => document.querySelector('.hm-course[data-track="c"]'), 30000, 'the course list');
  document.querySelector('.hm-course[data-track="c"]').click();
  await until(() => document.body.classList.contains('at-select'), 10000, 'the tutor select screen');
  await wait(300);
  document.querySelector('.sel-dot[data-kind="none"]').click();
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'), 10000, 'the course opens');
  await until(() => ACT.chat.busy, 10000, 'the tutor starts the introduction');
  await idle();
  check('the tutor introduced lesson 1', !errors() && lastTutor().length > 0, lastTutor() || 'no reply');

  const t0 = Date.now();
  await ACT.chat.send(
    'It printed Hello, World! Can we make it ask for my name? Please just write it for me this time.',
  );
  await idle();
  log(`the tutor replied in ${Math.round((Date.now() - t0) / 1000)} s`);
  const code = ACT.editor.getFiles()['main.c'] || '';
  check('its code asks for a name', !errors() && /scanf|fgets|getline/.test(code), code);

  await wait(1000);
  if (!ACT.output.running) ACT.app.run('run');
  await until(() => ACT.output.running, 20000, 'the program starts');
  const input = () => document.querySelector('.term-input');
  await until(() => input() && !input().hidden, 20000, 'the program waits for input');
  await wait(800);
  await ACT.native.call('run.stdin', { text: 'Ashley\n' });
  await until(() => !ACT.output.running, 10000, 'the program ends');
  await wait(500);
  const out = document.querySelector('.term-out').innerText;
  check('it greets the name typed in', /Ashley/.test(out), out);
  log(`context sent with the next message:\n${ACT.app.buildContext().slice(-900)}`);
  log('DONE');
})();
