// Live self-test with the real tutor (it uses your Claude plan, so check.sh doesn't run it): in the 68000
// course, the tutor answers a hardware question from its reference library.
//   ./build.sh && tools/selftest.sh tools/test_m68k.js 600
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;
  const lastTutor = () => [...document.querySelectorAll('.msg.tutor')].pop()?.innerText || '';
  const errors = () => document.querySelectorAll('.msg.error').length;
  const idle = () => until(() => !ACT.chat.busy && !ACT.chat.typing, 300000, 'the tutor finished');
  const tools = [];
  ACT.native.on('tutor.tool', (ev) => {
    tools.push(`${ev.name} ${ev.detail}`);
    log(`tool ${ev.name} ${ev.detail}`);
  });

  await until(() => document.querySelector('.hm-course[data-track="m68k"]'), 30000, 'the course list');
  document.querySelector('.hm-course[data-track="m68k"]').click();
  await until(() => document.body.classList.contains('at-select'), 10000, 'the tutor select screen');
  await wait(300);
  document.querySelector('.sel-dot[data-kind="none"]').click();
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'), 10000, 'the course opens');
  await until(() => ACT.chat.busy, 10000, 'the tutor starts the introduction');
  await idle();
  check('the tutor introduced lesson 1', !errors() && lastTutor().length > 0, lastTutor() || 'no reply');

  tools.length = 0;
  await ACT.chat.send(
    'What address is the VDP control port at, and what does writing $8174 to it do? Check your library.',
  );
  await idle();
  const answer = lastTutor();
  check(
    'it looked in its library',
    tools.some((t) => /^(Read|Grep|Glob) /.test(t)),
    tools.join(', ') || 'no tools',
  );
  check('it names the control port, $C00004', !errors() && /C0\s?0004/i.test(answer), answer.slice(0, 600));
  log(`main.asm: ${(ACT.editor.getFiles()['main.asm'] || '').slice(0, 300)}`);
  log('DONE');
})();
