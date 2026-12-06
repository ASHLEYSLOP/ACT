// Self-test (tools/selftest.sh): a reply belongs to the lesson it was asked in (Ashley's decision,
// audit ACT-F01/F03), switches can't save one lesson's code into another (ACT-F05), a lesson's
// introduction waits for a busy tutor instead of being lost (ACT-F04), and two sends at once make one
// request (ACT-F11). A reply keeps its web-lookup hold in the background (review LB01), isn't lost
// when it finishes as you leave or re-enter its course (LB03, LB04), and a tutor lesson switch that
// doesn't happen can't put code into the open lesson (LB05). The tutor's Main.c is the lesson's main.c
// (LB06). A reply picked up again shows what it had written (LB13); saving everything waits for
// background replies (LB12); the tutor's run and detours belong to the reply's lesson (LB08, LB09); and
// what waits for the tutor isn't stuck behind a failed request, nor can Retry let a second send in (LB11).
// Return answers only the newest of two dialogs, and the button that has the focus; menu shortcuts wait
// while one is open; Tab stays inside Preferences, and nothing behind it answers Return (ACT-F08). Every
// code card applies to its reply's lesson, and a reply that fails while you're away from its course leaves
// a note with Retry (Ashley's decisions). A lesson that opens while Reset Lesson asks loses nothing (FR01).
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;

  // A fake tutor: lesson introductions are answered at once; other messages wait for reply(). With
  // failNext, the next message fails to start, before tutor.send has answered.
  const sends = [];
  const held = [];
  let runs = 0;
  let failNext = false;
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd === 'run.start') runs++;
    if (cmd !== 'tutor.send') return real(cmd, args);
    sends.push(args.prompt);
    if (failNext) {
      failNext = false;
      ACT.native.receive({ kind: 'tutor.error', id: args.id, message: "Couldn't start Claude Code" });
      return Promise.resolve(true);
    }
    if (/for the first time/.test(args.prompt))
      setTimeout(
        () => ACT.native.receive({ kind: 'tutor.done', id: args.id, text: 'Hello!', model: 'claude-opus-5-5' }),
        100,
      );
    else held.push(args.id);
    return Promise.resolve(true);
  })(ACT.native.call);
  const reply = (text) => {
    if (held.length !== 1) log(`FAIL a test reply expected one waiting request, found ${held.length}`);
    ACT.native.receive({ kind: 'tutor.done', id: held.shift(), text, model: 'claude-opus-5-5' });
  };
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
  // beforeStart: runs on the character screen, just before the course opens.
  const openCourse = async (beforeStart) => {
    await until(() => document.querySelector('.hm-course[data-track="c"]'));
    document.querySelector('.hm-course[data-track="c"]').click();
    await until(() => document.body.classList.contains('at-select'));
    await wait(300);
    document.querySelector('.sel-dot[data-kind="none"]').click();
    if (beforeStart) beforeStart();
    document.querySelector('.sel-start').click();
    await until(() => document.body.classList.contains('in-track'));
  };
  const goHome = async () => {
    await ACT.app.showHome();
    await until(() => document.body.classList.contains('at-home'));
  };
  const chatOnDisk = async () =>
    (await ACT.store.readJSON('tracks/c/chat.json', [])).map((m) => m.text || '').join('\n');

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
  //    (ACT-F05). Lesson 3's folder answers slowly; what you type meanwhile is lesson 1's (LB07).
  const list = ACT.store.list;
  ACT.store.list = async (path) => {
    if (path.endsWith('/c-03')) await wait(600);
    return list(path);
  };
  ACT.app.switchLesson('c-03');
  await wait(50);
  setCode('// TYPED_DURING_THE_LOAD\n');
  await wait(100);
  await ACT.app.switchLesson('c-04');
  await wait(800);
  ACT.store.list = list;
  check('the second switch wins', ACT.app.currentLessonId() === 'c-04', ACT.app.currentLessonId());
  const c3 = await disk('c-03');
  check(
    'what you typed during the load is not saved into lesson 3',
    !c3 || !/FIX_FOR_LESSON_1|TYPED_DURING_THE_LOAD/.test(c3),
    c3,
  );
  check(
    'it is saved into lesson 1, where you typed it',
    (await disk('c-01')) === '// TYPED_DURING_THE_LOAD\n',
    await disk('c-01'),
  );
  check("the editor holds lesson 4's file", editorCode() === (await disk('c-04')), editorCode());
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

  // 7. A web lookup while you're at the course list still makes the reply's code wait for a click when
  //    you come back before it finishes (B03, LB01).
  ACT.chat.send('Look it up');
  await wait(200);
  await goHome();
  ACT.native.receive({ kind: 'tutor.tool', id: held[0], name: 'WebSearch', detail: 'sgdk sprites' });
  await openCourse();
  await until(() => ACT.app.currentLessonId() === 'c-04');
  await wait(300);
  const runsWeb = runs;
  reply(code('// FROM_THE_WEB'));
  await wait(500);
  await idle();
  await wait(300);
  check(
    'after a web lookup in the background, the code waits for a click',
    !/FROM_THE_WEB/.test(editorCode()) &&
      /FROM_THE_WEB/.test(last().textContent) &&
      last().querySelector('[data-do="apply"]'),
    `${editorCode()} | ${last().innerText}`,
  );
  check('and nothing runs', runs === runsWeb, `${runs - runsWeb} runs`);

  // 8. A reply that finishes just as you go to the course list is saved into its course (LB04). Its
  //    course's progress file is slow to write, so you leave while it's being finished.
  ACT.chat.send('Quick question');
  await wait(200);
  const writeJSON = ACT.store.writeJSON;
  ACT.store.writeJSON = async (path, obj) => {
    if (path === 'tracks/c/state.json') await wait(300);
    return writeJSON(path, obj);
  };
  reply(code('// AS_YOU_LEFT'));
  await goHome();
  await wait(600);
  ACT.store.writeJSON = writeJSON;
  await ACT.chat.flushAway();
  check('a reply that finishes as you leave is kept', /AS_YOU_LEFT/.test(await chatOnDisk()), 'not in chat.json');

  // 9. A reply that finishes while you're opening its course shows in the chat and stays there (LB03).
  //    The chat file is read just before the reply's background save writes it.
  await openCourse();
  await until(() => ACT.app.currentLessonId() === 'c-04');
  await idle();
  ACT.chat.send('One more');
  await wait(200);
  await goHome();
  const readJSON = ACT.store.readJSON;
  await openCourse(() => {
    let armed = true;
    ACT.store.readJSON = async (path, fallback) => {
      if (!armed || path !== 'tracks/c/chat.json') return readJSON(path, fallback);
      armed = false;
      const before = await readJSON(path, fallback);
      reply(`${code('// DURING_OPEN')}\n\n<act:complete id="c-05"/>`);
      await wait(300);
      return before;
    };
  });
  await until(() => ACT.app.currentLessonId() === 'c-04');
  ACT.store.readJSON = readJSON;
  await wait(500);
  check(
    'a reply that finished as the course opened shows in the chat',
    /DURING_OPEN/.test(last().textContent),
    last().innerText,
  );
  ACT.chat.note('Saving the chat again');
  await ACT.app.flush();
  check('and the next chat save keeps it', /DURING_OPEN/.test(await chatOnDisk()), 'gone from chat.json');
  check(
    'its "lesson finished" mark is kept',
    !!ACT.app.trackState().done['c-05'] && !!(await readJSON('tracks/c/state.json', {})).done?.['c-05'],
    JSON.stringify(ACT.app.trackState().done),
  );

  // 10. A tutor lesson switch that doesn't happen (no such lesson) leaves the open lesson's code alone:
  //     the code after it waits as a suggestion (LB05).
  const c4now = editorCode();
  ACT.chat.send('Next lesson please');
  await wait(200);
  reply('On we go! <act:lesson id="c-99"/>\n\n```c file=main.c apply=auto\n// LESSON_99_STARTER\n```');
  await wait(500);
  await idle();
  await wait(300);
  check(
    "a lesson switch that didn't happen leaves the open lesson alone",
    editorCode() === c4now && !/LESSON_99/.test(await disk('c-04')),
    editorCode(),
  );
  check('its code waits as a suggestion', !!last().querySelector('[data-do="apply"]'), last().innerText);

  // 11. The tutor's Main.c is the lesson's main.c, never a second file saved over it (LB06).
  ACT.chat.send('Case test');
  await wait(200);
  reply('Here:\n\n```c file=Main.c\n// CASE_TEST\n```');
  await wait(500);
  await idle();
  await wait(300);
  check(
    "Main.c doesn't open as a second file or replace main.c by itself",
    !ACT.editor.files.includes('Main.c') && !/CASE_TEST/.test(editorCode()),
    `${ACT.editor.files.join(', ')}: ${editorCode()}`,
  );
  last().querySelector('[data-do="apply"]')?.click();
  await wait(300);
  await ACT.app.flush();
  check(
    'Apply puts it into main.c',
    /CASE_TEST/.test(editorCode()) && /CASE_TEST/.test(await disk('c-04')) && !ACT.editor.files.includes('Main.c'),
    `${ACT.editor.files.join(', ')}: ${editorCode()}`,
  );
  ACT.app.newFile();
  await until(() => document.querySelector('.ui-dialog .ui-input'), 3000);
  document.querySelector('.ui-dialog .ui-input').value = 'MAIN.C';
  document.querySelector('.ui-dialog [data-v="ok"]').click();
  await until(() => /already exists/.test(document.querySelector('.ui-dialog')?.innerText || ''), 3000);
  const dlg = document.querySelector('.ui-dialog')?.innerText || '';
  check('New File refuses MAIN.C', /main\.c already exists/.test(dlg), dlg || 'no dialog');
  document.querySelector('.ui-dialog [data-v="ok"]')?.click();
  await wait(300);

  // 12. A reply picked up again shows what the tutor had already written (LB13).
  ACT.chat.send('Tell me more');
  await wait(200);
  ACT.native.receive({ kind: 'tutor.delta', id: held[0], text: 'PARTIAL_SO_FAR and' });
  await goHome();
  await openCourse();
  await until(() => ACT.app.currentLessonId() === 'c-04');
  await wait(300);
  const chatText = () => document.querySelector('#chat .chat-list').innerText;
  check('a reply picked up again shows what it had written', /PARTIAL_SO_FAR/.test(chatText()), chatText().slice(-300));
  reply('PARTIAL_SO_FAR and done.');
  await idle();

  // 13. Saving everything (as quitting does) waits for a reply that finished in the background to be
  //     saved into its course's chat (LB12). That chat is slow to write.
  ACT.chat.send('Background save');
  await wait(200);
  await goHome();
  const fastJSON = ACT.store.writeJSON;
  ACT.store.writeJSON = async (path, obj) => {
    if (path === 'tracks/c/chat.json') await wait(500);
    return fastJSON(path, obj);
  };
  reply('SAVED_BEFORE_QUIT');
  await wait(50);
  await ACT.app.flush();
  ACT.store.writeJSON = fastJSON;
  check('saving everything waits for background replies', /SAVED_BEFORE_QUIT/.test(await chatOnDisk()), 'not saved');
  await openCourse();
  await until(() => ACT.app.currentLessonId() === 'c-04');
  await idle();
  await wait(300);

  // 14. The tutor's run builds the reply's lesson only: if you switch lessons while its code is being
  //     saved, nothing runs (LB08). Lesson 4's files are slow to write, and lesson 5's list to load.
  ACT.chat.send('Run it');
  await wait(200);
  const fastWrite = ACT.store.write;
  ACT.store.write = async (path, text) => {
    if (path.includes('/c-04/')) await wait(400);
    return fastWrite(path, text);
  };
  const fastList = ACT.store.list;
  ACT.store.list = async (path) => {
    if (path.endsWith('/c-05')) await wait(150);
    return fastList(path);
  };
  const runsSwitch = runs;
  const switching = ACT.app.switchLesson('c-05');
  reply(code('// RUN_ME'));
  await switching;
  await wait(800);
  ACT.store.write = fastWrite;
  ACT.store.list = fastList;
  await idle();
  await wait(300);
  check("the tutor's run doesn't run the lesson you switched to", runs === runsSwitch, `${runs - runsSwitch} runs`);
  const runCard = [...document.querySelectorAll('.msg.tutor')].find((m) => /RUN_ME/.test(m.textContent));
  check('its chip says it did not run', runCard && /Not run/.test(runCard.textContent), runCard?.innerText);
  check('its code went into lesson 4', /RUN_ME/.test(await disk('c-04')), await disk('c-04'));

  // 15. A detour suggested by a reply asked in lesson 5 goes after lesson 5, though you've moved on (LB09).
  ACT.chat.send('I need more practice');
  await wait(200);
  await ACT.app.switchLesson('c-04');
  reply('Let us practice. <act:add-lesson title="Loop drills" goals="loops"/>');
  await wait(500);
  await idle();
  const detour = ACT.app.trackState().added.find((a) => a.title === 'Loop drills');
  check('the detour goes after the lesson it was asked in', detour?.after === 'c-05', JSON.stringify(detour));

  // 16. A request that fails before send() has finished still lets what waits for the tutor go (LB11).
  failNext = true;
  let freed = false;
  const failing = ACT.chat.send('FAIL_FAST');
  ACT.chat.whenFree(() => {
    freed = true;
  });
  await failing;
  await wait(200);
  check('what waited for the tutor goes after a failed request', freed, 'still waiting');
  //     Retry is claimed like a send: with the skill level changed since, it saves first, and a send
  //     meanwhile is refused.
  await ACT.app.saveSettings({ skill: 'intermediate' });
  const sendsRetry = sends.length;
  document.querySelector('.msg.error [data-do="retry"]').click();
  const sneaked = await ACT.chat.send('Sneaking in');
  await wait(300);
  check(
    'a send while Retry gets ready is refused',
    !sneaked && sends.length === sendsRetry + 1,
    `send returned ${sneaked}, ${sends.length - sendsRetry} requests`,
  );
  reply('Retried.');
  await idle();
  await ACT.app.saveSettings({ skill: 'beginner' });

  // 17. Return answers only the newest dialog, and a menu shortcut opens nothing on top of one (ACT-F08).
  const answers = [];
  const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  const dialogs = () => [...document.querySelectorAll('.ui-dialog')].map((d) => d.innerText.trim()).join(' | ');
  ACT.ui.confirm('FIRST_DIALOG').then((v) => answers.push(`first ${v}`));
  ACT.ui.confirm('SECOND_DIALOG').then((v) => answers.push(`second ${v}`));
  await wait(50);
  key('Enter');
  await wait(50);
  check(
    'one Return answers only the newest dialog',
    answers.join() === 'second true' && /FIRST_DIALOG/.test(dialogs()),
    `${answers.join()}; open: ${dialogs()}`,
  );
  ACT.native.receive({ kind: 'menu', action: 'new-file' });
  await wait(200);
  check(
    'a menu shortcut opens nothing on top of a dialog',
    document.querySelectorAll('.ui-dialog').length === 1,
    dialogs(),
  );
  key('Escape');
  await wait(50);
  check('Escape then answers the first one', answers.join() === 'second true,first false', answers.join());

  // 18. Tab to Cancel, then Return, cancels, even when OK is the default. Tab stays inside Preferences, and
  //     Return on a lesson behind it does nothing (ACT-F08, F12).
  const tab = (shiftKey) =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true }));
  let deleted = null;
  ACT.ui.confirm('DELETE_IT', { ok: 'Delete', danger: true }).then((v) => {
    deleted = v;
  });
  await wait(50);
  tab(false);
  check(
    'Tab moves from Delete to Cancel',
    document.activeElement?.dataset.v === 'cancel',
    document.activeElement?.outerHTML,
  );
  key('Enter');
  await wait(50);
  check('and Return then cancels', deleted === false, String(deleted));
  ACT.prefs.show();
  await until(() => !document.getElementById('prefs').hidden, 3000, 'Preferences');
  await wait(100);
  for (let i = 0; i < 40; i++) tab(true);
  check(
    'Shift+Tab stays inside Preferences',
    document.getElementById('prefs').contains(document.activeElement),
    document.activeElement?.outerHTML?.slice(0, 120),
  );
  const here = ACT.app.currentLessonId();
  document
    .querySelector(`.ltab:not([data-id="${here}"])`)
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await wait(300);
  check(
    'Return on a lesson behind Preferences does nothing',
    ACT.app.currentLessonId() === here,
    ACT.app.currentLessonId(),
  );
  key('Escape');
  await until(() => document.getElementById('prefs').hidden, 3000, 'Preferences closing');

  // 19. Every code card applies to its reply's lesson, not only one that arrived late (Ashley's decision):
  //     a suggestion made in one lesson, applied from another, goes back to its own.
  await idle();
  const home = ACT.app.currentLessonId();
  const elsewhere = home === 'c-02' ? 'c-03' : 'c-02';
  ACT.chat.send('Suggest something');
  await wait(200);
  reply('Try:\n\n```c file=main.c apply=suggest\n// SUGGESTED_HERE\n```');
  await idle();
  await wait(300);
  const suggestion = last();
  check(
    'a card for the open lesson names no lesson',
    !suggestion.querySelector('.cc-for:not([hidden])'),
    suggestion.innerText,
  );
  await ACT.app.switchLesson(elsewhere);
  await idle();
  setCode('// ELSEWHERE_WORK\n');
  await ACT.app.flush();
  check(
    'from another lesson, the card says which lesson it is for',
    /for Lesson/.test(suggestion.querySelector('.cc-for:not([hidden])')?.textContent || ''),
    suggestion.innerText,
  );
  suggestion.querySelector('[data-do="apply"]').click();
  await until(() => ACT.app.currentLessonId() === home, 5000);
  await wait(300);
  check(
    'its Apply goes back to its lesson and puts the code there',
    ACT.app.currentLessonId() === home && /SUGGESTED_HERE/.test(editorCode()),
    `${ACT.app.currentLessonId()}: ${editorCode()}`,
  );
  await ACT.app.flush();
  check('the other lesson is untouched', (await disk(elsewhere)) === '// ELSEWHERE_WORK\n', await disk(elsewhere));

  // 20. A reply that fails while you're away from its course: the course's chat says so, with Retry, and
  //     Retry asks again once you're back (Ashley's decision; it used to vanish).
  await idle();
  ACT.chat.send('Will this arrive?');
  await wait(200);
  await goHome();
  ACT.native.receive({ kind: 'tutor.error', id: held.shift(), message: 'Network down' });
  await wait(300);
  await ACT.chat.flushAway();
  check(
    "the course's chat on disk says the reply didn't arrive",
    /The tutor's reply didn't arrive\. Network down/.test(await chatOnDisk()),
    (await chatOnDisk()).slice(-200),
  );
  await openCourse();
  await idle();
  const note = [...document.querySelectorAll('.msg.error')].pop();
  check(
    'back in the course, it says so, with Retry',
    /The tutor's reply didn't arrive/.test(note?.innerText || '') && note.querySelector('[data-do="retry"]'),
    note?.innerText,
  );
  const sentBefore = sends.length;
  note?.querySelector('[data-do="retry"]')?.click();
  await until(() => sends.length > sentBefore, 5000);
  check(
    'Retry asks again',
    sends.length === sentBefore + 1 && /Will this arrive\?/.test(sends[sends.length - 1]),
    `${sends.length - sentBefore} requests`,
  );
  reply('It arrived.');
  await idle();

  // 21. A reply that opens another lesson while Reset Lesson asks: nothing is deleted, in either lesson
  //     (review FR01; it used to trash the new lesson's files).
  const resetHome = ACT.app.currentLessonId();
  const resetOther = resetHome === 'c-02' ? 'c-03' : 'c-02';
  setCode('// KEEP_ME\n');
  await ACT.app.flush();
  const otherBefore = await disk(resetOther);
  ACT.app.resetLesson();
  await until(() => document.querySelector('.ui-dialog [data-v="ok"]'), 3000);
  await ACT.app.switchLesson(resetOther, { fromTutor: true });
  await until(() => ACT.app.currentLessonId() === resetOther, 5000);
  document.querySelector('.ui-dialog [data-v="ok"]').click();
  await until(() => /nothing was deleted/.test(document.querySelector('.ui-dialog')?.innerText || ''), 3000);
  check(
    'Reset Lesson says nothing was deleted when another lesson opened meanwhile',
    /nothing was deleted/.test(document.querySelector('.ui-dialog')?.innerText || ''),
    document.querySelector('.ui-dialog')?.innerText,
  );
  document.querySelector('.ui-dialog [data-v="ok"]')?.click();
  await until(() => !document.querySelector('.ui-dialog'), 3000);
  check(
    'and neither lesson lost its files',
    (await disk(resetHome)) === '// KEEP_ME\n' && (await disk(resetOther)) === otherBefore,
    `${await disk(resetHome)} / ${await disk(resetOther)}`,
  );
  log('DONE');
})();
