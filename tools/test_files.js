// Self-test (SEED=tools/fixtures/files tools/selftest.sh tools/test_files.js): ACT never loses a file
// it couldn't read, and says when something can't be read or saved (audit ACT-B04 and ACT-B06).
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

  // A quiet fake tutor, and a record of every file ACT writes.
  const writes = [];
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd !== 'tutor.send') return real(cmd, args);
    setTimeout(
      () => ACT.native.receive({ kind: 'tutor.done', id: args.id, text: 'Hi!', model: 'claude-opus-5-5' }),
      100,
    );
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
    /Not opened: tiles\.chr/.test(document.querySelector('#chat').innerText),
    '',
  );

  // 3. Leaving a lesson writes only what changed, and tiles.chr survives (B04).
  writes.length = 0;
  await ACT.app.switchLesson('c-02');
  await ACT.app.switchLesson('c-01');
  check('unchanged files are not written', !writes.some((p) => p.includes('/c-01/')), writes.join(', '));
  const chr = await ACT.native.call('store.read', { path: 'tracks/c/lessons/c-01/tiles.chr' }).then(
    () => 'read as text',
    (e) => e.message,
  );
  check('tiles.chr is untouched', chr === 'not UTF-8 text', chr);
  window.monaco.editor
    .getModels()
    .find((m) => /main\.c/.test(m.uri.path))
    .setValue('int main(void) { return 7; }\n');
  await ACT.app.flush();
  check('a changed file is written', writes.includes('tracks/c/lessons/c-01/main.c'), writes.join(', '));

  // 4. A save that fails shows in the status bar (B06).
  await ACT.app.showHome();
  await open('nes');
  await ACT.app.flush();
  await wait(300);
  const status = document.querySelector('#status-save');
  check(
    'a failed save shows in the status bar',
    status && !status.hidden && /main\.s/.test(status.textContent),
    status ? `hidden=${status.hidden} "${status.textContent}"` : 'no #status-save',
  );
  log('DONE');
})();
