// The tutor select screen ("Select A Tutor"), shown after picking a course. Same PS1/Saturn style as
// the course screen: a carousel with one big card for the highlighted tutor, its neighbors peeking out
// on either side, and that tutor's Special Instructions under it. The first card is "No tutor", then
// each character, then a few "coming soon" cards. ←/→ flip, Return starts, Esc goes back, with Ace
// Attorney's menu sounds.
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);
  const SOON_CARDS = 4; // "coming soon" cards after the real characters
  const CHOSEN_MS = { char: 900, other: 250 }; // from choosing a tutor to the course opening

  let root = null;
  let trackId = null;
  let cards = []; // [{kind: 'none'|'char'|'soon', char}]
  let cursor = 0;
  let instructions = {}; // tutor ('none' or a character id) -> Special Instructions text
  let player = null; // the big card's sprite
  let onDone = null;
  let confirming = false;

  function show(track, current, done) {
    trackId = track;
    onDone = done;
    confirming = false;
    root = document.getElementById('select');
    const chars = ACT.characters.list();
    cards = [{ kind: 'none' }].concat(chars.map((c) => ({ kind: 'char', char: c })));
    for (let i = 0; i < SOON_CARDS; i++) cards.push({ kind: 'soon' });
    instructions = Object.assign({}, ACT.app.settings().characterInstructions || {});
    if (current && current.instructions != null) instructions[current.id || 'none'] = current.instructions;
    // Start on the course's tutor; the first time, on the first character.
    if (current && current.id)
      cursor = Math.max(
        0,
        cards.findIndex((c) => c.char && c.char.id === current.id),
      );
    else cursor = current === undefined && chars.length ? 1 : 0;
    document.body.classList.add('at-select'); // first, so the card has a size to fit the sprite to
    render();
    document.addEventListener('keydown', onKey, true);
  }

  function hide() {
    document.body.classList.remove('at-select');
    document.removeEventListener('keydown', onKey, true);
    if (player) player.stop();
  }

  function render() {
    const track = ACT.ROADMAPS[trackId] || { name: '' };
    root.innerHTML = `
      <div class="sel-wrap">
        <div class="sel-top">
          <button class="sel-back">◀ Courses</button>
          <h1 class="ps-title">Select A Tutor</h1>
          <div class="sel-track">${esc(track.name)}</div>
        </div>
        <div class="sel-stage">
          <button class="ps-box sel-side" data-step="-1"></button>
          <button class="sel-arrow" data-step="-1" aria-label="Previous tutor">${arrow(-1)}</button>
          <div class="ps-box is-lit sel-card">
            <div class="sel-name"></div>
            <div class="sel-style"></div>
            <div class="sel-art"><canvas class="sel-sprite"></canvas><div class="sel-mark"></div></div>
          </div>
          <button class="sel-arrow" data-step="1" aria-label="Next tutor">${arrow(1)}</button>
          <button class="ps-box sel-side" data-step="1"></button>
        </div>
        <div class="sel-dots">${cards.map((c, i) => `<button class="sel-dot" data-i="${i}" data-kind="${c.kind}" aria-label="${esc(title(c))}"></button>`).join('')}</div>
        <div class="sel-blurb"></div>
        <div class="sel-bottom">
          <label class="ps-box sel-instr">
            <span class="sel-gold">Special Instructions</span> <span class="sel-for"></span>
            <textarea id="sel-instr" rows="2" maxlength="600" spellcheck="true"></textarea>
          </label>
          <button class="ps-box sel-start">Start</button>
        </div>
        <div class="sel-hint">←→ Choose · Return Start · Esc Back · ⌘Return starts while typing</div>
      </div>`;
    root.querySelector('.sel-back').addEventListener('click', back);
    root.querySelector('.sel-start').addEventListener('click', confirm);
    root
      .querySelectorAll('[data-step]')
      .forEach((el) => el.addEventListener('click', () => move(cursor + +el.dataset.step)));
    root.querySelectorAll('.sel-dot').forEach((el) => el.addEventListener('click', () => move(+el.dataset.i)));
    const field = root.querySelector('#sel-instr');
    field.addEventListener('input', () => {
      const k = tutorKey(cards[cursor]);
      if (k) instructions[k] = field.value;
    });
    player = new ACT.characters.SpritePlayer(root.querySelector('.sel-sprite'), { view: 'stage' });
    update(0);
  }

  function title(c) {
    return c.kind === 'char' ? c.char.fullName || c.char.name : c.kind === 'none' ? 'No tutor' : 'Coming soon';
  }

  // Which tutor a card's Special Instructions belong to ('none' = the plain tutor; none for "coming soon").
  function tutorKey(c) {
    return c.kind === 'char' ? c.char.id : c.kind === 'none' ? 'none' : null;
  }

  function move(i) {
    if (confirming || i === cursor || i < 0 || i >= cards.length) return;
    const step = Math.sign(i - cursor);
    cursor = i;
    ACT.sound.play('selectblip', { volume: 0.6 });
    update(step);
  }

  // Fills in the cards for the tutor at the cursor. step: which way the carousel just turned (0 = none).
  function update(step) {
    const c = cards[cursor];
    const card = root.querySelector('.sel-card');
    card.querySelector('.sel-name').textContent = title(c);
    card.querySelector('.sel-style').textContent =
      c.kind === 'char' ? c.char.style : c.kind === 'none' ? 'Just the tutor' : '';
    card.querySelector('.sel-mark').textContent = c.kind === 'none' ? '∅' : c.kind === 'soon' ? '?' : '';
    const art = card.querySelector('.sel-art');
    if (c.kind === 'char') {
      player.setCharacter(c.char);
      player.setEmotion(c.char.defaultEmotion);
      player.fit(art.clientWidth, art.clientHeight);
    } else player.setCharacter(null);
    root.querySelectorAll('.sel-side').forEach((side) => fillSide(side, cards[cursor + +side.dataset.step]));
    root.querySelectorAll('.sel-arrow').forEach((a) => {
      a.style.visibility = cards[cursor + +a.dataset.step] ? '' : 'hidden';
    });
    root.querySelectorAll('.sel-dot').forEach((d) => d.classList.toggle('on', +d.dataset.i === cursor));
    root.querySelector('.sel-blurb').textContent =
      c.kind === 'char'
        ? c.char.blurb
        : c.kind === 'none'
          ? 'Learn with the plain tutor chat: no character, no scene, no sound effects.'
          : 'More tutors (stern, warm, matronly, tsundere and more) can join this roster.';
    // The Special Instructions box shows what was typed for this tutor.
    const field = root.querySelector('#sel-instr');
    const key = tutorKey(c);
    field.disabled = !key;
    field.value = key ? instructions[key] || '' : '';
    root.querySelector('.sel-for').textContent =
      c.kind === 'char' ? `for ${c.char.name}` : c.kind === 'none' ? 'for the plain tutor' : '';
    root.querySelector('.sel-start').disabled = c.kind === 'soon';
    if (step) {
      card.classList.remove('from-left', 'from-right');
      void card.offsetWidth;
      card.classList.add(step > 0 ? 'from-right' : 'from-left');
    }
  }

  // A neighbor card, dimmed: the tutor's face, or the "no tutor" / "coming soon" mark.
  function fillSide(side, c) {
    side.style.visibility = c ? '' : 'hidden';
    if (!c) return;
    side.innerHTML =
      c.kind === 'char'
        ? `<img src="${ACT.characters.avatarURL(c.char)}" alt=""><span>${esc(c.char.name)}</span>`
        : `<span class="sel-q">${c.kind === 'none' ? '∅' : '?'}</span><span>${esc(title(c))}</span>`;
  }

  function onKey(e) {
    if (!document.body.classList.contains('at-select')) return;
    if (ACT.ui.modalOpen()) return;
    // Typing Special Instructions: keys stay in the box (⌘Return starts, Esc leaves the box).
    if (e.target && e.target.id === 'sel-instr') {
      if (e.key === 'Enter' && e.metaKey) {
        e.preventDefault();
        confirm();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.target.blur();
      }
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      move(cursor + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      move(cursor - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      confirm();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      back();
    }
  }

  function confirm() {
    const c = cards[cursor];
    if (confirming || c.kind === 'soon') return;
    confirming = true;
    const choice = {
      id: c.kind === 'char' ? c.char.id : null,
      instructions: String(instructions[tutorKey(c)] || '').trim(),
    };
    ACT.app.saveSettings({ characterInstructions: instructions });
    root.querySelector('.sel-card').classList.add('chosen');
    if (c.kind === 'char') {
      ACT.sound.play('selectjingle', { volume: 0.7 });
      player.setEmotion('delighted');
    } else ACT.sound.play('selectblip2', { volume: 0.6 });
    // The card flashes for a moment (with a character, while the jingle plays) before the course opens.
    setTimeout(
      () => {
        hide();
        if (onDone) onDone(choice);
      },
      c.kind === 'char' ? CHOSEN_MS.char : CHOSEN_MS.other,
    );
  }

  function back() {
    if (confirming) return;
    ACT.sound.play('cancel', { volume: 0.6 });
    hide();
    ACT.app.showHome();
  }

  // A pixel triangle pointing left (-1) or right (1): gold with a dark outline.
  function arrow(dir) {
    const rows = [...Array(15)]
      .map((_, y) => {
        const w = 7 - Math.abs(7 - y);
        return (
          `<rect x="${dir < 0 ? 8 - w : 0}" y="${y}" width="${w + 1}" height="1" fill="#05061a"/>` +
          (w > 1 ? `<rect x="${dir < 0 ? 9 - w : 1}" y="${y}" width="${w - 1}" height="1" fill="#ffe680"/>` : '')
        );
      })
      .join('');
    return `<svg width="18" height="30" viewBox="0 0 9 15" shape-rendering="crispEdges" aria-hidden="true">${rows}</svg>`;
  }

  ACT.select = { show, hide };
})((window.ACT = window.ACT || {}));
