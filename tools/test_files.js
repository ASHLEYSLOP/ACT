// Self-test (SEED=tools/fixtures/files tools/selftest.sh tools/test_files.js): ACT never loses a file
// it couldn't read, and says when something can't be read or saved (audit ACT-B04 and ACT-B06, review R1).
// When a save fails, it asks before you leave the lesson or quit (review R2). Opening a lesson never
// rewrites it (review R8). A chat that isn't UTF-8 is kept byte for byte, and one that can't be copied
// isn't saved over (review R4, LB10). A lesson folder that can't be listed isn't an empty lesson, and a
// chat that can't be saved shows in the status bar (audit ACT-F09).
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;

  // A fake tutor that answers `answer`, a copy of the damaged m68k chat that fails like a full disk, and
  // a record of every file ACT writes.
  const writes = [];
  let answer = 'Hi!';
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd === 'store.keepBad' && args.path === 'tracks/m68k/chat.json')
      return Promise.reject(new Error('No space left on device'));
    if (cmd !== 'tutor.send') return real(cmd, args);
    const text = answer;
    setTimeout(() => ACT.native.receive({ kind: 'tutor.done', id: args.id, text, model: 'claude-opus-5-5' }), 100);
    return Promise.resolve(true);
  })(ACT.native.call);
  const realWrite = ACT.store.write;
  ACT.store.write = (path, text) => {
    writes.push(path);
    return realWrite(path, text);
  };
  const open = async (track) => {
    await until(() => document.body.classList.contains('at-home') && document.querySelector(`[data-track="${track}"]`));
    document.querySelector(`.hm-course[data-track="${track}"]`).click();
    await until(() => document.body.classList.contains('at-select'));
    await wait(300);
    document.querySelector('.sel-dot[data-kind="none"]').click();
    document.querySelector('.sel-start').click();
    await until(() => document.body.classList.contains('in-track'));
    await until(() => !ACT.chat.busy);
    await wait(500);
  };

  // 1. A damaged progress file is set aside, and ACT says so (B06).
  await until(() => document.querySelector('.hm-course'));
  const dialog = await until(() => document.querySelector('.ui-dialog'), 5000);
  const text = dialog ? document.querySelector('.ui-dialog').innerText : '';
  check('damaged state.json is reported', /tracks\/cpp\/state\.json/.test(text), text || 'no dialog');
  document.querySelector('.ui-dialog [data-v="ok"]')?.click();
  const cppFiles = await ACT.store.list('tracks/cpp');
  check(
    'damaged state.json is kept aside',
    cppFiles.some((n) => /^state\.json\.bad-/.test(n)),
    cppFiles.join(', '),
  );

  // 2. A file that isn't text isn't opened, and the chat says so (B04).
  await open('c');
  check('tiles.chr is not opened', !ACT.editor.files.includes('tiles.chr'), ACT.editor.files.join(', '));
  check(
    'the chat says tiles.chr was not opened',
    /Not opened: .*tiles\.chr/.test(document.querySelector('#chat').innerText),
    '',
  );
  // ...in one note for every such file (review FR10), and the build folder out/ isn't listed at all.
  const skipNotes = [...document.querySelectorAll('#chat .msg.note')].filter((n) => /Not opened/.test(n.innerText));
  check(
    'one note names every file that was not opened',
    skipNotes.length === 1 && /palette\.pal/.test(skipNotes[0].innerText) && /tiles\.chr/.test(skipNotes[0].innerText),
    skipNotes.map((n) => n.innerText).join(' | '),
  );
  check(
    "the lesson's out/ folder is left to build tools",
    !ACT.editor.files.some((n) => n.startsWith('out/')) && !/out\//.test(skipNotes[0]?.innerText || ''),
    ACT.editor.files.join(', '),
  );

  // 3. Leaving a lesson writes only what changed, and tiles.chr survives (B04). util.h starts with a
  //    byte-order mark and mixes Windows and Mac line endings, which the editor evens out; it isn't
  //    rewritten either (R8).
  writes.length = 0;
  await ACT.app.switchLesson('c-02');
  await ACT.app.switchLesson('c-01');
  check('unchanged files are not written', !writes.some((p) => p.includes('/c-01/')), writes.join(', '));
  // What ACT finds reading a file straight from disk: still not UTF-8 means nothing wrote over it.
  const raw = (path) =>
    ACT.native.call('store.read', { path }).then(
      () => 'read as text',
      (e) => e.message,
    );
  const chr = await raw('tracks/c/lessons/c-01/tiles.chr');
  check('tiles.chr is untouched', chr === 'not UTF-8 text', chr);
  const util = await ACT.store.read('tracks/c/lessons/c-01/util.h');
  check(
    'util.h keeps its byte-order mark and line endings',
    util === '\uFEFF// Shared helpers\r\n#define TWICE(x) ((x) * 2)\r\nint helper(void);\n',
    JSON.stringify(util),
  );
  window.monaco.editor
    .getModels()
    .find((m) => /main\.c/.test(m.uri.path))
    .setValue('int main(void) { return 7; }\n');
  await ACT.app.flush();
  check('a changed file is written', writes.includes('tracks/c/lessons/c-01/main.c'), writes.join(', '));

  // 4. A lesson whose only file, main.c, isn't UTF-8 (R1): no empty main.c takes its place, and
  //    neither New File nor the tutor can write over it.
  await ACT.app.switchLesson('c-03');
  await wait(300);
  check('the Windows-1252 main.c is not opened', !ACT.editor.files.includes('main.c'), ACT.editor.files.join(', '));
  check(
    'the chat says main.c was not opened',
    /Not opened: main\.c/.test(document.querySelector('#chat').innerText),
    '',
  );
  const dialogText = () => document.querySelector('.ui-dialog')?.innerText || '';
  ACT.app.newFile();
  await until(() => document.querySelector('.ui-dialog .ui-input'), 3000);
  document.querySelector('.ui-dialog .ui-input').value = 'main.c';
  document.querySelector('.ui-dialog [data-v="ok"]').click();
  await until(() => /already in this lesson/.test(dialogText()), 3000);
  check('New File refuses main.c', /already in this lesson/.test(dialogText()), dialogText() || 'no dialog');
  document.querySelector('.ui-dialog [data-v="ok"]')?.click();
  answer = 'Here:\n\n```c file=main.c apply=auto\nint main(void) { return 1; }\n```';
  await ACT.chat.send('Fix my code');
  await until(() => !ACT.chat.busy && !ACT.chat.typing);
  await wait(300);
  answer = 'Hi!';
  const card = [...document.querySelectorAll('.msg.tutor .codecard')].pop();
  check(
    "the tutor's main.c is refused, and its card says why",
    card && /isn't text ACT can open/.test(card.innerText) && !card.querySelector('[data-do="apply"]'),
    card ? card.innerText : 'no card',
  );
  check('still no main.c tab', !ACT.editor.files.includes('main.c'), ACT.editor.files.join(', '));
  await ACT.app.switchLesson('c-01');
  await ACT.app.flush();
  const c3 = await raw('tracks/c/lessons/c-03/main.c');
  check('the Windows-1252 main.c is untouched', c3 === 'not UTF-8 text', c3);

  // 5. A save that fails shows in the status bar (B06), and ACT asks before you leave the lesson or quit,
  //    so the changes aren't lost (R2).
  await ACT.app.showHome();
  await wait(500);
  check('the damaged state.json is reported once', !document.querySelector('.ui-dialog'), dialogText());
  check(
    'and copied once',
    (await ACT.store.list('tracks/cpp')).filter((n) => /^state\.json\.bad-/.test(n)).length === 1,
    (await ACT.store.list('tracks/cpp')).join(', '),
  );
  await open('nes');
  await ACT.app.flush();
  await wait(300);
  const status = document.querySelector('#status-save');
  check(
    'a failed save shows in the status bar',
    status && !status.hidden && /main\.s/.test(status.textContent),
    status ? `hidden=${status.hidden} "${status.textContent}"` : 'no #status-save',
  );
  window.monaco.editor
    .getModels()
    .find((m) => /main\.s$/.test(m.uri.path))
    .setValue('; NES_WORK\n');
  let leaving = ACT.app.switchLesson('nes-02');
  await until(() => document.querySelector('.ui-dialog'), 5000);
  check(
    'leaving a lesson that could not be saved asks first',
    /Couldn't save main\.s/.test(dialogText()) && /Leave Without Saving/.test(dialogText()),
    dialogText() || 'no dialog',
  );
  check(
    'Stay Here has the focus, so Return keeps the changes',
    document.activeElement?.dataset.v === 'cancel',
    document.activeElement?.outerHTML,
  );
  document.querySelector('.ui-dialog [data-v="cancel"]')?.click();
  await leaving;
  check(
    'Stay Here keeps the lesson and its changes',
    ACT.app.currentLessonId() === 'nes-01' && /NES_WORK/.test(ACT.editor.getFiles()['main.s']),
    `${ACT.app.currentLessonId()}: ${ACT.editor.getFiles()['main.s']}`,
  );

  // A quit like the Dock's (tools/selftest.sh sends it): ACT waits for your answer past its 2-second
  // safety timeout (if it didn't, ACT would quit and this test wouldn't finish).
  log('QUIT');
  const asked = await until(() => document.querySelector('.ui-dialog'), 8000);
  await wait(3000);
  check(
    'quitting with unsaved changes waits for your answer',
    asked && /Couldn't save main\.s/.test(dialogText()),
    asked ? 'the question went away' : 'no question',
  );
  document.querySelector('.ui-dialog [data-v="cancel"]')?.click();
  await wait(500);
  log('QUIT');
  const again = await until(() => document.querySelector('.ui-dialog'), 8000);
  check('after Stay Here, quitting again asks again', again, 'no question');
  document.querySelector('.ui-dialog [data-v="cancel"]')?.click();
  await wait(500);

  leaving = ACT.app.switchLesson('nes-02');
  await until(() => document.querySelector('.ui-dialog'), 5000);
  document.querySelector('.ui-dialog [data-v="ok"]')?.click();
  await leaving;
  check('Leave Without Saving leaves', ACT.app.currentLessonId() === 'nes-02', ACT.app.currentLessonId());

  // 6. sgdk's chat.json isn't UTF-8 (Latin-1): ACT copies it byte for byte before starting the chat
  //    fresh (R4). m68k's is the same, but its copy fails: ACT says so and doesn't save over it (LB10).
  await ACT.app.showHome();
  await open('sgdk');
  check(
    "a chat that isn't UTF-8 is reported, with its copy",
    /tracks\/sgdk\/chat\.json \(not UTF-8 text\).*copied to tracks\/sgdk\/chat\.json\.bad-/.test(dialogText()),
    dialogText() || 'no dialog',
  );
  document.querySelector('.ui-dialog [data-v="ok"]')?.click();
  const sgdk = (await ACT.store.list('tracks/sgdk')).filter((n) => /^chat\.json\.bad-/.test(n));
  check(
    'the copy is byte for byte',
    sgdk.length === 1 && (await raw(`tracks/sgdk/${sgdk[0]}`)) === 'not UTF-8 text',
    sgdk.join(', ') || 'no copy',
  );
  await ACT.app.showHome();
  await open('m68k');
  check(
    'a chat that could not be copied is reported',
    /tracks\/m68k\/chat\.json.*couldn't keep a copy of it \(No space left on device\)/.test(dialogText()),
    dialogText() || 'no dialog',
  );
  document.querySelector('.ui-dialog [data-v="ok"]')?.click();
  ACT.chat.note('A note that would save the chat');
  await ACT.app.flush();
  const m68k = await raw('tracks/m68k/chat.json');
  check('and it is not saved over', m68k === 'not UTF-8 text', m68k);

  // 7. nes-03 is a file where the lesson's folder should be: it can't be listed, and that isn't an empty
  //    lesson. ACT says so, and makes no main.s to save (ACT-F09).
  await ACT.app.showHome();
  await open('nes');
  writes.length = 0;
  await ACT.app.switchLesson('nes-03');
  await ACT.app.flush();
  const chatText = document.getElementById('chat').innerText;
  check(
    "a lesson folder that can't be listed is reported",
    ACT.app.currentLessonId() === 'nes-03' && /Couldn't open this lesson's folder/.test(chatText),
    `${ACT.app.currentLessonId()}: ${chatText.slice(-200)}`,
  );
  check(
    'and nothing is made or saved in its place',
    !Object.keys(ACT.editor.getFiles()).length && !writes.some((p) => p.includes('/nes-03')),
    `files: ${Object.keys(ACT.editor.getFiles())}; writes: ${writes.join(', ')}`,
  );
  check(
    "no tabs are left from the last lesson (their × would delete this lesson's files)",
    !document.querySelectorAll('#tabs .tab').length,
    document.getElementById('tabs').innerText,
  );
  check(
    "and no file can be put there, since ACT can't tell what the folder holds",
    /couldn't be read/.test(ACT.app.fileProblem('player.h') || ''),
    ACT.app.fileProblem('player.h'),
  );

  // 8. A chat save that fails shows in the status bar like a lesson's, until the chat saves (ACT-F09).
  const realWriteJSON = ACT.store.writeJSON;
  ACT.store.writeJSON = (path, obj) =>
    path === 'tracks/nes/chat.json' ? Promise.reject(new Error('Disk full')) : realWriteJSON(path, obj);
  ACT.chat.note('A note that saves the chat');
  await ACT.app.flush();
  check(
    "a chat that couldn't be saved shows in the status bar",
    !status.hidden && /the chat \(Disk full\)/.test(status.textContent),
    `hidden=${status.hidden} "${status.textContent}"`,
  );
  ACT.store.writeJSON = realWriteJSON;
  ACT.chat.note('Another note');
  await ACT.app.flush();
  check('and goes once the chat saves', !/the chat/.test(status.textContent), status.textContent);
  log('DONE');
})();
