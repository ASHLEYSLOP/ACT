// Injected when ACT runs with ACT_SELFTEST=<this file>: forwards page errors and logs to the terminal.
(function () {
  const send = (t) => {
    try {
      window.__TAURI__.core.invoke('bridge', { cmd: 'debug.log', args: { text: String(t) } });
    } catch (e) {}
  };
  window.addEventListener('error', (e) =>
    send('ERROR ' + e.message + ' @ ' + (e.filename || '').split('/').pop() + ':' + e.lineno),
  );
  window.addEventListener('unhandledrejection', (e) =>
    send('REJECTION ' + ((e.reason && (e.reason.stack || e.reason.message)) || e.reason)),
  );
  // Anything the content security policy blocks counts as an error, so a test fails if the policy
  // breaks a feature.
  document.addEventListener('securitypolicyviolation', (e) =>
    send(
      `ERROR CSP blocked ${e.effectiveDirective}: ${e.blockedURI || 'inline'} @ ${(e.sourceFile || '').split('/').pop()}:${e.lineNumber}`,
    ),
  );
  const ce = console.error.bind(console),
    cw = console.warn.bind(console),
    cl = console.log.bind(console);
  console.error = (...a) => {
    send('console.error ' + a.map(String).join(' '));
    ce(...a);
  };
  console.warn = (...a) => {
    send('console.warn ' + a.map(String).join(' '));
    cw(...a);
  };
  console.log = (...a) => {
    send('console.log ' + a.map(String).join(' '));
    cl(...a);
  };
  window.ACT_DEBUG = send;

  // What every test script uses (audit ACT-F10). check() logs "TEST PASS name" or "TEST FAIL name: detail";
  // tools/selftest.sh fails on any TEST FAIL. until() waits for fn() to be true and returns whether it
  // was; with a label, running out of time is itself a TEST FAIL.
  const log = (t) => send(`TEST ${t}`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = (name, ok, detail) => log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${detail}`}`);
  const until = async (fn, ms, label) => {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 30000)) {
      if (fn()) return true;
      await wait(100);
    }
    if (label) check(label, false, `not within ${(ms || 30000) / 1000} s`);
    return false;
  };
  window.ACT_TEST = { log, wait, until, check };
})();
