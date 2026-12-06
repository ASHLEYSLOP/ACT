// Self-test of idle chatter and of skipping a reply, without Claude (tools/selftest.sh). Idle timing is
// scaled down for the test: the first line after 3 s of quiet, a new one every 6 s, each shown for 2 s.
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;
  const near = (v, ms) => Math.abs(v - ms) <= 600; // timers in a busy page run a little late
  const LONG =
    'Okay! So here is a much longer reply. It has several sentences, and it keeps going for a while. That way you can click it to skip ahead. Neat, right?\n\n```c file=main.c apply=auto\nint main(void) { return 1; }\n```\n\nDone!';
  const realCall = ACT.native.call;
  ACT.native.call = (cmd, args) => {
    if (cmd !== 'tutor.send') return realCall(cmd, args);
    setTimeout(
      () => ACT.native.receive({ kind: 'tutor.done', id: args.id, text: LONG, model: 'claude-opus-5-5' }),
      300,
    );
    return Promise.resolve(true);
  };
  const free = () => until(() => !ACT.chat.busy && !ACT.chat.typing, 60000, 'the tutor finished');

  await until(() => document.querySelector('.hm-course[data-track="c"]'), 30000, 'the course list');
  document.querySelector('.hm-course[data-track="c"]').click();
  await until(() => document.body.classList.contains('at-select'), 10000, 'the tutor select screen');
  await wait(800);
  document.querySelector('.sel-dot[data-kind="char"]').click();
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'), 10000, 'the course opens');
  await until(() => ACT.chat.busy, 5000, 'the introduction starts');
  await free();

  const t0 = performance.now();
  const at = () => Math.round(performance.now() - t0);
  ACT.scene.setIdleTiming(3000, 6000, 2000);
  await until(() => ACT.scene.chattering, 10000, 'the first chatter');
  const shown = at();
  await until(() => !ACT.scene.chattering, 10000, 'the chatter hides');
  const hidden = at();
  await until(() => ACT.scene.chattering, 10000, 'the next chatter');
  const next = at();
  check('the first line comes after 3 s of quiet', near(shown, 3000), `${shown} ms`);
  check('it shows for 2 s', near(hidden, 5000), `hidden at ${hidden} ms`);
  check('the next comes 6 s after the first', near(next, 9000), `${next} ms`);

  // Sending a message hides it at once.
  const sending = ACT.chat.send('Next please');
  check('sending hides the chatter at once', !ACT.scene.chattering, 'still shown');
  await sending;
  await until(() => !ACT.chat.busy, 5000, 'the reply arrives');
  await wait(1200);
  const bubble = () => [...document.querySelectorAll('.msg.tutor .bubble')].pop();
  check('the reply is still typing', ACT.chat.typing, 'it had finished');
  bubble().querySelector('p').click();
  await wait(300);
  const text = bubble().innerText;
  check('a click shows the whole reply', !ACT.chat.typing && /Done!/.test(text), text);
  check(
    'and puts its code in',
    /return 1;/.test(ACT.editor.getFiles()['main.c'] || ''),
    JSON.stringify(ACT.editor.getFiles()['main.c']),
  );
  const t1 = performance.now();
  await until(() => ACT.scene.chattering, 10000, 'chatter after the reply');
  const after = Math.round(performance.now() - t1);
  check('chatter comes back 3 s after the reply ends', near(after, 3000), `${after} ms`);
  log('DONE');
})();
