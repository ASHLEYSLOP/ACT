// Self-test (tools/selftest.sh): a reply belongs to the lesson it was asked in (Ashley's decision,
// audit ACT-F01/F03), switches can't save one lesson's code into another (ACT-F05), a lesson's
// introduction waits for a busy tutor instead of being lost (ACT-F04), and two sends at once make one
// request (ACT-F11). Also passes with a tutor character, whose typed replies run their actions as
// they're reached.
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

  // A fake tutor: lesson introductions are answered at once; other messages wait for reply().
  const sends = [];
  const held = [];
  let runs = 0;
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd === 'run.start') runs++;
    if (cmd !== 'tutor.send') return real(cmd, args);
    sends.push(args.prompt);
    if (/for the first time/.test(args.prompt))
      setTimeout(
        () => ACT.native.receive({ kind: 'tutor.done', id: args.id, text: 'Hello!', model: 'claude-opus-5-5' }),
        100,
      );
    else held.push(args.id);
    return Promise.resolve(true);
  })(ACT.native.call);
  const reply = (text) => ACT.native.receive({ kind: 'tutor.done', id: held.shift(), text, model: 'claude-opus-5-5' });
  const code = (text) => `Here:\n\n\`\`\`c file=main.c apply=auto\n${text}\n\`\`\`\n\n<act:run/>`;
  const idle = () => until(() => !ACT.chat.busy && !ACT.chat.typing);
  const setCode = (text) =>
    window.monaco.editor
      .getModels()
      .find((m) => /main\.c$/.test(m.uri.path))
      .setValue(text);
  const editorCode = () => ACT.editor.getFiles()['main.c'];
  const disk = (lesson) => ACT.store.read(`tracks/c/lessons/${lesson}/main.c`);
  const greeted = (lesson) => sends.some((p) => p.includes(`(${lesson}) for the first time`));
  const last = () => [...document.querySelectorAll('.msg.tutor')].pop();
  const openCourse = async () => {
    await until(() => document.querySelector('.hm-course[data-track="c"]'));
    document.querySelector('.hm-course[data-track="c"]').click();
    await until(() => document.body.classList.contains('at-select'));
    await wait(300);
    document.querySelector('.sel-dot[data-kind="none"]').click();
    document.querySelector('.sel-start').click();
    await until(() => document.body.classList.contains('in-track'));
  };

  await openCourse();
  await idle();
  await wait(300);

  // 1. Two sends at once make one request (ACT-F11).
  const before = sends.length;
  const [first, second] = await Promise.all([ACT.chat.send('one'), ACT.chat.send('two')]);
  check(
    'two sends at once make one request',
    sends.length === before + 1 && first && !second,
    `${sends.length - before} requests`,
  );
  reply('OK.');
  await idle();

  // 2. A reply that arrives after you switched lessons waits as a suggestion (ACT-F01), and the new
  //    lesson's introduction waits for the tutor instead of being lost (ACT-F04).
  setCode('// LESSON 1\n');
  await ACT.app.flush();
  ACT.chat.send('Fix my code please');
  await wait(200);
  await ACT.app.switchLesson('c-02');
  await until(() => ACT.app.currentLessonId() === 'c-02');
  check('no introduction while the tutor is busy', !greeted('c-02'), 'sent anyway');
  setCode('// LESSON 2 WORK\n');
  await ACT.app.flush();
  const runsBefore = runs;
  reply(code('// FIX_FOR_LESSON_1'));
  await wait(500);
  await idle();
  await wait(500);
  check('the late code leaves lesson 2 alone', editorCode() === '// LESSON 2 WORK\n', editorCode());
  check('lesson 2 on disk is untouched', (await disk('c-02')) === '// LESSON 2 WORK\n', await disk('c-02'));
  check('the late run does not run', runs === runsBefore, `${runs - runsBefore} runs`);
  const card = [...document.querySelectorAll('.msg.tutor')].find((m) => /FIX_FOR_LESSON_1/.test(m.textContent));
  check(
    'the card says which lesson it is for',
    card &&
      /for Lesson 1/.test(card.textContent) &&
      card.querySelector('[data-do="apply"]') &&
      /Not run/.test(card.textContent),
    card?.innerText,
  );
  await until(() => greeted('c-02'), 5000);
  check('the introduction comes once the tutor is free', greeted('c-02'), 'never sent');
  await idle();
  check(
    'lesson 2 then counts as started',
    !!ACT.app.trackState().started['c-02'],
    JSON.stringify(ACT.app.trackState().started),
  );

  // 3. Its Apply button puts the code into its own lesson.
  card.querySelector('[data-do="apply"]').click();
  await until(() => ACT.app.currentLessonId() === 'c-01', 5000);
  await wait(300);
  check(
    'Apply goes back to lesson 1 and puts the code there',
    ACT.app.currentLessonId() === 'c-01' && /FIX_FOR_LESSON_1/.test(editorCode()),
    `${ACT.app.currentLessonId()}: ${editorCode()}`,
  );
  await ACT.app.flush();
  check('lesson 2 is still untouched', (await disk('c-02')) === '// LESSON 2 WORK\n', await disk('c-02'));

  // 4. A second switch while the first is still loading can't save one lesson's code into another
  //    (ACT-F05). Lesson 3's folder answers slowly.
  const list = ACT.store.list;
  ACT.store.list = async (path) => {
    if (path.endsWith('/c-03')) await wait(600);
    return list(path);
  };
  ACT.app.switchLesson('c-03');
  await wait(150);
  await ACT.app.switchLesson('c-04');
  await wait(800);
  ACT.store.list = list;
  check('the second switch wins', ACT.app.currentLessonId() === 'c-04', ACT.app.currentLessonId());
  const c3 = await disk('c-03');
  check("lesson 1's code is not saved into lesson 3", !c3 || !/FIX_FOR_LESSON_1/.test(c3), c3);
  check('the abandoned switch does not count lesson 3 as started', !ACT.app.trackState().started['c-03'], 'started');
  await idle();

  // 5. A reply that arrives after you left the course is saved into the course's chat as a
  //    suggestion (ACT-F03).
  const c4 = editorCode();
  ACT.chat.send('Show me something');
  await wait(200);
  await ACT.app.showHome();
  await until(() => document.body.classList.contains('at-home'));
  const runsAway = runs;
  reply(code('// AWAY_CODE'));
  await wait(300);
  await ACT.chat.flushAway();
  const saved = (await ACT.store.readJSON('tracks/c/chat.json', [])).pop() || {};
  check('the reply is saved into its course', /AWAY_CODE/.test(saved.text || ''), JSON.stringify(saved).slice(0, 200));
  check('nothing ran at the course list', runs === runsAway, `${runs - runsAway} runs`);
  await openCourse();
  await until(() => ACT.app.currentLessonId() === 'c-04');
  await wait(500);
  check('lesson 4 is untouched', editorCode() === c4 && (await disk('c-04')) === c4, editorCode());
  check(
    'back in the course, the reply waits as a suggestion',
    /AWAY_CODE/.test(last().textContent) &&
      last().querySelector('[data-do="apply"]') &&
      /for Lesson 4/.test(last().textContent),
    last().innerText,
  );

  // 6. Going back to the course before the reply finishes picks it up again, in its own lesson.
  ACT.chat.send('One more thing');
  await wait(200);
  await ACT.app.showHome();
  await until(() => document.body.classList.contains('at-home'));
  await openCourse();
  await until(() => ACT.app.currentLessonId() === 'c-04');
  check('the reply is still on its way', ACT.chat.busy, 'not busy');
  reply(code('// BACK_AGAIN'));
  await wait(500);
  await idle();
  await wait(300);
  check('it lands in the lesson it was asked in', /BACK_AGAIN/.test(editorCode()), editorCode());
  log('DONE');
})();
