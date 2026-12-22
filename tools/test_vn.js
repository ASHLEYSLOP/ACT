// Self-test of the character mode without Claude (tools/selftest.sh): picks Maya, fakes a streamed tutor
// reply, and checks the chat typewriter, the code it applies, the sprite's sounds and idle chatter, and
// that Apply clicked mid-reply leaves the rest typing on screen (audit ACT-F14). With ACT in the
// background, a reply types out without blips (Ashley's decision, ACT-F19).
// The timing baselines were measured on Ashley's Mac (December 2026); a run may be a quarter off either way.
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;
  const TYPED_MS = 14100; // how long the reply below takes to type at the normal speed
  const BLIPS = 117; // the voice blips while it types
  const near = (v, base) => Math.abs(v - base) <= base * 0.25;

  const REPLY = [
    '<act:emote name="cheerful"/>',
    "Hey there! Welcome to your very first lesson. I'm Maya, and I'll be cheering you on the whole way!",
    '',
    '<act:emote name="thinking"/>Let\'s start small. Here\'s the classic first program: <act:emote name="delighted"/>it just says hello.',
    '',
    '```c file=main.c apply=auto',
    '#include <stdio.h>',
    '',
    'int main(void) {',
    '    printf("Hello, World!\\n");',
    '    return 0;',
    '}',
    '```',
    '',
    '<act:highlight file="main.c" lines="4" note="This line prints the text"/>',
    'See line 4? <act:sfx name="realization"/>That\'s the part that talks!',
    '',
    "- Press **Run** when you're ready.",
    '- Then tell me what you see.',
  ].join('\n');

  // A second reply: a suggested code card (with Apply), then more to type.
  const SUGGESTION = [
    'Here is another way to write it.',
    '',
    '```c file=main.c',
    '#include <stdio.h>',
    'int main(void) { puts("Hi!"); return 0; }',
    '```',
    '',
    'Take your time reading it. There is no rush at all, and when you are ready, press Run and see what it prints. THE_LAST_WORDS',
  ].join('\n');
  let reply = REPLY;

  // Fake Claude: stream the reply quickly in chunks, like the real thing.
  const realCall = ACT.native.call;
  ACT.native.call = (cmd, args) => {
    if (cmd !== 'tutor.send') return realCall(cmd, args);
    const REPLY = reply;
    (async () => {
      await wait(400);
      for (let i = 40; i < REPLY.length; i += 40) {
        ACT.native.receive({ kind: 'tutor.delta', id: args.id, text: REPLY.slice(0, i) });
        await wait(60);
      }
      ACT.native.receive({ kind: 'tutor.done', id: args.id, text: REPLY, model: 'claude-opus-5-5' });
    })();
    return Promise.resolve(true);
  };
  // Blips play only while ACT is the front app: the test says it is, so the count doesn't depend on which
  // window had the focus when the test started.
  document.hasFocus = () => true;
  let blips = 0;
  const realBlip = ACT.sound.blip;
  ACT.sound.blip = (v) => {
    blips++;
    return realBlip(v);
  };

  await until(() => document.querySelector('.hm-course[data-track="c"]'), 30000, 'the course list');
  document.querySelector('.hm-course[data-track="c"]').click();
  await until(() => document.body.classList.contains('at-select'), 10000, 'the tutor select screen');
  await wait(1200);
  document.querySelector('.sel-dot[data-kind="char"]').click();
  await wait(400);
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'), 10000, 'the course opens');
  check('Maya is the tutor', ACT.app.character()?.name === 'Maya', ACT.app.character()?.name);
  await until(() => ACT.chat.busy, 5000, 'the introduction starts');
  const t0 = performance.now();
  await until(() => !ACT.chat.busy, 30000, 'the reply arrives');
  log(`stream finished after ${Math.round(performance.now() - t0)} ms; typing=${ACT.chat.typing}`);
  const bubble = () => [...document.querySelectorAll('.msg.tutor .bubble')].pop();
  let sawCodeEarly = false;
  const t1 = performance.now();
  while (ACT.chat.typing && performance.now() - t1 < 60000) {
    const code = ACT.editor.getFiles()['main.c'] || '';
    const cardShown = !!bubble().querySelector('.codecard:not(.tw-hide)');
    if (code.includes('Hello, World') && !cardShown) sawCodeEarly = true;
    await wait(100);
  }
  const typedFor = Math.round(performance.now() - t1);
  check(`the reply types in about ${TYPED_MS / 1000} s`, near(typedFor, TYPED_MS), `${typedFor} ms`);
  check(`with about ${BLIPS} blips`, near(blips, BLIPS), `${blips} blips`);
  check('its code goes in once its card shows, not before', !sawCodeEarly, 'applied early');
  check(
    'main.c holds the code',
    /Hello, World/.test(ACT.editor.getFiles()['main.c'] || ''),
    ACT.editor.getFiles()['main.c'],
  );
  const text = bubble().innerText;
  check("the tutor's tags aren't shown", !/act:/.test(text), text);
  const marks = window.monaco.editor
    .getModels()
    .find((m) => /main\.c$/.test(m.uri.path))
    .getAllDecorations()
    .filter((d) => /act-hl /.test(d.options.className || ''));
  check(
    'line 4 is highlighted',
    marks.length === 1 && marks[0].range.startLineNumber === 4,
    JSON.stringify(marks.map((d) => d.range)),
  );

  await wait(1000);
  ACT.scene.chatter(
    '[cheerful] Did you know the Steel Samurai has a different theme song for every villain? [delighted] I can hum all of them. Want to hear? [pout] ...No? Okay.',
  );
  await wait(2500);
  const said = document.querySelector('.vn-text').innerText;
  check(
    'chatter shows its words without the emotion tags',
    ACT.scene.chattering && /Steel Samurai/.test(said) && !/\[/.test(said),
    `${ACT.scene.chattering}: ${JSON.stringify(said)}`,
  );

  // Apply, clicked while the reply is still typing: the rest types on in the bubble on screen, not all at
  // once with the typing going on out of sight (ACT-F14).
  reply = SUGGESTION;
  await ACT.chat.send('Is there another way?');
  const apply = () => bubble().querySelector('.codecard:not(.tw-hide) [data-do="apply"]');
  await until(() => apply(), 30000, 'the suggestion card');
  apply().click();
  await wait(300);
  check(
    'after Apply, the rest of the reply is still typing',
    ACT.chat.typing && !/THE_LAST_WORDS/.test(bubble().innerText),
    `typing=${ACT.chat.typing}: ${bubble().innerText.slice(-80)}`,
  );
  check(
    'its code went in',
    /puts\("Hi!"\)/.test(ACT.editor.getFiles()['main.c'] || ''),
    ACT.editor.getFiles()['main.c'],
  );
  await until(() => !ACT.chat.typing, 30000, 'the reply finishes typing');
  check('and finishes on screen', /THE_LAST_WORDS/.test(bubble().innerText), bubble().innerText.slice(-80));

  // ACT in the background: the next reply types out all the same, without a blip (ACT-F19).
  document.hasFocus = () => false;
  blips = 0;
  reply = SUGGESTION;
  await ACT.chat.send('And once more?');
  await until(() => ACT.chat.typing, 30000, 'the reply starts typing');
  await until(() => !ACT.chat.typing, 60000, 'the reply finishes typing');
  check(
    'in the background a reply types out without blips',
    blips === 0 && /THE_LAST_WORDS/.test(bubble().innerText),
    `${blips} blips: ${bubble().innerText.slice(-80)}`,
  );
  delete document.hasFocus;

  // A sound that isn't a sound plays nothing, with no unhandled error (review FR09).
  let unhandled = 0;
  const count = () => {
    unhandled++;
  };
  window.addEventListener('unhandledrejection', count);
  ACT.sound.preload(['no-such-sound']);
  await wait(1500);
  window.removeEventListener('unhandledrejection', count);
  check('a sound that will not load leaves no unhandled error', unhandled === 0, `${unhandled} unhandled`);
  log('DONE');
})();
