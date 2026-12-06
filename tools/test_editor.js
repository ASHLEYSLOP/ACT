// Self-test (tools/selftest.sh): the code editor and the panels under it. Monaco's own worker gives word
// suggestions from the file and outlines invisible characters (audit ACT-F17). A Problems row for a system
// header goes nowhere (ACT-F13). A new lesson opens at its top, not where the last one's main.c was
// (ACT-F15). File tabs, lessons and Problems rows work from the keyboard and have roles for VoiceOver
// (ACT-F12). A lesson with files in folders builds and runs, a lesson's math.h doesn't replace the system's,
// a problem's row opens its file, and a folder left empty by a delete goes (ACT-F02).
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd !== 'tutor.send') return real(cmd, args);
    setTimeout(
      () => ACT.native.receive({ kind: 'tutor.done', id: args.id, text: 'Hi!', model: 'claude-opus-5-5' }),
      100,
    );
    return Promise.resolve(true);
  })(ACT.native.call);
  const model = (name) => window.monaco.editor.getModels().find((m) => m.uri.path.endsWith(`/${name}`));
  const editor = () => window.monaco.editor.getEditors()[0];
  const press = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  const idle = () => until(() => !ACT.chat.busy && !ACT.chat.typing, 10000, 'the tutor is free');

  await until(() => document.querySelector('.hm-course[data-track="c"]'), 30000, 'the course list');
  document.querySelector('.hm-course[data-track="c"]').click();
  await until(() => document.body.classList.contains('at-select'), 10000, 'the tutor select screen');
  await wait(300);
  document.querySelector('.sel-dot[data-kind="none"]').click();
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'), 10000, 'the course opens');
  await idle();

  // 1. Monaco's worker answers: words from the file are suggested, and a non-breaking space is outlined.
  const main = model('main.c');
  main.setValue('int counter = 1;\nint counted = 2;\nint x = 3;\n');
  const ed = editor();
  ed.focus();
  ed.setPosition({ lineNumber: 4, column: 1 });
  ed.trigger('test', 'type', { text: 'cou' });
  ed.trigger('test', 'editor.action.triggerSuggest', {});
  await until(() => document.querySelector('.suggest-widget .monaco-list-row'), 5000);
  const words = [...document.querySelectorAll('.suggest-widget .monaco-list-row')].map((r) => r.innerText);
  check(
    'words from the file are suggested',
    words.some((w) => /counter/.test(w)),
    JSON.stringify(words),
  );
  ed.trigger('test', 'hideSuggestWidget', {});
  await until(() => main.getAllDecorations().some((d) => /unicode-highlight/.test(d.options.className || '')), 3000);
  check(
    'a non-breaking space is outlined',
    main.getAllDecorations().some((d) => /unicode-highlight/.test(d.options.className || '')),
    'no outline',
  );

  // 2. A build with a warning in main.c and a note in stdio.h. The note's row goes nowhere; Return on
  //    main.c's row goes to its line.
  main.setValue('#include <stdio.h>\n\nint main(void) {\n    printf(1);\n    return 0;\n}\n');
  ACT.app.run('build');
  await until(() => document.querySelector('.p-row.p-other'), 30000, 'a Problems row for a system header');
  ed.setPosition({ lineNumber: 2, column: 1 });
  document.querySelector('.p-row.p-other')?.click();
  check(
    "a row for a file that isn't the lesson's leaves the cursor alone",
    ed.getPosition().lineNumber === 2 && ACT.editor.active === 'main.c',
    `${ACT.editor.active} line ${ed.getPosition().lineNumber}`,
  );
  const own = document.querySelector('.p-row:not(.p-other)');
  check('Problems rows are buttons', own?.getAttribute('role') === 'button' && own.tabIndex === 0, own?.outerHTML);
  press(own, 'Enter');
  check('Return on a row for main.c goes to its line', ed.getPosition().lineNumber === 4, ed.getPosition());

  // 3. Lesson 1's main.c is scrolled down to line 180; lesson 2's opens at its top.
  const long = Array.from({ length: 200 }, (_, i) => `// line ${i + 1}`).join('\n');
  main.setValue(long);
  await ACT.store.write('tracks/c/lessons/c-02/main.c', long);
  ed.setPosition({ lineNumber: 180, column: 1 });
  ed.revealLineInCenter(180);
  await ACT.app.switchLesson('c-02');
  await idle();
  check(
    'a new lesson opens at its top',
    ACT.app.currentLessonId() === 'c-02' && editor().getPosition().lineNumber === 1 && editor().getScrollTop() === 0,
    `${ACT.app.currentLessonId()}: line ${editor().getPosition().lineNumber}, scrolled ${editor().getScrollTop()}`,
  );

  // 4. File tabs and lessons, from the keyboard.
  const tab = document.querySelector('#tabs .tab');
  check(
    'file tabs are tabs with a Tab stop',
    tab?.getAttribute('role') === 'tab' && tab.tabIndex === 0 && tab.getAttribute('aria-selected') === 'true',
    tab?.outerHTML,
  );
  press(document.querySelector('.ltab[data-id="c-03"]'), 'Enter');
  await until(() => ACT.app.currentLessonId() === 'c-03', 5000);
  check('Return on a lesson opens it', ACT.app.currentLessonId() === 'c-03', ACT.app.currentLessonId());
  await idle();

  // 5. A lesson with folders builds and runs: main.c includes inc/helper.h, and src/helper.c is built with
  //    it. A warning in src/helper.c is that file's, and its row opens it.
  const term = () => document.querySelector('.term-out').innerText;
  ACT.editor.createFile('inc/helper.h', 'int helper(void);\n');
  // A lesson file named like a system header doesn't replace it (quoted includes only).
  ACT.editor.createFile('math.h', '#error "the lesson\'s math.h was used for <math.h>"\n');
  ACT.editor.createFile(
    'src/helper.c',
    '#include "inc/helper.h"\n\nint helper(void) {\n    int unused;\n    return 42;\n}\n',
  );
  model('main.c').setValue(
    '#include <math.h>\n#include <stdio.h>\n#include "inc/helper.h"\n\nint main(void) {\n    printf("%d\\n", helper());\n    return 0;\n}\n',
  );
  ACT.app.run('run');
  await until(() => /\b42\b/.test(term()), 30000, 'the program prints 42');
  check('a lesson with folders builds and runs', /\b42\b/.test(term()), term());
  const row = [...document.querySelectorAll('.p-row')].find((r) => /src\/helper\.c/.test(r.innerText));
  check("a warning in src/helper.c is that file's", row && !row.classList.contains('p-other'), row?.outerHTML);
  row?.click();
  check(
    'and its row opens it',
    ACT.editor.active === 'src/helper.c' && editor().getPosition().lineNumber === 4,
    `${ACT.editor.active} line ${editor().getPosition().lineNumber}`,
  );
  await until(() => !ACT.output.running, 15000);

  // 6. Deleting the last file in a folder takes the empty folder away, so a file can have its name.
  const deleting = ACT.app.deleteFile('src/helper.c');
  await until(() => document.querySelector('.ui-dialog [data-v="ok"]'), 3000, 'the delete question');
  document.querySelector('.ui-dialog [data-v="ok"]').click();
  await deleting;
  const dir = `tracks/c/lessons/${ACT.app.currentLessonId()}`;
  const wrote = await ACT.store.write(`${dir}/src`, 'x').then(
    () => true,
    (e) => e.message,
  );
  check('a folder left empty by a delete goes', wrote === true, wrote);
  await ACT.store.remove(`${dir}/src`);
  log('DONE');
})();
