// ACT's main page: the language picker, the workspace (editor | output + tutor | lesson tabs),
// lessons and their files, saving, and the status bar.
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);
  const TRACKS = {
    c: { lang: 'c', file: 'main.c', icon: 'C', color: 'var(--lang-c)', runnable: true },
    cpp: { lang: 'cpp', file: 'main.cpp', icon: 'C++', color: 'var(--lang-cpp)', runnable: true },
    sgdk: { lang: 'sgdk', file: 'main.c', icon: 'SG', color: 'var(--lang-sgdk)', runnable: false, console: 'genesis' },
    m68k: {
      lang: 'm68k',
      file: 'main.asm',
      icon: '68K',
      color: 'var(--lang-asm)',
      runnable: false,
      console: 'genesis',
    },
    nes: { lang: 'asm6502', file: 'main.s', icon: 'NES', color: 'var(--lang-nes)', runnable: false, console: 'nes' },
  };
  const ORDER = ['c', 'cpp', 'sgdk', 'm68k', 'nes'];
  // TRACKS[id].console: the console preview tab a track gets (none for C and C++).
  const CONSOLE_NAMES = { genesis: 'Genesis', nes: 'NES' };

  let monaco = null;
  // ACT's full name, from the page's <title> as it loads (it matches Cargo.toml; tools/check.sh checks).
  const APP_NAME = document.title;
  let settings = {
    model: 'opus',
    effort: 'medium',
    resolved: {},
    fontSize: 12,
    lastTrack: null,
    lessonsCollapsed: false,
    skill: 'beginner', // picked on the course screen: how the tutor talks to you (prompts.js SKILLS)
    user: { name: '', avatar: null },
    editor: { minimap: true, wordWrap: false },
    terminal: { buildSteps: false }, // also show the compiler command, build time and exit code
    sound: { enabled: true, volume: 0.7, blips: true },
    scene: { speed: 'normal', autoAdvance: true },
    appearance: { colors: 'vscode', icon: null }, // icon null = the one ACT ships with
    characterInstructions: {}, // Special Instructions last typed for each tutor ('none' = the plain tutor)
  };
  let trackId = null;
  let state = null; // tracks/<id>/state.json
  let lessons = []; // roadmap + added lessons, numbered
  let lessonId = null; // set only once that lesson's files are in the editor (audit ACT-F05)
  // Counts lesson and course switches. A switch that's still loading stops when a newer one has
  // started, so it never puts its files or state over the newer one's.
  let switchSeq = 0;
  let saveTimer = null;
  let savedText = {}; // the open lesson's files as last loaded or saved; only changed ones are written
  // The open lesson's files that aren't text ACT can open (audit ACT-B04). They're never written, and
  // nothing (a new file, the tutor's code) may take their names (review R1).
  let unopened = new Set();
  // The open lesson's folder (or a folder in it) couldn't be read: ACT can't tell which files it holds, so it
  // writes none there (audit ACT-F09).
  let unreadable = false;
  let failedSaves = []; // the lesson's files the last save couldn't write, and why
  // Saves that failed, by what they save (the lesson's files, progress, the chat, settings), shown in the
  // status bar until that thing saves again (audit ACT-B06, ACT-F09).
  const failures = new Map();
  let claude = { found: null };
  let runningNow = false;
  let problems = { errors: 0, warnings: 0 };
  // Settings made of several options, merged with the defaults above so new options get their default.
  const GROUPS = ['user', 'editor', 'terminal', 'sound', 'scene', 'appearance'];

  const $ = (sel) => document.querySelector(sel);

  // ---------- startup ----------

  async function start() {
    ACT.ROADMAPS = window.ACT_ROADMAPS || {};
    settings = mergeSettings(settings, await ACT.store.readJSON('settings.json', {}));
    settings.fontSize = Math.max(9, Math.min(28, Math.round(settings.fontSize)));
    settings.sound.volume = Math.max(0, Math.min(1, settings.sound.volume));
    ACT.sound.configure(settings.sound);
    ACT.scene.configure(settings.scene);
    applyTheme();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

    // Monaco starts its own editor worker (vendor/monaco/vs/base/worker/workerMain.js) by itself. The word
    // suggestions editor.js asks for and the outlines on invisible characters pasted from the web (like
    // non-breaking spaces) need it: a stand-in worker that answered nothing used to turn both off (audit
    // ACT-F17).
    window.require.config({ paths: { vs: 'vendor/monaco/vs' } });
    window.require(
      ['vs/editor/editor.main'],
      (m) => {
        monaco = m;
        ACT.languages.register(monaco);
        ACT.editor.init(monaco, $('#editor'), $('#tabs'), {
          theme: ACT.themes.editorTheme(monaco),
          fontSize: settings.fontSize,
          minimap: settings.editor.minimap,
          wordWrap: settings.editor.wordWrap,
        });
        ACT.output.init($('#output'));
        ACT.output.configure({ buildSteps: settings.terminal.buildSteps });
        ACT.chat.init(monaco, $('#chat'));
        ACT.chat.setSettings(settings);
        wire();
        checkClaude();
        showHome();
      },
      (err) => {
        // Without the editor there's no workspace: say so instead of showing a blank window (ACT-F20).
        console.error(err);
        ACT.ui.alert(
          `ACT couldn't load its code editor (${err.message || err}). Building and installing ACT again should fix it.`,
        );
      },
    );
  }

  function themeName() {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'act-dark' : 'act-light';
  }
  // Light or dark follows the Mac; the colors are the theme picked in Preferences (themes.js).
  function applyTheme(colors) {
    document.documentElement.dataset.theme = themeName() === 'act-dark' ? 'dark' : 'light';
    ACT.themes.apply(colors || settings.appearance.colors);
    if (monaco) ACT.editor.setTheme(ACT.themes.editorTheme(monaco)); // once the editor has loaded
  }

  async function saveSettings(patch) {
    Object.assign(settings, patch || {});
    await persist('settings', 'your settings', () => ACT.store.writeJSON('settings.json', settings));
    renderStatus();
  }

  function wire() {
    ACT.editor.on('change', () => {
      scheduleSave();
    });
    ACT.editor.on('cursor', renderStatus);
    ACT.editor.on('tabs', () => {
      setTitle();
      renderStatus();
      if (state && lessonId) state.openFile[lessonId] = ACT.editor.active;
    });
    ACT.output.onState((counts) => {
      problems = counts;
      renderStatus();
    });

    $('#home-btn').addEventListener('click', showHome);
    $('#char-btn').addEventListener('click', () => trackId && showSelect(trackId));
    $('#run-btn').addEventListener('click', () => run('run'));
    $('#stop-btn').addEventListener('click', stop);
    $('#rail-toggle').addEventListener('click', toggleRail);
    const showProblems = () => ACT.output.show('problems');
    const pickModel = () => $('#chat .model-sel').focus();
    $('#status-problems').addEventListener('click', showProblems);
    $('#status-model').addEventListener('click', pickModel);
    ACT.util.pressable($('#status-problems'), 'button', showProblems);
    ACT.util.pressable($('#status-model'), 'button', pickModel);

    ACT.native.on('menu', (ev) => menu(ev.action));
    setupSplitters();
    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest('.popup')) closePopup();
    });
  }

  function menu(action) {
    // While a dialog, Preferences or About is open, only zooming works: a shortcut used to open a second
    // dialog on top of the first (audit ACT-F08).
    if (ACT.ui.modalOpen() && !action.startsWith('zoom')) return null;
    switch (action) {
      case 'home':
        return showHome();
      case 'run':
        return run('run');
      case 'build':
        return run('build');
      case 'stop':
        return stop();
      case 'save':
        if (character()) ACT.sound.play('saveblip', { volume: 0.5 });
        return saveNow();
      case 'new-file':
        return newFile();
      case 'reset-lesson':
        return resetLesson();
      case 'reveal':
        return trackId && ACT.native.call('store.reveal', { path: `tracks/${trackId}/lessons/${lessonId}` });
      case 'ask':
        return askAboutSelection();
      case 'clear-highlights':
        return ACT.editor.clearHighlights();
      case 'palette':
        return ACT.editor.command('editor.action.quickCommand');
      case 'toggle-lessons':
        return toggleRail();
      case 'zoom-in':
        return zoom(1);
      case 'zoom-out':
        return zoom(-1);
      case 'zoom-reset':
        return zoom(0);
      case 'settings':
        return ACT.prefs.show();
      case 'about':
        return ACT.about.show();
      case 'character':
        return trackId ? showSelect(trackId) : null;
      case 'word-wrap':
        return toggleWrap();
      case 'minimap':
        return toggleMinimap();
      default:
        return null;
    }
  }

  function toggleWrap() {
    return applyPreferences({ editor: { wordWrap: !settings.editor.wordWrap } });
  }
  function toggleMinimap() {
    return applyPreferences({ editor: { minimap: !settings.editor.minimap } });
  }

  // Saves Preferences and applies them right away.
  async function applyPreferences(d) {
    for (const k of GROUPS) if (d[k]) settings[k] = Object.assign({}, settings[k], d[k]);
    if (d.fontSize) {
      settings.fontSize = d.fontSize;
      ACT.editor.setFontSize(d.fontSize);
    }
    ACT.editor.setOptions({ minimap: settings.editor.minimap, wordWrap: settings.editor.wordWrap });
    ACT.output.configure({ buildSteps: settings.terminal.buildSteps });
    ACT.sound.configure(settings.sound);
    ACT.scene.configure(settings.scene);
    applyTheme();
    await saveSettings({});
    ACT.chat.refresh();
  }

  function zoom(d) {
    const size = d === 0 ? 12 : Math.max(9, Math.min(28, (settings.fontSize || 12) + d));
    ACT.editor.setFontSize(size);
    saveSettings({ fontSize: size });
  }

  // ---------- Claude Code status ----------

  async function checkClaude() {
    claude = await ACT.native.call('claude.status').catch(() => ({ found: false }));
    renderClaudeBanner();
    return claude;
  }

  function renderClaudeBanner() {
    if (claude.found === false) {
      ACT.chat.banner(
        "Claude Code isn't installed, so the tutor can't reply. Install it from <b>claude.com/code</b>, then restart ACT.",
      );
    } else if (claude.tooOld) {
      ACT.chat.banner(
        `The tutor needs Claude Code ${esc(claude.minVersion)} or newer (you have ${esc(claude.version)}). ` +
          'Update it (run <b>claude update</b> in Terminal), then restart ACT.',
      );
    } else if (claude.signedIn === false) {
      ACT.chat.banner(
        'The tutor uses your Claude plan through Claude Code, which is signed out. <button id="signin-btn">Sign in to Claude</button>',
      );
      const b = document.getElementById('signin-btn');
      if (b) b.addEventListener('click', signIn);
    } else ACT.chat.banner('');
  }

  async function signIn() {
    ACT.chat.banner('Finish signing in in your browser… <span class="dim">(ACT waits up to 10 minutes)</span>');
    await ACT.native.call('claude.signIn').catch(() => false);
    await checkClaude();
  }

  // ---------- the course screen ----------

  // The character select screen comes between choosing a language and the lesson.
  async function showSelect(id) {
    await ACT.chat.skipTyping();
    if (trackId && !(await saveBeforeLeaving())) return;
    const st = await readState(id);
    const current = st && st.character ? st.character : undefined;
    document.body.classList.remove('at-home', 'in-track');
    ACT.select.show(id, current, (choice) => openTrack(id, choice));
  }

  async function showHome() {
    await ACT.chat.skipTyping();
    if (trackId && !(await saveBeforeLeaving())) return;
    switchSeq++;
    ACT.chat.leave();
    ACT.output.reset();
    ACT.select.hide();
    ACT.scene.setCharacter(null);
    document.body.classList.add('at-home');
    document.body.classList.remove('in-track');
    trackId = null;
    setTitle();
    const courses = [];
    for (const id of ORDER) {
      const t = ACT.ROADMAPS[id];
      const st = await readState(id);
      courses.push({
        id,
        name: t.name,
        blurb: t.blurb,
        needs: t.needs,
        icon: TRACKS[id].icon,
        color: TRACKS[id].color,
        started: !!st,
        done: st && st.done ? Object.keys(st.done).length : 0,
        total: t.lessons.length + (st && st.added ? st.added.length : 0),
      });
    }
    ACT.home.show({
      courses,
      skill: settings.skill,
      startOn: settings.lastTrack,
      onPick: showSelect,
      onSkill: (skill) => saveSettings({ skill }),
    });
  }

  // settings.json can be edited by hand, so each setting keeps its saved value only if it has the
  // default's type (a name or picture may also be null); anything else gets the default. Settings made
  // of several options are merged option by option, so new options get their default too. A map (like
  // the Special Instructions for each tutor) keeps only its text values (security review S04, S05).
  function mergeSettings(defaults, saved) {
    const out = {};
    for (const [k, def] of Object.entries(defaults)) {
      const v = isObject(saved) && Object.hasOwn(saved, k) ? saved[k] : undefined;
      if (isObject(def) && Object.keys(def).length) out[k] = mergeSettings(def, v);
      else if (isObject(def))
        out[k] = Object.fromEntries(Object.entries(isObject(v) ? v : {}).filter(([, x]) => typeof x === 'string'));
      else if (def === null) out[k] = typeof v === 'string' ? v : null;
      else if (typeof v === typeof def && (typeof v !== 'number' || Number.isFinite(v))) out[k] = v;
      else out[k] = def;
    }
    return out;
  }

  // ---------- tracks and lessons ----------

  // A course's state.json, or null if there's none yet. It can be edited by hand, so only the fields
  // ACT uses are kept, each of the right type (anything else gets its default): a damaged value can't
  // stop the course from opening or reach the page as markup (security review S01, S04).
  async function readState(id) {
    const st = await ACT.store.readJSON(`tracks/${id}/state.json`, null);
    if (!isObject(st)) return null;
    const str = (v) => (typeof v === 'string' ? v : null);
    const map = (v) => Object.fromEntries(Object.entries(isObject(v) ? v : {}).filter(([, x]) => x != null));
    const clean = {
      current: str(st.current),
      started: map(st.started),
      done: map(st.done),
      openFile: Object.fromEntries(Object.entries(map(st.openFile)).filter(([, f]) => typeof f === 'string')),
      added: (Array.isArray(st.added) ? st.added : [])
        .filter((a) => isObject(a) && typeof a.id === 'string')
        .map((a) => ({
          id: a.id,
          title: typeof a.title === 'string' ? a.title : 'Extra lesson',
          goals: Array.isArray(a.goals) ? a.goals.filter((g) => typeof g === 'string') : [],
          after: str(a.after),
        })),
    };
    if (isObject(st.character))
      clean.character = {
        id: str(st.character.id),
        instructions: typeof st.character.instructions === 'string' ? st.character.instructions : '',
      };
    if (typeof st.sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(st.sessionId)) clean.sessionId = st.sessionId;
    if (typeof st.sessionStarted === 'boolean') clean.sessionStarted = st.sessionStarted;
    if (typeof st.personaKey === 'string') clean.personaKey = st.personaKey;
    return clean;
  }

  function isObject(v) {
    return v != null && typeof v === 'object' && !Array.isArray(v);
  }

  function computeLessons() {
    const base = (ACT.ROADMAPS[trackId] || { lessons: [] }).lessons.map((l) => Object.assign({}, l));
    for (const a of state.added || []) {
      const i = base.findIndex((l) => l.id === a.after);
      const item = Object.assign({ added: true }, a);
      if (i >= 0) {
        let j = i + 1;
        while (j < base.length && base[j].added) j++;
        base.splice(j, 0, item);
      } else base.push(item);
    }
    base.forEach((l, i) => {
      l.number = i + 1;
    });
    lessons = base;
  }

  async function openTrack(id, choice) {
    const token = ++switchSeq;
    // A reply still arriving for the course you were in carries on in the background (ACT-F03), and
    // nothing is saved into a lesson until the new course's lesson has loaded.
    ACT.chat.leave();
    const hold = ACT.chat.hold(id);
    lessonId = null;
    await ACT.chat.flushAway();
    const st = (await readState(id)) || {
      current: null,
      started: {},
      done: {},
      added: [],
      openFile: {},
    };
    if (token !== switchSeq) return ACT.chat.unhold(hold);
    trackId = id;
    state = st;
    if (choice) state.character = choice;
    computeLessons();
    document.body.classList.remove('at-home');
    document.body.classList.add('in-track');
    document.body.classList.toggle('rail-collapsed', !!settings.lessonsCollapsed);
    $('#track-name').textContent = ACT.ROADMAPS[id].name;
    ACT.output.reset();
    ACT.output.setConsole(TRACKS[id].console);
    $('#run-btn').disabled = !TRACKS[id].runnable;
    $('#run-btn').title = TRACKS[id].runnable
      ? 'Run (⌘R)'
      : `Running ${CONSOLE_NAMES[TRACKS[id].console]} code arrives in a later version of ACT`;
    const c = character();
    ACT.scene.setCharacter(c);
    ACT.output.setScene(c);
    renderCharButton();
    if (c) {
      // Give the scene room, unless you've already sized the panes yourself.
      if (!savedLayout().top) $('#workspace').style.setProperty('--out-h', '50%');
      ACT.sound.preload([
        'blipfemale',
        'blipmale',
        'typwriter',
        'realization',
        'shock',
        'happyping',
        'evidenceshoop',
        'pageturn',
      ]);
      ACT.sound.play('scenechange', { volume: 0.6 });
    }
    const chat = await ACT.store.readJSON(`tracks/${id}/chat.json`, []);
    if (token !== switchSeq) return ACT.chat.unhold(hold);
    ACT.chat.load({ id }, chat);
    ACT.chat.refresh();
    renderClaudeBanner();
    saveSettings({ lastTrack: id });
    const target = state.current && lessons.some((l) => l.id === state.current) ? state.current : lessons[0].id;
    await switchLesson(target, { opening: true });
  }

  function lessonById(id) {
    return lessons.find((l) => l.id === id);
  }
  function currentLesson() {
    return lessonById(lessonId);
  }

  // A lesson's files. One that isn't text (a picture, tile data, another encoding) is left out, so it's
  // never opened as an empty tab and saved back over (audit ACT-B04); the chat says so once, in one note.
  const notedSkips = new Set();
  async function loadLessonFiles(id) {
    const dir = `tracks/${trackId}/lessons/${id}`;
    let names;
    try {
      names = await ACT.store.list(dir);
    } catch (e) {
      // A folder that can't be read isn't an empty lesson: nothing opens, and no new main file is saved
      // over the one it may hold (audit ACT-F09).
      ACT.chat.note(`Couldn't open this lesson's folder (${e.message})`);
      return { files: [], skipped: [TRACKS[trackId].file], unreadable: true };
    }
    const files = [];
    const skipped = [];
    const news = [];
    for (const n of names) {
      try {
        files.push({ name: n, text: (await ACT.store.read(`${dir}/${n}`)) || '' });
      } catch (e) {
        skipped.push(n);
        if (!notedSkips.has(`${dir}/${n}`)) news.push(`${n} (${e.message})`);
        notedSkips.add(`${dir}/${n}`);
      }
    }
    // One note for all of them, however many (review FR10).
    if (news.length) {
      const more = news.length > 8 ? `, and ${news.length - 8} more` : '';
      ACT.chat.note(`Not opened: ${news.slice(0, 8).join(', ')}${more}`);
    }
    return { files, skipped };
  }

  async function switchLesson(id, opts) {
    opts = opts || {};
    const lesson = lessonById(id);
    if (!lesson) return;
    if (lessonId === id && !opts.opening) return;
    const token = ++switchSeq;
    if (lessonId && !(await saveBeforeLeaving())) return;
    if (token !== switchSeq) return;
    const { files, skipped, unreadable: cantRead } = await loadLessonFiles(id);
    if (token !== switchSeq) return;
    // From here on nothing waits until the editor holds the new lesson, so a save always writes a
    // lesson's own files into its own folder.
    // A new lesson counts as started now, unless the tutor is to introduce it: then once it does.
    const greeting = !state.started[id] && !opts.fromTutor && claude.found !== false;
    lessonId = id;
    state.current = id;
    if (!greeting) state.started[id] = true;
    unopened = new Set(skipped);
    unreadable = !!cantRead;
    // A lesson with no files gets an empty main file, unless the folder has one ACT can't open.
    const main = TRACKS[trackId].file;
    ACT.editor.load(files, state.openFile[id], TRACKS[trackId].lang, main, !unopened.has(main));
    // The editor drops a byte-order mark and evens out line endings, so "changed" is measured against
    // the text it holds, not the file's: opening a lesson never rewrites it (review R8). The empty main
    // file made just now isn't on disk yet, so it's saved below.
    const loaded = ACT.editor.getFiles();
    savedText = Object.fromEntries(files.map((f) => [f.name, loaded[f.name]]));
    ACT.editor.clearHighlights();
    ACT.editor.setDiagnostics([]);
    ACT.output.reset();
    if (character()) {
      if (!opts.opening) ACT.sound.play('pageturn', { volume: 0.6 });
      const now = new Date();
      ACT.scene.caption([
        `${now.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}, ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
        `${ACT.ROADMAPS[trackId].name}`,
        `Lesson ${lesson.number}: ${lesson.title}`,
      ]);
    }
    renderRail();
    ACT.chat.lessonChanged();
    setTitle();
    renderStatus();
    await saveState();
    if (!files.length) await saveNow();
    if (opts.fromTutor) return;
    if (greeting) greet(lesson);
    else if (!opts.opening) ACT.chat.note(`Switched to Lesson ${lesson.number}: ${lesson.title}`);
  }

  // The tutor introduces a lesson the first time you open it. If it's still answering or typing
  // something else, the introduction comes once it's free, if you're still in the lesson; the lesson
  // counts as started only once it's sent, so leaving first means it comes on your next visit (ACT-F04).
  function greet(lesson) {
    const course = trackId;
    ACT.chat.whenFree(async () => {
      if (trackId !== course || lessonId !== lesson.id || state.started[lesson.id]) return;
      const sent = await ACT.chat.send(
        `The learner just opened lesson ${lesson.number} "${lesson.title}" (${lesson.id}) for the first time. Start teaching it.`,
        { appMessage: true, note: `Started Lesson ${lesson.number}: ${lesson.title}` },
      );
      if (sent && trackId === course) {
        state.started[lesson.id] = true;
        renderRail();
        await saveState();
      }
    });
  }

  async function completeLesson(id) {
    if (!lessonById(id)) return;
    const first = !state.done[id];
    state.done[id] = new Date().toISOString();
    await saveState();
    renderRail();
    if (first && character()) ACT.sound.play('gallerycheer', { volume: 0.45 });
  }

  async function addLesson(a) {
    const id = `${trackId}-x${Date.now().toString(36)}`;
    const goals = String(a.goals || '')
      .split(';')
      .map((g) => g.trim())
      .filter(Boolean);
    state.added.push({ id, title: a.title || 'Extra lesson', goals, after: a.after || lessonId });
    computeLessons();
    await saveState();
    renderRail();
    return id;
  }

  function renderRail() {
    const rail = $('#lessons');
    rail.innerHTML = lessons
      .map((l) => {
        const cls = [
          l.id === lessonId ? 'current' : '',
          state.done[l.id] ? 'done' : '',
          state.started[l.id] ? 'started' : '',
          l.added ? 'added' : '',
        ].join(' ');
        return `<div class="ltab ${cls}" data-id="${esc(l.id)}" title="${esc((l.goals || []).join('\n'))}">
        <div class="lnum">${state.done[l.id] ? '✓' : l.number}</div>
        <div class="ltext"><div class="lkicker">${l.added ? 'Detour' : 'Lesson ' + l.number}</div><div class="ltitle">${esc(l.title)}</div></div>
      </div>`;
      })
      .join('');
    rail.querySelectorAll('.ltab').forEach((t) => {
      t.addEventListener('click', () => switchLesson(t.dataset.id));
      ACT.util.pressable(t, 'button', () => switchLesson(t.dataset.id));
      if (t.dataset.id === lessonId) t.setAttribute('aria-current', 'step');
    });
    const cur = rail.querySelector('.ltab.current');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
    const done = Object.keys(state.done).filter((k) => lessonById(k)).length;
    $('#rail-progress').textContent = `${done}/${lessons.length}`;
  }

  function toggleRail() {
    settings.lessonsCollapsed = !settings.lessonsCollapsed;
    document.body.classList.toggle('rail-collapsed', settings.lessonsCollapsed);
    saveSettings({});
    ACT.editor.layout();
  }

  // ---------- files ----------

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 800);
  }

  // Saves the open lesson's changed files. Returns whether everything was saved.
  async function saveNow() {
    clearTimeout(saveTimer);
    if (!trackId || !lessonId || unreadable) return true;
    const dir = `tracks/${trackId}/lessons/${lessonId}`;
    // This lesson's record of what's on disk: a write that finishes after you've switched lessons
    // updates this one, not the next lesson's.
    const saved = savedText;
    const skip = unopened;
    const failed = [];
    for (const [n, t] of Object.entries(ACT.editor.getFiles())) {
      if (saved[n] === t || skip.has(n)) continue;
      try {
        await ACT.store.write(`${dir}/${n}`, t);
        saved[n] = t;
      } catch (e) {
        console.error(e);
        failed.push(`${n} (${e.message})`);
      }
    }
    failedSaves = failed;
    if (failed.length) failures.set('files', failed.join(', '));
    else failures.delete('files');
    showFailures();
    return !failed.length;
  }

  // Saves something with `write`. If that fails, the status bar says so until a later save of the same
  // thing works; nothing else stops. Returns whether it was saved.
  async function persist(what, label, write) {
    try {
      await write();
      failures.delete(what);
      return true;
    } catch (e) {
      console.error(e);
      failures.set(what, `${label} (${e.message || e})`);
      return false;
    } finally {
      showFailures();
    }
  }

  function showFailures() {
    const status = $('#status-save');
    status.hidden = !failures.size;
    status.textContent = failures.size ? `⚠ Couldn't save ${[...failures.values()].join(', ')}` : '';
  }

  // Before leaving the open lesson (for another lesson or course, the course list, or quitting): saves
  // it, and if that fails, asks before the unsaved changes are lost (review R2). True: go ahead.
  async function saveBeforeLeaving() {
    if (await saveNow()) return true;
    return ACT.ui.confirm(`Couldn't save ${failedSaves.join(', ')}. If you leave now, your changes are lost.`, {
      ok: 'Leave Without Saving',
      cancel: 'Stay Here',
      danger: true,
      safe: true,
    });
  }

  // Everything waiting to be saved, now: the lesson's files, the chat, and replies that finished in the
  // background (review LB12). Returns whether the lesson's files were all saved.
  async function flush() {
    const ok = await saveNow();
    await flushChat();
    await ACT.chat.flushAway();
    return ok;
  }

  // Quitting (⌘Q, the Dock, logging out): saves first. If a save fails, ACT holds the quit and asks; you
  // can stay and keep your changes. Returns whether to quit.
  async function quitting() {
    const ok = await flush().catch(() => false);
    if (ok) return true;
    await ACT.native.call('app.holdQuit').catch(() => {});
    if (await saveBeforeLeaving()) return true;
    await ACT.native.call('app.cancelQuit').catch(() => {});
    return false;
  }

  async function saveState() {
    if (!trackId || !state) return;
    const path = `tracks/${trackId}/state.json`;
    await persist('state', 'your progress', () => ACT.store.writeJSON(path, state));
  }

  let chatTimer = null;
  let chatWrite = null; // the chat save waiting for its timer
  // Saves a course's chat. `course` is the course the messages belong to: nothing is saved once that
  // course isn't the open one, so one course's chat never goes into another's file (review LB04).
  function saveChat(messages, course) {
    if (!trackId || course !== trackId) return;
    const id = trackId;
    clearTimeout(chatTimer);
    chatWrite = () =>
      ACT.store.writeJSON(
        `tracks/${id}/chat.json`,
        messages.filter((m) => m.role !== 'error'),
      );
    chatTimer = setTimeout(flushChat, 300);
  }

  // Writes the waiting chat save now.
  function flushChat() {
    clearTimeout(chatTimer);
    const w = chatWrite;
    chatWrite = null;
    return w ? persist('chat', 'the chat', w) : Promise.resolve(true);
  }

  // A reply that finished after you left its course (audit ACT-F03): it's added to that course's chat,
  // its Claude conversation counts as started, and lessons it marked finished are recorded.
  async function saveAwayReply(id, msg, { started, done }) {
    await flushChat();
    await persist(`away ${id}`, `a reply in ${ACT.ROADMAPS[id]?.name || id}`, async () => {
      const chat = await ACT.store.readJSON(`tracks/${id}/chat.json`, []);
      const i = chat.findIndex((m) => m && m.id === msg.id);
      if (i >= 0) chat[i] = msg;
      else chat.push(msg);
      await ACT.store.writeJSON(`tracks/${id}/chat.json`, chat);
      const st = await readState(id);
      if (!st) return;
      if (started) st.sessionStarted = true;
      st.done = st.done || {};
      for (const l of done) if (!st.done[l]) st.done[l] = new Date().toISOString();
      await ACT.store.writeJSON(`tracks/${id}/state.json`, st);
    });
  }

  // A reply for the open course that finished in the background and now waits in its chat: its Claude
  // conversation counts as started, and lessons it marked finished are recorded.
  function recordReply({ started, done }) {
    if (!trackId || !state) return;
    if (started) state.sessionStarted = true;
    for (const l of done) if (!state.done[l]) state.done[l] = new Date().toISOString();
    if (lessonId) renderRail();
    saveState();
  }

  // The open lesson's file with this name in any case. macOS ignores case in file names, so the tutor's
  // Main.c is the learner's main.c and must never be a second file saved over it (review LB06).
  function lessonFile(name) {
    if (typeof name !== 'string') return name;
    const lower = name.toLowerCase();
    return [...Object.keys(ACT.editor.getFiles()), ...unopened].find((n) => n.toLowerCase() === lower) || name;
  }

  // Why ACT can't put text into this file, or null if it can. Some names are never allowed. The lesson's
  // files that ACT couldn't open (review R1), and a file where the name needs a folder, are known only for
  // the open lesson, so for another lesson (`lesson`) only the name is checked; Apply switches to that
  // lesson and checks again.
  function fileProblem(name, lesson) {
    if (!validName(name)) return "ACT can't use that file name";
    if (BUILD_FOLDERS.includes(name.split('/')[0].toLowerCase())) return 'out/ and build/ are left to build tools';
    if (lesson && lesson !== lessonId) return null;
    if (unreadable) return "this lesson's folder couldn't be read";
    if (unopened.has(lessonFile(name))) return "it's in the lesson's folder but isn't text ACT can open";
    if (folderClash(name)) return 'a file and a folder in the lesson would have the same name';
    return null;
  }

  // A lesson's folders that build tools fill; ACT doesn't list them (BUILD_FOLDERS in store.rs, review FR10).
  const BUILD_FOLDERS = ['out', 'build'];

  // A lesson's file name: main.c, or a path into its folders, at most three deep (res/sprites.res). Each
  // part starts with a letter, a number or _, so nothing is hidden and nothing leaves the lesson (store.rs
  // lists the same depth).
  function validName(n) {
    if (typeof n !== 'string' || n.length > 200) return false;
    const parts = n.split('/');
    return parts.length <= 4 && parts.every((p) => /^[A-Za-z0-9_][A-Za-z0-9_.\-]{0,60}$/.test(p) && !p.includes('..'));
  }

  // Whether a file of the open lesson stands where this name needs a folder (res, for res/x.res), or this
  // name is a folder that holds some (res, when there's res/x.res). macOS ignores case here too.
  function folderClash(name) {
    const lower = name.toLowerCase();
    return [...Object.keys(ACT.editor.getFiles()), ...unopened]
      .map((n) => n.toLowerCase())
      .some((n) => lower.startsWith(`${n}/`) || n.startsWith(`${lower}/`));
  }

  async function newFile() {
    if (!trackId) return;
    const ext = TRACKS[trackId].file.split('.').pop();
    const name = await ACT.ui.prompt(`New file name (for example helpers.${ext === 'c' ? 'h' : ext}):`);
    if (!name) return;
    if (!validName(name)) {
      await ACT.ui.alert(
        'Use letters, numbers, dots, dashes and underscores, with a / after each folder (like res/sprites.res, up to three folders deep).',
      );
      return;
    }
    if (unreadable) {
      await ACT.ui.alert("This lesson's folder couldn't be read, so ACT can't add files to it.");
      return;
    }
    const existing = lessonFile(name);
    if (unopened.has(existing)) {
      await ACT.ui.alert(`${existing} is already in this lesson's folder, but it isn't text ACT can open.`);
      return;
    }
    if (folderClash(name)) {
      await ACT.ui.alert("A file and a folder in this lesson can't have the same name.");
      return;
    }
    if (existing !== name || !ACT.editor.createFile(name, '')) {
      await ACT.ui.alert(`${existing} already exists.`);
      return;
    }
    await saveNow();
  }

  // A tutor reply can open another lesson while a dialog asks; then nothing is deleted (review FR01).
  async function stillIn(track, lesson) {
    if (trackId === track && lessonId === lesson) return true;
    await ACT.ui.alert('Another lesson opened while ACT was asking, so nothing was deleted.');
    return false;
  }

  async function deleteFile(name) {
    const track = trackId;
    const lesson = lessonId;
    if (!(await ACT.ui.confirm(`Delete ${name}? It goes to the Trash.`, { ok: 'Delete', danger: true }))) return;
    if (!(await stillIn(track, lesson))) return;
    ACT.editor.removeFile(name);
    delete savedText[name];
    await ACT.store.remove(`tracks/${track}/lessons/${lesson}/${name}`);
  }

  async function resetLesson() {
    if (!trackId) return;
    const track = trackId;
    const lesson = lessonId;
    const files = [...ACT.editor.files];
    if (
      !(await ACT.ui.confirm(
        "Delete all of this lesson's files (they go to the Trash) and start it over with the tutor?",
        { ok: 'Reset Lesson', danger: true },
      ))
    )
      return;
    if (!(await stillIn(track, lesson))) return;
    for (const n of files) await ACT.store.remove(`tracks/${track}/lessons/${lesson}/${n}`);
    delete state.started[lesson];
    delete state.done[lesson];
    lessonId = null;
    await switchLesson(lesson);
  }

  function fileIsEmpty(name) {
    const files = ACT.editor.getFiles();
    const n = name ? lessonFile(name) : ACT.editor.active;
    return !files[n] || !files[n].trim();
  }

  // Puts a reply's code into its file. A file ACT can't write (see fileProblem) is refused, never
  // swapped for the open file (audit ACT-F02): returns null.
  function applyCode(a) {
    if (fileProblem(a.file)) return null;
    const r = ACT.editor.applyCode({ file: lessonFile(a.file), text: a.text, lines: a.lines, after: a.after });
    if (character()) ACT.sound.play('evidenceshoop', { volume: 0.6 });
    saveNow();
    return r;
  }

  // ---------- running ----------

  // Builds and runs the open lesson. opts.lesson: run only if that lesson is still open once its files
  // are saved (review LB08). Returns what happened, for the tutor's chip (audit ACT-B15): 'ran',
  // 'moved' (that lesson isn't open), 'unavailable' (this course can't run code yet) or 'failed' (it
  // couldn't start; the terminal says why).
  async function run(mode, opts) {
    opts = opts || {};
    if (!trackId) return 'moved';
    if (!TRACKS[trackId].runnable) {
      if (!opts.fromTutor) ACT.output.show('console');
      return 'unavailable';
    }
    await saveNow();
    if (opts.lesson && opts.lesson !== lessonId) return 'moved';
    const gen = ACT.output.begin(mode);
    try {
      const id = await ACT.native.call('run.start', {
        track: trackId,
        lang: TRACKS[trackId].lang,
        files: ACT.editor.getFiles(),
        mode,
      });
      // You left the lesson (or started another run) before it answered: that run is stopped, even if
      // the terminal's own Stop reached ACT first (review LB02).
      if (!ACT.output.setRunId(id, gen)) ACT.native.call('run.stop', { runId: id }).catch(() => {});
      return 'ran';
    } catch (e) {
      if (ACT.output.isGeneration(gen)) ACT.output.failStart(e.message || String(e));
      return 'failed';
    }
  }

  function stop() {
    ACT.native.call('run.stop').catch((e) => console.error(e));
  }

  function setRunning(on) {
    runningNow = on;
    $('#run-btn').hidden = on;
    $('#stop-btn').hidden = !on;
    renderStatus();
  }

  // ---------- tutor helpers ----------

  function trackState() {
    return state;
  }
  function currentLessonId() {
    return lessonId;
  }

  // The tutor character for the open track (null for the plain tutor).
  function character() {
    const ch = state && state.character;
    return ch && ch.id ? ACT.characters.get(ch.id) : null;
  }

  // The learner's Special Instructions for this track's tutor (typed on the select screen).
  function specialInstructions() {
    const ch = state && state.character;
    return String((ch && ch.instructions) || '').trim();
  }

  // Changes when the character, the Special Instructions or the skill level change; the tutor then
  // starts a fresh conversation, because Claude keeps a conversation's instructions fixed.
  function personaKey() {
    let key = character() ? character().id : 'none';
    if (settings.skill !== 'beginner') key += `+${settings.skill}`;
    const extra = specialInstructions();
    if (!extra) return key;
    let h = 5381;
    for (let i = 0; i < extra.length; i++) h = ((h * 33) ^ extra.charCodeAt(i)) >>> 0;
    return `${key}+i${h.toString(36)}`;
  }

  function systemPrompt() {
    const extra = specialInstructions();
    const persona = character()
      ? ACT.characters.rolePrompt(character(), extra)
      : extra
        ? `# Special instructions from the learner\nFollow these as long as things stay PG and the lesson comes first:\n${extra}`
        : '';
    return ACT.prompts.system(trackId, ACT.ROADMAPS[trackId], lessons, persona, settings.skill);
  }

  function renderCharButton() {
    const b = $('#char-btn');
    const c = character();
    b.innerHTML = c
      ? `<img src="${ACT.characters.avatarURL(c)}" alt=""><span>${esc(c.name)}</span>`
      : '<span class="cb-none">∅</span><span>No character</span>';
    b.title = 'Change tutor character';
  }

  function buildContext() {
    const lesson = currentLesson();
    const status = state.done[lesson.id] ? 'finished earlier' : 'in progress';
    return ACT.prompts.context({
      track: ACT.ROADMAPS[trackId],
      trackId,
      lessons,
      lesson,
      index: lessons.indexOf(lesson),
      total: lessons.length,
      status,
      files: ACT.editor.getFiles(),
      activeFile: ACT.editor.active,
      cursor: ACT.editor.cursor(),
      selection: ACT.editor.selection(),
      runSummary: ACT.output.summary(),
      done: Object.keys(state.done),
      learnerName: (settings.user && settings.user.name) || '',
    });
  }

  function askAboutSelection() {
    if (!trackId) return;
    const sel = ACT.editor.selection();
    ACT.chat.prefill(
      sel
        ? `About ${sel.file} line${sel.startLine === sel.endLine ? ' ' + sel.startLine : `s ${sel.startLine}–${sel.endLine}`}: `
        : '',
    );
  }

  function askAboutProblem() {
    if (ACT.chat.busy) return;
    ACT.chat.send('Can you help me understand what went wrong here?');
  }

  // ---------- chrome: title, status bar, popups, splitters ----------

  function setTitle() {
    let t = APP_NAME;
    if (trackId && lessonId) {
      const l = currentLesson();
      t = `${ACT.editor.active || ''} — Lesson ${l.number}: ${l.title} — ${APP_NAME}`;
    }
    document.title = t;
  }

  function renderStatus() {
    if (!trackId) return;
    const c = ACT.editor.cursor();
    $('#status-problems').innerHTML = `<span>⊗ ${problems.errors}</span><span>⚠ ${problems.warnings}</span>`;
    const l = currentLesson();
    $('#status-lesson').textContent = l ? `${ACT.ROADMAPS[trackId].name} · Lesson ${l.number}` : '';
    $('#status-run').textContent = runningNow ? '● Running' : '';
    $('#status-pos').textContent = `Ln ${c.line}, Col ${c.column}${c.selected ? ` (${c.selected} selected)` : ''}`;
    $('#status-lang').textContent = ACT.languages.LABELS[c.language] || c.language || '';
    $('#status-model').textContent = `✦ ${ACT.chat.modelName(settings.model)} · ${settings.effort}`;
  }

  let popup = null;
  function popupMenu(anchor, items) {
    closePopup();
    popup = document.createElement('div');
    popup.className = 'popup';
    popup.setAttribute('role', 'menu');
    popup.innerHTML = items.map((it, i) => `<div class="pitem" data-i="${i}">${esc(it.label)}</div>`).join('');
    document.body.appendChild(popup);
    const r = anchor.getBoundingClientRect();
    popup.style.top = `${r.bottom + 4}px`;
    popup.style.left = `${Math.max(8, r.right - popup.offsetWidth)}px`;
    popup.querySelectorAll('.pitem').forEach((p) => {
      const choose = () => {
        closePopup();
        items[+p.dataset.i].run();
      };
      p.addEventListener('mousedown', (e) => {
        e.preventDefault();
        choose();
      });
      ACT.util.pressable(p, 'menuitem', choose);
    });
    // Opened from the keyboard, the menu takes the focus; Escape closes it.
    if (anchor.matches(':focus-visible')) popup.querySelector('.pitem')?.focus();
    popup.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closePopup();
        anchor.focus();
      }
    });
  }
  function closePopup() {
    if (popup) {
      popup.remove();
      popup = null;
    }
  }

  // Pane sizes you dragged: { right: width in pixels, top: height in percent }.
  function savedLayout() {
    try {
      return JSON.parse(localStorage.getItem('act.layout') || '{}');
    } catch (e) {
      return {};
    }
  }

  function setupSplitters() {
    const ws = $('#workspace');
    const saved = savedLayout();
    if (saved.right) ws.style.setProperty('--right-w', saved.right + 'px');
    if (saved.top) ws.style.setProperty('--out-h', saved.top + '%');
    const save = (k, v) => {
      try {
        saved[k] = v;
        localStorage.setItem('act.layout', JSON.stringify(saved));
      } catch (e) {
        /* ignore */
      }
    };

    $('#split-v').addEventListener('mousedown', (e) => {
      e.preventDefault();
      document.body.classList.add('dragging-v');
      const rail = $('#lessons').getBoundingClientRect().width;
      const move = (ev) => {
        const w = Math.max(340, Math.min(window.innerWidth - rail - 360, window.innerWidth - rail - ev.clientX));
        ws.style.setProperty('--right-w', w + 'px');
        save('right', w);
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        document.body.classList.remove('dragging-v');
        ACT.editor.layout();
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    $('#split-h').addEventListener('mousedown', (e) => {
      e.preventDefault();
      document.body.classList.add('dragging-h');
      const box = $('#right').getBoundingClientRect();
      const move = (ev) => {
        const pct = Math.max(15, Math.min(80, ((ev.clientY - box.top) / box.height) * 100));
        ws.style.setProperty('--out-h', pct + '%');
        save('top', pct);
        ACT.output.fitScene();
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        document.body.classList.remove('dragging-h');
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  ACT.app = {
    APP_NAME,
    saveSettings,
    run,
    stop,
    setRunning,
    switchLesson,
    completeLesson,
    addLesson,
    lessonById,
    currentLessonId,
    currentTrackId: () => trackId,
    currentTrackLang: () => (trackId ? TRACKS[trackId].lang : null),
    saveAwayReply,
    recordReply,
    trackState,
    saveState,
    saveChat,
    systemPrompt,
    buildContext,
    applyCode,
    validName,
    fileProblem,
    fileIsEmpty,
    askAboutProblem,
    newFile,
    deleteFile,
    resetLesson,
    checkClaude,
    popupMenu,
    showHome,
    character,
    personaKey,
    applyPreferences,
    toggleWrap,
    toggleMinimap,
    previewColors: applyTheme,
    settings: () => settings,
    flush,
    quitting, // called by the app when you quit
  };

  document.addEventListener('DOMContentLoaded', start);
})((window.ACT = window.ACT || {}));
