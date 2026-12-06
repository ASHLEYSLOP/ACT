// The course select screen, styled like a PS1/Saturn game menu: a tiled background scrolls behind
// see-through boxes (black pixels dithered with clear ones, the way those games faked transparency),
// in a pixel font, with a bobbing cursor. Below the courses: the skill level, which changes how the
// tutor talks to you. Arrow keys, Return and the mouse all work.
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);

  // A right-pointing cursor, one character per pixel (B = outline, W = white, G = shade).
  const CURSOR = ['BB.....', 'BWB....', 'BWWB...', 'BWWWB..', 'BWWGGB.', 'BWGGB..', 'BGGB...', 'BGB....', 'BB.....'];
  const CURSOR_COLORS = { B: '#05061a', W: '#ffffff', G: '#b8bde6' };

  let root = null;
  let opts = null; // { courses, skill, startOn, onPick(id), onSkill(id) }
  let rows = []; // the course ids in order, then 'skill'
  let cursor = 0;

  // opts.courses: [{ id, name, blurb, needs, icon, color, done, total, started }]
  function show(o) {
    opts = o;
    root = document.getElementById('home');
    if (!root.dataset.ready) setup();
    rows = opts.courses.map((c) => c.id).concat('skill');
    cursor = Math.max(0, rows.indexOf(opts.startOn));
    render();
  }

  function setup() {
    root.dataset.ready = '1';
    document.addEventListener('keydown', onKey);
  }

  function render() {
    const skills = ACT.prompts.SKILLS;
    const skill = skills.find((s) => s.id === opts.skill) || skills[0];
    root.innerHTML = `
      <div class="hm-inner">
        <h1 class="ps-title">Select A Course</h1>
        <div class="hm-grid">
        ${opts.courses
          .map(
            (c, i) => `
          <div class="hm-row" data-i="${i}">
            <span class="hm-cursor">${cursorSVG()}</span>
            <div class="ps-box hm-course" data-track="${c.id}">
              <div class="hm-icon" style="--c:${c.color}">${esc(c.icon)}</div>
              <div class="hm-text">
                <div class="hm-name">${esc(c.name)}</div>
                <div class="hm-blurb">${esc(c.blurb)}</div>
                <div class="hm-meta">${
                  c.started
                    ? `<span class="hm-bar"><i style="width:${Math.round((c.done / c.total) * 100)}%;--c:${c.color}"></i></span>${c.done} / ${c.total} lessons`
                    : `${c.total} lessons${c.needs ? ` · best after ${esc(c.needs)}` : ''}`
                }</div>
              </div>
              <div class="hm-go">${c.started ? 'Continue' : 'Start'}</div>
            </div>
          </div>`,
          )
          .join('')}
        </div>
        <div class="hm-row" data-i="${rows.length - 1}">
          <span class="hm-cursor">${cursorSVG()}</span>
          <div class="ps-box hm-skill">
            <div class="hm-label">Skill</div>
            <div class="hm-levels">${skills.map((s) => `<button class="hm-level ${s.id === skill.id ? 'on' : ''}" data-skill="${s.id}">${esc(s.label)}</button>`).join('')}</div>
            <div class="hm-skill-blurb">${esc(skill.blurb)}</div>
          </div>
        </div>
        <div class="hm-hint">Arrow keys choose · Return starts · ←→ on Skill changes it</div>
      </div>`;
    root.querySelectorAll('.hm-row').forEach((row) => {
      row.addEventListener('mouseenter', () => move(+row.dataset.i, false));
    });
    root.querySelectorAll('.hm-course').forEach((box) => box.addEventListener('click', () => pick(box.dataset.track)));
    root.querySelectorAll('.hm-level').forEach((b) => b.addEventListener('click', () => setSkill(b.dataset.skill)));
    update();
  }

  function update() {
    root.querySelectorAll('.hm-row').forEach((row) => row.classList.toggle('is-cursor', +row.dataset.i === cursor));
  }

  function move(i, sound) {
    if (i < 0 || i >= rows.length || i === cursor) return;
    cursor = i;
    if (sound) ACT.sound.play('selectblip', { volume: 0.5 });
    update();
    const row = root.querySelector(`.hm-row[data-i="${i}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  function setSkill(id) {
    if (id === opts.skill) return;
    opts.skill = id;
    ACT.sound.play('selectblip', { volume: 0.5 });
    opts.onSkill(id);
    render();
    cursor = rows.length - 1;
    update();
  }

  function stepSkill(step) {
    const ids = ACT.prompts.SKILLS.map((s) => s.id);
    const i = ids.indexOf(opts.skill);
    setSkill(ids[Math.max(0, Math.min(ids.length - 1, i + step))]);
  }

  function pick(id) {
    ACT.sound.play('selectblip2', { volume: 0.6 });
    opts.onPick(id);
  }

  // The courses are in two columns (COLUMNS), with the skill row below them.
  const COLUMNS = 2;
  function neighbor(key) {
    const courses = rows.length - 1;
    const skill = courses;
    if (cursor === skill) return key === 'ArrowUp' ? Math.floor((courses - 1) / COLUMNS) * COLUMNS : cursor;
    const col = cursor % COLUMNS;
    if (key === 'ArrowDown') return cursor + COLUMNS < courses ? cursor + COLUMNS : skill;
    if (key === 'ArrowUp') return cursor - COLUMNS >= 0 ? cursor - COLUMNS : cursor;
    if (key === 'ArrowLeft') return col > 0 ? cursor - 1 : cursor;
    if (key === 'ArrowRight') return col < COLUMNS - 1 && cursor + 1 < courses ? cursor + 1 : cursor;
    return cursor;
  }

  function onKey(e) {
    if (!document.body.classList.contains('at-home') || !root) return;
    // Leave keys alone while a dialog or Preferences is open, or something is being typed.
    if (
      document.querySelector('.ui-dialog') ||
      !document.getElementById('prefs').hidden ||
      !document.getElementById('about').hidden
    )
      return;
    if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
    const onSkill = rows[cursor] === 'skill';
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && onSkill) {
      e.preventDefault();
      stepSkill(e.key === 'ArrowLeft' ? -1 : 1);
    } else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      move(neighbor(e.key), true);
    } else if (e.key === 'Enter' && !onSkill) {
      e.preventDefault();
      pick(rows[cursor]);
    }
  }

  // The cursor as crisp pixels: each character of CURSOR becomes a 2x2 square.
  function cursorSVG() {
    const rects = CURSOR.flatMap((row, y) =>
      [...row].map((ch, x) =>
        CURSOR_COLORS[ch] ? `<rect x="${x}" y="${y}" width="1" height="1" fill="${CURSOR_COLORS[ch]}"/>` : '',
      ),
    ).join('');
    return `<svg width="${CURSOR[0].length * 2}" height="${CURSOR.length * 2}" viewBox="0 0 ${CURSOR[0].length} ${CURSOR.length}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
  }

  // The background tile: 32 x 32 pixels of navy checks, each with a small diamond in the middle.
  function tile() {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d');
    const squares = [
      [0, 0, '#141a4a', '#212a70'],
      [16, 16, '#141a4a', '#212a70'],
      [16, 0, '#1b2260', '#2a3488'],
      [0, 16, '#1b2260', '#2a3488'],
    ];
    for (const [x, y, base, diamond] of squares) {
      g.fillStyle = base;
      g.fillRect(x, y, 16, 16);
      g.fillStyle = diamond;
      for (let dy = -3; dy <= 3; dy++) {
        const w = 3 - Math.abs(dy);
        g.fillRect(x + 8 - w, y + 8 + dy, 2 * w + 1, 1);
      }
    }
    return c.toDataURL('image/png');
  }

  // The tile is shared with the tutor select screen (app.css, #select::before).
  document.documentElement.style.setProperty('--ps-tile', `url(${tile()})`);

  ACT.home = { show };
})((window.ACT = window.ACT || {}));
