// Self-test (tools/selftest.sh): the tutor's code and runs. A normal reply puts its code in the editor
// and runs it by itself. A reply that looked something up on the web waits for a click on both
// (ACT-B03): the code card keeps its Apply button and the run becomes a "Run it" button. Code for a file
// in a folder makes it there; a name that would leave the lesson never lands in the open file (ACT-F02).
// The run chip says when nothing ran, and the model picker isn't relabeled by a reply from a fallback
// model (ACT-B15).
(async () => {
  const { log, wait, until, check } = window.ACT_TEST;

  // A fake tutor: each reply's tool events come first, then the reply itself.
  let next = null;
  let runs = 0;
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd === 'run.start') runs++;
    if (cmd !== 'tutor.send') return real(cmd, args);
    const reply = next;
    setTimeout(() => {
      for (const name of reply.tools) ACT.native.receive({ kind: 'tutor.tool', id: args.id, name, detail: '' });
      const model = reply.model || 'claude-opus-5-5';
      ACT.native.receive({ kind: 'tutor.done', id: args.id, text: reply.text, model });
    }, 100);
    return Promise.resolve(true);
  })(ACT.native.call);
  const ask = async (tools, code, model) => {
    next = { tools, model, text: `Here:\n\n\`\`\`c file=main.c apply=auto\n${code}\n\`\`\`\n\n<act:run/>` };
    ACT.chat.send('go');
    await until(() => !ACT.chat.busy);
    await wait(1500);
  };
  const file = () => ACT.editor.getFiles()['main.c'];
  const last = () => [...document.querySelectorAll('.msg.tutor')].pop();
  const open = async (track) => {
    next = { tools: [], text: 'Hello!' };
    await until(() => document.querySelector(`.hm-course[data-track="${track}"]`));
    document.querySelector(`.hm-course[data-track="${track}"]`).click();
    await until(() => document.body.classList.contains('at-select'));
    await wait(300);
    document.querySelector('.sel-dot[data-kind="none"]').click();
    document.querySelector('.sel-start').click();
    await until(() => document.body.classList.contains('in-track'));
    await until(() => !ACT.chat.busy);
    await wait(500);
  };

  await open('c');

  // 1. No web lookup: the code goes in and runs.
  await ask(['Read'], 'int main(void) { return 1; }');
  check('normal reply puts its code in the editor', file().includes('return 1;'), file());
  check('normal reply runs the code', runs === 1, `${runs} runs`);

  // 2. After a web lookup: nothing changes until a click.
  await until(() => !ACT.output.running, 15000);
  await ask(['WebSearch', 'WebFetch'], 'int main(void) { return 2; }');
  check('web reply leaves the editor alone', file().includes('return 1;'), file());
  check('web reply does not run', runs === 1, `${runs} runs`);
  const apply = last().querySelector('[data-do="apply"]');
  const runIt = last().querySelector('[data-do="run"]');
  check('web reply offers Apply and Run it', apply && runIt && /Run it/.test(runIt.textContent), last().innerText);

  // 3. The clicks do what they say.
  apply?.click();
  await wait(300);
  check('Apply puts the code in', file().includes('return 2;'), file());
  // Return on the chip, as from the keyboard (ACT-F12).
  last()
    .querySelector('[data-do="run"]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => runs === 2, 5000);
  await wait(300);
  check('Return on Run it runs the code', runs === 2, `${runs} runs`);
  check('the chip then says it ran', /Ran your code/.test(last().innerText), last().innerText);

  // 4. Code for a file in a folder makes that file, in its folder. A name that would leave the lesson is
  //    refused, and never lands in the open file instead (ACT-F02).
  await until(() => !ACT.output.running, 15000);
  const before = file();
  next = {
    tools: [],
    text: 'Resources:\n\n```text file=res/resources.res apply=auto\nSPRITE spr_player "player.png" 4 4\n```',
  };
  ACT.chat.send('go');
  await until(() => !ACT.chat.busy);
  await wait(1000);
  await ACT.app.flush();
  const saved = await ACT.store.read(`tracks/c/lessons/${ACT.app.currentLessonId()}/res/resources.res`);
  check('a file in a folder leaves main.c alone', file() === before, file());
  check(
    'and is made and saved in its folder',
    /SPRITE/.test(ACT.editor.getFiles()['res/resources.res']) && /SPRITE/.test(saved || ''),
    `${Object.keys(ACT.editor.getFiles())}; on disk: ${saved}`,
  );
  next = { tools: [], text: 'Here:\n\n```c file=../escape.c apply=auto\nint x;\n```' };
  ACT.chat.send('go');
  await until(() => !ACT.chat.busy);
  await wait(1000);
  check('a name that leaves the lesson leaves main.c alone', file() === before, file());
  check(
    'and makes no file',
    !Object.keys(ACT.editor.getFiles()).some((n) => n.includes('escape')),
    Object.keys(ACT.editor.getFiles()),
  );
  check(
    'the card says why',
    !last().querySelector('[data-do="apply"]') && /ACT can't use that file name/.test(last().innerText),
    last().innerText,
  );

  // 5. A reply from a fallback model doesn't relabel the picker's Opus (ACT-B15).
  const opusLabel = () => document.querySelector('#chat .model-sel option[value="opus"]').textContent;
  const label = opusLabel();
  await ask([], 'int main(void) { return 5; }', 'claude-haiku-4-8');
  check('a fallback model leaves the Opus label alone', opusLabel() === label, `${label} → ${opusLabel()}`);

  // 6. In a course that can't run code yet, the chip says so instead of "Ran your code" (ACT-B15).
  await until(() => !ACT.output.running, 15000);
  await ACT.app.showHome();
  await open('sgdk');
  await ask([], 'int main(void) { return 6; }');
  check(
    "the chip says running isn't available",
    /Running isn't available/.test(last().innerText) && !/Ran your code/.test(last().innerText),
    last().innerText,
  );
  log('DONE');
})();
