// Self-test (SEED=tools/fixtures/sinks tools/selftest.sh tools/test_sinks.js): values from hand-edited
// or damaged files never run as code when ACT puts them into the page (front-end audit §6 Q12). Also
// checks the banner for a Claude Code that is too old for the tutor (Q4), and that the page can't write
// outside settings and courses (ACT-B07).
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
  ACT.native.call = ((real) => (cmd, args) => {
    if (cmd === 'tutor.send') {
      setTimeout(
        () => ACT.native.receive({ kind: 'tutor.done', id: args.id, text: 'Hi!', model: 'claude-opus-5-5' }),
        100,
      );
      return Promise.resolve(true);
    }
    if (cmd === 'claude.status')
      return Promise.resolve({ found: true, version: '2.1.100', minVersion: '2.1.248', tooOld: true, signedIn: true });
    return real(cmd, args);
  })(ACT.native.call);

  await until(() => document.querySelector('.hm-course[data-track="c"]'));
  await wait(300);
  const meta = document.querySelector('.hm-course[data-track="c"] .hm-meta');
  check(
    "the course list's lesson count is a number",
    !document.querySelector('.hm-inner img') && /^\d+ \/ \d+ lessons$/.test(meta.textContent.trim()),
    meta.innerHTML,
  );
  check(
    'an unknown color scheme falls back',
    document.documentElement.dataset.colors === 'vscode',
    document.documentElement.dataset.colors,
  );
  document.querySelector('.hm-course[data-track="c"]').click();
  await until(() => document.body.classList.contains('at-select'));
  await wait(300);
  document.querySelector('.sel-dot[data-kind="none"]').click();
  document.querySelector('.sel-start').click();
  await until(() => document.body.classList.contains('in-track'));
  await until(() => !ACT.chat.busy);
  await wait(500);

  const old = document.querySelector('.msg.tutor .codecard');
  check('the saved message still shows', !!old, document.querySelector('.chat-list').innerText);
  check(
    'its id was replaced',
    !!old && /^[\w-]+$/.test(old.closest('.msg').dataset.mid),
    old?.closest('.msg').dataset.mid,
  );
  const mine = document.querySelector('.msg.user .avatar');
  check(
    'your avatar falls back to your initial',
    mine && !mine.querySelector('img') && mine.textContent === 'U',
    mine?.outerHTML,
  );
  check('the editor uses the default font size', ACT.app.settings().fontSize === 12, ACT.app.settings().fontSize);
  const ids = [...document.querySelectorAll('.chat-list .msg')].map((m) => m.dataset.mid);
  check(
    'every message has its own plain id',
    ids.length === 6 && new Set(ids).size === ids.length && ids.every((id) => /^[\w-]+$/.test(id)),
    ids.join(' '),
  );
  const fake = [...document.querySelectorAll('.msg.tutor')].pop();
  check(
    "a reply can't make its own lesson chip",
    /Lesson 5/.test(fake.textContent) && !fake.querySelector('.chip, [data-do], [data-id]'),
    fake.innerHTML,
  );

  ACT.prefs.show();
  await wait(500);
  check(
    'Preferences shows no picture for a bad avatar',
    !document.querySelector('.pf-avatar img'),
    document.querySelector('.pf-avatar').innerHTML,
  );
  document.querySelector('[data-do="cancel"]').click();

  await ACT.app.checkClaude();
  const banner = document.querySelector('.chat-banner');
  check(
    'an old Claude Code is reported',
    !banner.hidden && /2\.1\.248 or newer \(you have 2\.1\.100\)/.test(banner.textContent),
    banner.textContent,
  );

  // The page reaches only settings.json and the courses, not the tutor's folder (ACT-B07).
  const refused = await ACT.store
    .write('tutor/.claude/settings.json', '{}')
    .then(() => false)
    .catch(() => true);
  check("the page can't write into the tutor's folder", refused, 'written');

  // While the content security policy is on, injected handlers can't run, so this check can't fail;
  // the guard is devlog.js, which reports each blocked handler as an ERROR that fails the test.
  await wait(500);
  check('nothing from the files ran', !window.__xss, `ran from the ${window.__xss}`);
  log('DONE');
})();
