// Self-test (tools/selftest.sh): the tutor's code and runs. A normal reply puts its code in the editor
// and runs it by itself. A reply that looked something up on the web waits for a click on both
// (ACT-B03): the code card keeps its Apply button and the run becomes a "Run it" button. Code for a
// file name with a folder is never put into the open file (ACT-F02).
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

  // A fake tutor: each reply's tool events come first, then the reply itself.
  let next = null;
  let runs = 0;
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd === 'run.start') runs++;
    if (cmd !== 'tutor.send') return real(cmd, args);
    const reply = next;
    setTimeout(() => {
      for (const name of reply.tools) ACT.native.receive({ kind: 'tutor.tool', id: args.id, name, detail: '' });
      ACT.native.receive({ kind: 'tutor.done', id: args.id, text: reply.text, model: 'claude-opus-5-5' });
    }, 100);
    return Promise.resolve(true);
  })(ACT.native.call);
  const ask = async (tools, code) => {
    next = { tools, text: `Here:\n\n\`\`\`c file=main.c apply=auto\n${code}\n\`\`\`\n\n<act:run/>` };
    ACT.chat.send('go');
    await until(() => !ACT.chat.busy);
    await wait(1500);
  };
  const file = () => ACT.editor.getFiles()['main.c'];
  const last = () => [...document.querySelectorAll('.msg.tutor')].pop();

  next = { tools: [], text: 'Hello!' };
  await until(() => document.querySelector('.hm-course[data-track="c"]'));
  document.querySelector('.hm-course[data-track="c"]').click();
  await until(() => document.body.classList.contains('at-select'));
  await wait(300);
  document.querySelector('.sel-dot[data-kind="none"]').click();
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'));
  await until(() => !ACT.chat.busy);
  await wait(500);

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
  last().querySelector('[data-do="run"]')?.click();
  await until(() => runs === 2, 5000);
  await wait(300);
  check('Run it runs the code', runs === 2, `${runs} runs`);
  check('the chip then says it ran', /Ran your code/.test(last().innerText), last().innerText);

  // 4. A file name with a folder never lands in the open file (ACT-F02).
  await until(() => !ACT.output.running, 15000);
  const before = file();
  next = {
    tools: [],
    text: 'Resources:\n\n```text file=res/resources.res apply=auto\nSPRITE spr_player "player.png" 4 4\n```',
  };
  ACT.chat.send('go');
  await until(() => !ACT.chat.busy);
  await wait(1000);
  check('a folder name leaves main.c alone', file() === before, file());
  check(
    'no res/resources.res tab is made',
    !Object.keys(ACT.editor.getFiles()).some((n) => n.includes('/')),
    Object.keys(ACT.editor.getFiles()),
  );
  check(
    'the card says why',
    !last().querySelector('[data-do="apply"]') && /lessons don't have folders/.test(last().innerText),
    last().innerText,
  );
  log('DONE');
})();
