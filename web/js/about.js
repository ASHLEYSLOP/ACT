// ACT > About Ashley's Code Tutor: the app icon you picked, the version, who made it, and credits.
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);
  let root = null;

  async function show() {
    root = document.getElementById('about');
    const full = await ACT.native.call('app.version').catch(() => '');
    const short = String(full).replace(/\.0$/, ''); // "0.10.0" -> "0.10"
    root.innerHTML = `
      <div class="ab-card" role="dialog" aria-modal="true" aria-label="About ${esc(ACT.app.APP_NAME)}">
        <div class="ab-icon"></div>
        <div class="ab-name">${esc(ACT.app.APP_NAME)}</div>
        <div class="ab-short">ACT</div>
        <div class="ab-version">${short ? `Version ${esc(short)}` : ''}</div>
        <div class="ab-made">Vibe-coded by Ashley Rojas with Claude.</div>
        <div class="ab-what">Learn to program from your first line of C to Sega Genesis homebrew,
          with a tutor that writes, highlights and runs code alongside you.</div>
        <div class="ab-credits">
          <div>Code editor: Monaco Editor (MIT) · Markdown: marked (MIT) · Pixel font: DotGothic16 (SIL OFL)</div>
          <div>Maya Fey sprites ripped by Shada · Sound effects from <i>Phoenix Wright: Ace Attorney</i> via The Sounds Resource</div>
          <div>Ace Attorney characters and sounds © Capcom, used here for personal, non-commercial learning.</div>
        </div>
        <button class="ab-ok">OK</button>
      </div>`;
    // The icon you picked in Preferences (or the one ACT ships with).
    root
      .querySelector('.ab-icon')
      .appendChild(ACT.appIcon.picture(ACT.appIcon.find(ACT.app.settings().appearance.icon)));
    root.querySelector('.ab-ok').addEventListener('click', hide);
    root.onmousedown = (e) => {
      if (e.target === root) hide();
    };
    root.hidden = false;
    document.addEventListener('keydown', onKey, true);
    root.querySelector('.ab-ok').focus();
  }

  function hide() {
    if (!root) return;
    root.hidden = true;
    document.removeEventListener('keydown', onKey, true);
  }

  function onKey(e) {
    if (e.key === 'Escape' || e.key === 'Enter') {
      e.preventDefault();
      hide();
    }
  }

  ACT.about = { show };
})((window.ACT = window.ACT || {}));
