// The tutor chat (bottom right): an IM-style conversation with Claude, plus the markup the
// tutor uses to write code, highlight lines, switch lessons and run code.
(function (ACT) {
  const esc = (s) => ACT.util.escapeHTML(s);

  // Claude Code's model aliases always point at the newest version of each model; the version
  // actually used is remembered from replies ("claude-opus-5-5" -> "Opus 5.5") and shown in the picker.
  // tutor.rs accepts only these aliases and EFFORTS below (MODELS and EFFORTS there); keep them in step.
  const MODELS = [
    { id: 'opus', name: 'Opus' },
    { id: 'sonnet', name: 'Sonnet' },
    { id: 'haiku', name: 'Haiku' },
    { id: 'fable', name: 'Fable' },
  ];
  let resolved = {};

  function pretty(full) {
    const parts = String(full)
      .replace(/^claude-/, '')
      .replace(/-\d{8}$/, '')
      .split('-');
    const fam = parts.shift() || '';
    return fam.charAt(0).toUpperCase() + fam.slice(1) + (parts.length ? ' ' + parts.join('.') : '');
  }
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

  let root, listEl, inputEl, sendBtn, stopBtn, modelSel, effortSel, statusEl, bannerEl;
  // How a reply moves (review LB14). One request is on its way at a time.
  //   claimed     send(), Retry or a recovery has passed the busy check and is getting the request
  //               ready (`claims`). Nothing else can send meanwhile (ACT-F11).
  //   busy        the reply is arriving in the open course's chat (`busy`). Its actions run when it's
  //               done, and only here, so a busy reply's course is always `track`.
  //   typing      a finished reply is still being typed by the tutor character (`tw`).
  //   background  you left the course while it was claimed or busy (`background`, by request id). It's
  //               saved into its own course's chat when done (a note with Retry if it failed), or becomes
  //               busy again if you go back first (Ashley's decisions, ACT-F03). While its course is
  //               opening, a finished or failed one waits for load() (`opening`, review LB03). A course
  //               has at most one: it can't send another while one is on its way.
  // The tutor is free when nothing is claimed, busy or typing. Whatever waits for that (`whenFreeQueue`)
  // goes when a claim ends (claiming()), a reply finishes or fails, or typing ends; leaving the course
  // forgets it.
  // Saved with a message: `lesson`, the lesson it was asked in, where its code cards apply. `away` means
  // its actions no longer apply (you'd left its lesson or course), and an action's record has `away` when
  // it wasn't carried out, with `lesson` for code (the lesson it's for). `shown` is the course whose chat
  // `messages` holds; null between leaving one and loading the next, so nothing is saved then.
  let track = null; // the open course: { id }
  let messages = [];
  const ROLES = ['user', 'tutor', 'note', 'error'];
  let busy = null; // the reply on its way: { id, msg, prompt, opts, attempts, track, model }
  let claims = 0;
  const background = new Map();
  let backgroundSaves = Promise.resolve();
  let shown = null;
  let courseSeq = 0; // counts leaves: a reply being finished when you left goes to the background (LB04)
  let opening = null;
  let holdSeq = 0;
  const whenFreeQueue = []; // things to do once the tutor is free (ACT-F04)
  let lastFailed = null; // the last request that failed (its error message has a Retry button)
  const failedAway = new Map(); // by course: a failed request whose Retry waits for you to come back
  let tw = null; // the typewriter printing the latest reply (character mode)
  let monaco = null;

  // ---------- parsing the tutor's markup ----------

  function parseAttrs(s) {
    const out = {};
    const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g;
    let m;
    while ((m = re.exec(s || ''))) out[m[1].toLowerCase()] = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4];
    return out;
  }

  // Splits a tutor message into markdown and actions, in order. `streaming` tolerates unfinished pieces.
  function parse(text, streaming) {
    let src = String(text || '');
    let tail = null;
    if (streaming) {
      src = src.replace(/<act[^>]*$/, '');
      // An unclosed fence at the end is code being written right now.
      const fences = [...src.matchAll(/^```.*$/gm)];
      if (fences.length % 2 === 1) {
        const open = fences[fences.length - 1];
        const info = open[0].slice(3).trim();
        tail = { info, code: src.slice(open.index + open[0].length + 1) };
        src = src.slice(0, open.index);
      }
    }
    const found = [];
    const fenceRanges = [];
    const fenceRe = /^```([^\n`]*)\n([\s\S]*?)^```[ \t]*$/gm;
    let m;
    while ((m = fenceRe.exec(src))) {
      fenceRanges.push([m.index, m.index + m[0].length]);
      const info = m[1].trim();
      const lang = info.split(/\s+/)[0] || '';
      const attrs = parseAttrs(info.slice(lang.length));
      if (attrs.file) {
        found.push({
          index: m.index,
          length: m[0].length,
          action: {
            type: 'code',
            lang,
            file: attrs.file,
            apply: attrs.apply || '',
            lines: attrs.lines,
            after: attrs.after,
            text: m[2],
          },
        });
      }
    }
    // Inline code spans (`like this`, or ``with ` inside``): markup quoted in them is shown, not acted on.
    const codeRanges = [];
    const spanRe = /(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
    while ((m = spanRe.exec(src))) {
      const at = m.index;
      if (!fenceRanges.some(([a, b]) => at >= a && at < b)) codeRanges.push([at, at + m[0].length]);
    }
    const quoted = (at) => fenceRanges.concat(codeRanges).some(([a, b]) => at >= a && at < b);
    const tagRe = /<act:([\w-]+)((?:\s+[\w-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'\/>]+))*)\s*\/?>(?:\s*<\/act:\1>)?/g;
    while ((m = tagRe.exec(src))) {
      const at = m.index;
      if (quoted(at)) continue;
      const attrs = parseAttrs(m[2]);
      found.push({ index: at, length: m[0].length, action: Object.assign({ type: m[1].toLowerCase() }, attrs) });
    }
    found.sort((a, b) => a.index - b.index);
    const segs = [];
    let pos = 0;
    for (const f of found) {
      if (f.index > pos) segs.push({ type: 'md', text: src.slice(pos, f.index) });
      segs.push({ type: 'action', action: f.action });
      pos = f.index + f.length;
    }
    if (pos < src.length) segs.push({ type: 'md', text: src.slice(pos) });
    if (tail) {
      const lang = tail.info.split(/\s+/)[0] || '';
      const attrs = parseAttrs(tail.info.slice(lang.length));
      if (attrs.file)
        segs.push({ type: 'action', action: { type: 'code', lang, file: attrs.file, text: tail.code, writing: true } });
      else segs.push({ type: 'md', text: '```' + tail.info + '\n' + tail.code + '\n```' });
    }
    return segs;
  }

  // ---------- markdown ----------

  let markedReady = false;
  function setupMarked() {
    if (markedReady || !window.marked) return;
    markedReady = true;
    // These overrides use marked 12's renderer API, where each method gets plain values (the HTML, the code
    // and its info string, a link's href, title and text). From marked 13 on they get token objects
    // instead: after an upgrade, html() would stop escaping raw HTML (DOMPurify would still remove anything
    // harmful) and links would render as [object Object] (audit ACT-F23). tools/test_render.js checks links
    // and pictures, so it would fail.
    window.marked.use({
      gfm: true,
      breaks: true,
      renderer: {
        html(html) {
          return esc(html);
        },
        code(code, info) {
          const lang = String(info || '').split(/\s+/)[0];
          return `<pre class="snippet"><div class="snippet-lang">${esc(lang || 'text')}</div><code data-lang="${esc(lang)}">${esc(code)}</code></pre>`;
        },
        link(href, title, text) {
          return `<a href="#" data-href="${esc(href || '')}" title="${esc(href || '')}">${text}</a>`;
        },
        // Pictures become links too, so a reply can't make ACT load anything from the web.
        image(href, title, text) {
          return `<a href="#" data-href="${esc(href || '')}" title="${esc(href || '')}">Picture: ${esc(text || href || '')}</a>`;
        },
      },
    });
  }

  // What Markdown may turn into: the elements and attributes marked and the renderer above produce.
  // Anything else (pictures, SVG, forms, styles) is removed.
  const MD_TAGS = [
    'p',
    'br',
    'strong',
    'em',
    'del',
    'code',
    'pre',
    'div',
    'span',
    'blockquote',
    'ul',
    'ol',
    'li',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'hr',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'a',
  ];
  const MD_ATTRS = ['href', 'title', 'class', 'data-href', 'data-lang', 'align', 'start'];
  // The only classes the renderer above gives Markdown. Any other class (or data- attribute) in a reply
  // is removed, so a reply can't dress text up as one of ACT's own chips or buttons (security review S02).
  const MD_CLASSES = new Set(['snippet', 'snippet-lang']);

  // Chat text (the tutor's replies and your messages) becomes HTML only here: marked renders the
  // Markdown, then DOMPurify keeps only what Markdown makes. marked alone isn't enough: after an
  // inline <code> tag it stops escaping the raw text that follows (audit ACT-B01).
  let purifyReady = false;
  function md(text) {
    setupMarked();
    if (!window.marked || !window.DOMPurify) return `<p>${esc(text).replace(/\n/g, '<br>')}</p>`;
    if (!purifyReady) {
      purifyReady = true;
      window.DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
        if (data.attrName === 'class' && !data.attrValue.split(/\s+/).every((c) => !c || MD_CLASSES.has(c)))
          data.keepAttr = false;
      });
    }
    return window.DOMPurify.sanitize(window.marked.parse(text), {
      ALLOWED_TAGS: MD_TAGS,
      ALLOWED_ATTR: MD_ATTRS,
      ALLOW_DATA_ATTR: false,
    });
  }

  function colorize(el) {
    if (!monaco) return;
    el.querySelectorAll('code[data-lang]:not([data-colored])').forEach((c) => {
      const lang = ACT.languages.languageForFence(c.dataset.lang, ACT.app.currentTrackLang());
      c.dataset.colored = '1';
      if (!lang) return;
      monaco.editor
        .colorize(c.textContent, lang, { tabSize: 4 })
        .then((html) => {
          c.innerHTML = html;
        })
        .catch(() => {});
    });
  }

  // ---------- rendering ----------

  function init(m, el) {
    monaco = m;
    root = el;
    root.innerHTML = `
      <div class="chat-head">
        <span class="chat-title">TUTOR</span>
        <span class="chat-spacer"></span>
        <label class="sel" title="Which Claude model the tutor uses"><select class="model-sel">${MODELS.map((x) => `<option value="${x.id}">${x.name}</option>`).join('')}</select></label>
        <label class="sel" title="Effort: how hard Claude thinks before replying. Higher is slower and uses more of your plan."><select class="effort-sel">${EFFORTS.map((e) => `<option value="${e}">${e} effort</option>`).join('')}</select></label>
        <button class="chat-menu" title="More">⋯</button>
      </div>
      <div class="chat-banner" hidden></div>
      <div class="chat-list"></div>
      <div class="chat-status" role="status" aria-live="polite" hidden></div>
      <div class="chat-compose">
        <textarea rows="1" aria-label="Message the tutor"></textarea>
        <button class="send" title="Send (Return)">↑</button>
        <button class="stop" title="Stop the reply" hidden>■</button>
      </div>`;
    listEl = root.querySelector('.chat-list');
    inputEl = root.querySelector('textarea');
    sendBtn = root.querySelector('.send');
    stopBtn = root.querySelector('.stop');
    modelSel = root.querySelector('.model-sel');
    effortSel = root.querySelector('.effort-sel');
    statusEl = root.querySelector('.chat-status');
    bannerEl = root.querySelector('.chat-banner');

    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });
    inputEl.addEventListener('input', grow);
    sendBtn.addEventListener('click', submit);
    // Nothing to do if the reply ended just before the click.
    stopBtn.addEventListener('click', () => busy && ACT.native.call('tutor.stop', { id: busy.id }).catch(() => {}));
    modelSel.addEventListener('change', () => ACT.app.saveSettings({ model: modelSel.value }));
    effortSel.addEventListener('change', () => ACT.app.saveSettings({ effort: effortSel.value }));
    root.querySelector('.chat-menu').addEventListener('click', (e) => menu(e.currentTarget));

    listEl.addEventListener('click', (e) => {
      // Clicking the reply that's being typed shows the rest at once, like a visual novel.
      if (tw && !tw.done && !e.target.closest('button, a, [data-do]') && e.target.closest(`[data-mid="${tw.msgId}"]`)) {
        tw.skip();
        return;
      }
      const a = e.target.closest('a[data-href]');
      if (a) {
        e.preventDefault();
        ACT.native.call('app.openURL', { url: a.dataset.href });
        return;
      }
      const btn = e.target.closest('[data-do]');
      if (btn) handleButton(btn);
    });
    // The chips that aren't <button>s (Run it, a lesson, a highlight, Show all) answer Return and Space too
    // (audit ACT-F12).
    listEl.addEventListener('keydown', (e) => {
      if ((e.key !== 'Enter' && e.key !== ' ') || e.target.tagName === 'BUTTON' || !e.target.matches('[data-do]'))
        return;
      e.preventDefault();
      handleButton(e.target);
    });

    ACT.native.on('tutor.delta', (ev) => {
      if (background.has(ev.id)) background.get(ev.id).msg.text = ev.text;
      if (busy && ev.id === busy.id) {
        busy.msg.text = ev.text;
        renderStreaming();
        setStatus('writing');
        ACT.scene.activity();
      }
    });
    ACT.native.on('tutor.status', (ev) => {
      if (busy && ev.id === busy.id) setStatus(ev.status);
    });
    ACT.native.on('tutor.tool', (ev) => {
      // A web lookup marks its reply in the background too, so a reply you come back to still makes its
      // code wait for your click (audit ACT-B03, review LB01).
      const b = busy && ev.id === busy.id ? busy : background.get(ev.id);
      if (b && /^Web/.test(ev.name)) b.msg.usedWeb = true;
      if (b && b === busy) setStatus('tool', ev);
    });
    ACT.native.on('tutor.done', (ev) => {
      if (background.has(ev.id)) finishInBackground(background.get(ev.id), ev);
      if (busy && ev.id === busy.id) finish(ev);
    });
    ACT.native.on('tutor.error', (ev) => {
      const b = background.get(ev.id);
      if (b) failInBackground(b, ev);
      if (busy && ev.id === busy.id) fail(ev);
    });
  }

  function grow() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + 'px';
  }

  function setSettings(s) {
    resolved = Object.assign({}, s.resolved || {});
    if (MODELS.some((x) => x.id === s.model)) modelSel.value = s.model;
    if (EFFORTS.includes(s.effort)) effortSel.value = s.effort;
    labelModels();
  }

  function labelModels() {
    for (const o of modelSel.options) o.textContent = modelName(o.value);
  }

  function modelName(id) {
    if (!id) return '';
    if (/^claude-/.test(id)) return pretty(id);
    if (resolved[id]) return pretty(resolved[id]);
    const m = MODELS.find((x) => x.id === id);
    return m ? m.name : id;
  }

  // You're leaving the open course (for the course list, or another course): a reply still arriving
  // carries on in the background.
  function leave() {
    stopShowing();
    stopHolding();
  }

  function stopShowing() {
    if (tw) {
      tw.cancel();
      tw = null;
    }
    if (busy) background.set(busy.id, busy);
    busy = null;
    // A failed request's Retry works again when you come back to its course.
    if (lastFailed) failedAway.set(lastFailed.track, lastFailed);
    lastFailed = null;
    shown = null;
    courseSeq++;
    whenFreeQueue.length = 0;
    if (statusEl) statusEl.hidden = true;
    if (sendBtn) updateButtons();
  }

  // The course `id` is being opened (see `opening`). Returns a token for unhold().
  function hold(id) {
    stopHolding();
    opening = id;
    return ++holdSeq;
  }

  // Opening that course was given up: its waiting replies are saved into its chat on disk.
  function unhold(token) {
    if (token === holdSeq) stopHolding();
  }

  function stopHolding() {
    const was = opening;
    opening = null;
    for (const b of [...background.values()]) {
      if (b.track !== was) continue;
      if (b.finished) finishInBackground(b, b.finished.ev, b.finished.ran);
      else if (b.failed) failInBackground(b, b.failed);
    }
  }

  // Waits for replies that finished in the background to be saved into their courses.
  function flushAway() {
    return backgroundSaves;
  }

  function load(t, msgs) {
    stopShowing();
    if (opening === t.id) opening = null;
    else stopHolding();
    track = t;
    // The saved chat (tracks/<course>/chat.json) can be edited by hand. Only messages with a known role
    // and text are shown. Message ids go into the page's markup and pick the message a button acts on,
    // so an id that isn't a plain, unique token gets a new one (security review S03, S04).
    const seen = new Set();
    messages = (Array.isArray(msgs) ? msgs : [])
      .filter((m) => m && typeof m === 'object' && ROLES.includes(m.role) && typeof m.text === 'string')
      .map((m) => {
        if (typeof m.id !== 'string' || !/^[\w-]{1,64}$/.test(m.id) || seen.has(m.id)) m.id = ACT.util.uuid();
        seen.add(m.id);
        if (typeof m.lesson !== 'string') delete m.lesson;
        if (m.actions != null)
          m.actions = Array.isArray(m.actions) ? m.actions.map((r) => (r && typeof r === 'object' ? r : {})) : [];
        return m;
      });
    shown = t.id;
    // A reply asked in this course that was still arriving when you left picks up again. One that
    // finished while the course was opening is added to the chat as a suggestion.
    const finished = [];
    const failed = [];
    for (const [id, b] of background) {
      if (b.track !== t.id) continue;
      if (b.finished) finished.push(b);
      else if (b.failed) failed.push(b);
      else if (!busy) {
        background.delete(id);
        busy = b;
      }
    }
    statusEl.hidden = true;
    renderAll();
    for (const b of finished) finishInBackground(b, b.finished.ev, b.finished.ran);
    // Retry, under a note that a reply didn't arrive, asks again for this course's failed request.
    lastFailed = failedAway.get(t.id) || null;
    failedAway.delete(t.id);
    for (const b of failed) failInBackground(b, b.failed);
    updateButtons();
    if (busy) setStatus('thinking');
  }

  // Draws a message again (after Apply or Run it). One that's still being typed carries on typing in the
  // new bubble: it used to go on, sounds and all, in the old one, no longer on screen (audit ACT-F14).
  function redraw(msg) {
    const el = listEl.querySelector(`[data-mid="${msg.id}"]`);
    if (!el) return;
    const fresh = renderMessage(msg);
    el.replaceWith(fresh);
    if (tw && !tw.done && tw.msgId === msg.id) tw.rebind(fresh.querySelector('.bubble'));
    colorize(fresh);
  }

  function renderAll() {
    listEl.innerHTML = '';
    if (!messages.length)
      listEl.innerHTML = '<div class="chat-empty">Your tutor will say hello when the lesson starts.</div>';
    for (const msg of messages) listEl.appendChild(renderMessage(msg));
    if (tw && !tw.done) {
      const el = listEl.querySelector(`[data-mid="${tw.msgId}"]`);
      if (el) tw.rebind(el.querySelector('.bubble'));
    }
    // The reply that's arriving isn't in `messages` yet: draw what it has so far (review LB13).
    if (busy) renderStreaming();
    colorize(listEl);
    scrollDown(true);
  }

  function renderMessage(msg) {
    const el = document.createElement('div');
    el.dataset.mid = msg.id;
    if (msg.role === 'note') {
      el.className = 'msg note';
      el.innerHTML = `<span>${esc(msg.text)}</span>`;
      return el;
    }
    if (msg.role === 'user') {
      el.className = 'msg user';
      el.innerHTML = `<div class="bubble">${md(msg.text)}</div>${userAvatar()}`;
      return el;
    }
    if (msg.role === 'error') {
      el.className = 'msg error';
      el.innerHTML = `<div class="bubble"><b>The tutor couldn't reply.</b> ${esc(msg.text)}
        ${msg.retry ? '<div class="err-actions"><button data-do="retry">Try again</button></div>' : ''}</div>`;
      return el;
    }
    el.className = 'msg tutor';
    el.innerHTML = `${tutorAvatar()}<div class="bubble">${renderTutorBody(msg, false)}</div>`;
    return el;
  }

  // Avatars: yours (picture, or the first letter of your name, or U) and the tutor's
  // (the character's face, or T for the plain tutor).
  function userAvatar() {
    const u = ACT.app.settings().user || {};
    const pic = ACT.util.imageData(u.avatar);
    if (pic) return `<div class="avatar user-av"><img src="${esc(pic)}" alt=""></div>`;
    return `<div class="avatar user-av">${esc(((u.name || '').trim()[0] || 'U').toUpperCase())}</div>`;
  }
  function tutorAvatar() {
    const c = ACT.app.character();
    if (c) return `<div class="avatar char-av"><img src="${ACT.characters.avatarURL(c)}" alt=""></div>`;
    return '<div class="avatar">T</div>';
  }

  // Re-draws messages after the character or your avatar changes.
  function refresh() {
    if (track) renderAll();
  }

  // Emotes, sound cues and other invisible actions become hidden markers. One that sits inside a
  // sentence stays inside its paragraph (as a placeholder through markdown), so it doesn't split it.
  const KNOWN = new Set(['code', 'highlight', 'run', 'lesson', 'complete', 'add-lesson', 'emote', 'sfx']);
  function isMarker(a) {
    return a.type === 'emote' || a.type === 'sfx' || (a.type === 'highlight' && a.clear) || !KNOWN.has(a.type);
  }

  function renderTutorBody(msg, streaming) {
    const segs = parse(msg.text, streaming);
    let html = '';
    let buf = '';
    const marks = [];
    const flush = () => {
      if (buf.trim().replace(/\uE000\d+\uE001/g, ''))
        html += md(buf).replace(/\uE000(\d+)\uE001/g, (_, k) => marks[+k]);
      else html += (buf.match(/\uE000\d+\uE001/g) || []).map((ph) => marks[+ph.slice(1, -1)]).join('');
      buf = '';
    };
    let i = 0;
    segs.forEach((s, si) => {
      if (s.type === 'md') {
        buf += s.text;
        return;
      }
      const idx = i++;
      const out = renderAction(s.action, msg, idx, streaming);
      if (isMarker(s.action)) {
        const next = segs[si + 1];
        const alone = /(^|\n)[ \t]*$/.test(buf) && (!next || next.type === 'action' || /^[ \t]*(\n|$)/.test(next.text));
        if (alone) {
          flush();
          html += out;
        } else {
          marks.push(out);
          buf += `\uE000${marks.length - 1}\uE001`;
        }
        return;
      }
      flush();
      html += out;
    });
    flush();
    return html || (streaming ? '' : '<p class="dim">(no reply)</p>');
  }

  function lessonShort(id) {
    const l = ACT.app.lessonById(id);
    return l ? `Lesson ${l.number}` : id;
  }

  function lessonTitle(id) {
    const l = ACT.app.lessonById(id);
    return l ? `Lesson ${l.number}: ${l.title}` : id;
  }

  function renderAction(a, msg, idx, streaming) {
    const st = (msg.actions && msg.actions[idx]) || {};
    // An action that failed says so, with why on hover; it used to look done (audit ACT-F20). A failed
    // run has its own chip.
    const failed = (text) => `<span class="chip away" data-act="${idx}" title="${esc(st.error)}">⚠ ${text}</span>`;
    switch (a.type) {
      case 'code': {
        let where = a.lines ? ` · lines ${esc(a.lines)}` : a.after != null ? ` · after line ${esc(a.after)}` : '';
        // Every card's code goes into its reply's lesson (Ashley's decision): one for a lesson that isn't
        // open says which, and lessonChanged() keeps that up to date.
        const forLesson = st.applied ? null : st.lesson || msg.lesson;
        if (forLesson)
          where += `<span class="cc-for"${forLesson === ACT.app.currentLessonId() ? ' hidden' : ''}> · for ${esc(lessonShort(forLesson))}</span>`;
        const lines = String(a.text).replace(/\n$/, '').split('\n').length;
        let state;
        if (a.writing || streaming) state = '<span class="cc-state writing">writing…</span>';
        else if (st.applied) state = `<span class="cc-state ok">✓ In the editor</span>`;
        else if (ACT.app.fileProblem(a.file, msg.lesson))
          state = `<span class="cc-state warn" title="Copy the code (⧉) if you need it.">Can't open this file: ${esc(ACT.app.fileProblem(a.file, msg.lesson))}</span>`;
        else
          state = `<button class="cc-apply" data-do="apply" data-mid="${msg.id}" data-idx="${idx}">Apply to ${esc(a.file)}</button>`;
        return `<div class="codecard ${lines > 14 ? 'long' : ''}" data-act="${idx}"${forLesson ? ` data-lesson="${esc(forLesson)}"` : ''}>
          <div class="cc-head"><span class="cc-file">${esc(a.file)}</span><span class="cc-where">${where}</span><span class="chat-spacer"></span>${state}
          <button class="cc-copy" data-do="copy" data-mid="${msg.id}" data-idx="${idx}">⧉</button></div>
          <pre class="cc-code"><code data-lang="${esc(a.lang || '')}">${esc(String(a.text).replace(/\n$/, ''))}</code></pre>
          ${lines > 14 ? `<div class="cc-more" data-do="expand" role="button" tabindex="0">Show all ${lines} lines</div>` : ''}
        </div>`;
      }
      case 'highlight': {
        if (a.clear) return `<i class="act-ev" data-act="${idx}"></i>`;
        const ln = String(a.lines || '').trim();
        const what = /^\d+$/.test(ln) ? `line ${ln}` : `lines ${ln.replace('-', '–')}`;
        return `<span class="chip hl-${esc(a.color || 'yellow')}" role="button" tabindex="0" data-act="${idx}" data-do="rehighlight" data-mid="${msg.id}" data-idx="${idx}">◧ ${a.file ? esc(a.file) + ' ' : 'Highlighted '}${esc(what)}${a.note ? ': ' + esc(a.note) : ''}</span>`;
      }
      case 'run':
        if (st.held)
          return `<span class="chip" role="button" tabindex="0" data-act="${idx}" data-do="run" data-mid="${msg.id}" data-idx="${idx}" title="The tutor looked something up on the web for this reply, so its code waits for you">▶ Run it</span>`;
        if (st.away)
          return `<span class="chip away" data-act="${idx}" title="You had left the lesson this was for, so it didn't run">▶ Not run</span>`;
        if (st.notRun === 'unavailable')
          return `<span class="chip away" data-act="${idx}">▶ Running isn't available for this course yet</span>`;
        if (st.notRun || st.error)
          return `<span class="chip away" data-act="${idx}" title="The terminal says why">▶ Couldn't run your code</span>`;
        return `<span class="chip" data-act="${idx}">▶ Ran your code</span>`;
      case 'lesson':
        if (st.error) return failed(`Couldn't open ${esc(lessonTitle(a.id))}`);
        return `<span class="chip" role="button" tabindex="0" data-act="${idx}" data-do="lesson" data-id="${esc(a.id || '')}">→ ${esc(lessonTitle(a.id))}</span>`;
      case 'complete':
        if (st.error) return failed(`Couldn't mark ${esc(lessonTitle(a.id))} finished`);
        return `<span class="chip ok" data-act="${idx}">✓ Finished ${esc(lessonTitle(a.id))}</span>`;
      case 'add-lesson':
        if (st.away)
          return `<span class="chip away" data-act="${idx}" title="You had left the course, so this lesson wasn't added">＋ Suggested lesson: ${esc(a.title || '')}</span>`;
        if (st.error) return failed(`Couldn't add the lesson ${esc(a.title || '')}`);
        return `<span class="chip" data-act="${idx}">＋ New lesson: ${esc(a.title || '')}</span>`;
      case 'emote':
      case 'sfx':
        return `<i class="act-ev" data-ev="${a.type}" data-name="${esc(String(a.name || '').toLowerCase())}"></i>`;
      default:
        return '';
    }
  }

  const DOTS = '<span class="typing"><i></i><i></i><i></i></span>';

  // With a tutor character, replies print at visual-novel pace with voice blips (typewriter.js).
  function useTypewriter() {
    return !!ACT.app.character() && ACT.scene.typingOn();
  }

  function renderStreaming() {
    const msg = busy.msg;
    let el = listEl.querySelector(`[data-mid="${msg.id}"]`);
    if (!el) {
      el = renderMessage(msg);
      listEl.appendChild(el);
    }
    const bubble = el.querySelector('.bubble');
    if (useTypewriter()) {
      if (!tw || tw.msgId !== msg.id) startTypewriter(msg, bubble);
      else tw.rebind(bubble);
      // Only whole lines while the reply is arriving, so half-written markdown never flickers.
      let cut = msg.text.slice(0, msg.text.lastIndexOf('\n') + 1);
      if (!cut && msg.text.length > 240) cut = msg.text.slice(0, msg.text.lastIndexOf(' ') + 1);
      const html = cut ? renderTutorBody(Object.assign({}, msg, { text: cut }), true) : '';
      tw.update(html || (tw.n ? tw.html : DOTS), false);
      colorize(bubble);
      return;
    }
    bubble.innerHTML = renderTutorBody(msg, true) || DOTS;
    scrollDown();
  }

  function startTypewriter(msg, bubble) {
    if (tw) tw.cancel();
    const c = ACT.app.character();
    tw = new ACT.Typewriter({
      bubble,
      voice: c ? c.voice : 'female',
      onTalk: (on) => ACT.scene.talk(on),
      onEvent: (ev) => {
        if (ev.type === 'emote') ACT.scene.emote(ev.name);
        else if (ev.type === 'sfx') ACT.scene.sfx(ev.name);
      },
      onProgress: () => scrollDown(),
      onAction: async (idx) => {
        const a = (parse(msg.text, false).filter((s) => s.type === 'action')[idx] || {}).action;
        if (!a) return;
        msg.actions = msg.actions || [];
        msg.actions[idx] = await runAction(a, msg);
        const t = tw;
        if (t && t.msgId === msg.id) {
          t.update(renderTutorBody(msg, false), true, t.runActions);
          colorize(bubble);
        }
        save();
      },
      onDone: () => {
        if (tw && tw.msgId === msg.id) tw = null;
        const el = listEl.querySelector(`[data-mid="${msg.id}"]`);
        if (el && messages.includes(msg)) {
          const fresh = renderMessage(msg);
          el.replaceWith(fresh);
          colorize(fresh);
        }
        scrollDown();
        save();
        ACT.scene.activity();
        flushWhenFree();
      },
    });
    tw.msgId = msg.id;
  }

  // Shows the rest of the reply being typed (and carries out its remaining actions).
  async function skipTyping() {
    if (tw && !tw.done) await tw.skip();
  }

  function scrollDown(force) {
    const near = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 120;
    if (force || near) listEl.scrollTop = listEl.scrollHeight;
  }

  function setStatus(kind, ev) {
    if (!busy) {
      statusEl.hidden = true;
      return;
    }
    let t = 'Tutor is typing';
    if (kind === 'thinking') t = 'Tutor is thinking';
    if (kind === 'tool') {
      const d = ev && ev.detail ? String(ev.detail).split('/').pop() : '';
      if (/Web/.test(ev.name)) t = `Tutor is checking the web${d ? ': ' + d : ''}`;
      else t = `Tutor is looking it up in the library${d ? ': ' + d : ''}`;
    }
    statusEl.hidden = false;
    statusEl.innerHTML = `<span class="typing"><i></i><i></i><i></i></span> ${esc(t)}…`;
  }

  function updateButtons() {
    sendBtn.hidden = !!busy;
    stopBtn.hidden = !busy;
  }

  function banner(html) {
    bannerEl.hidden = !html;
    bannerEl.innerHTML = html || '';
  }

  // ---------- sending ----------

  function submit() {
    const text = inputEl.value.trim();
    if (!text || busy || claims) return;
    inputEl.value = '';
    grow();
    send(text);
  }

  function addMessage(msg) {
    msg.id = msg.id || ACT.util.uuid();
    msg.at = msg.at || Date.now();
    messages.push(msg);
    const empty = listEl.querySelector('.chat-empty');
    if (empty) empty.remove();
    listEl.appendChild(renderMessage(msg));
    colorize(listEl);
    scrollDown(true);
    save();
    return msg;
  }

  function note(text) {
    return addMessage({ role: 'note', text });
  }

  // Sends a message to the tutor. opts.appMessage: it comes from ACT, not the learner (marked [ACT]);
  // opts.note: show this note in the chat instead of the message.
  // Returns false, and sends nothing, if a reply is already on its way.
  async function send(text, opts) {
    opts = Object.assign({}, opts);
    // The check and the claim happen together, before any waiting, so two sends can't both pass.
    if (busy || claims) return false;
    const seq = courseSeq;
    return claiming(async () => {
      ACT.scene.activity();
      await skipTyping();
      if (seq !== courseSeq) return false; // you left the course meanwhile
      if (opts.note) note(opts.note);
      else addMessage({ role: 'user', text, lesson: ACT.app.currentLessonId() });
      const prompt = ACT.app.buildContext() + '\n\n' + (opts.appMessage ? `[ACT] ${text}` : text);
      // The reply belongs to the lesson its context describes.
      opts.origin = { track: track.id, lesson: ACT.app.currentLessonId() };
      return request(prompt, opts);
    });
  }

  // Runs fn (which makes a request) with the tutor claimed; the claim starts at once, before any
  // waiting. When it ends, whatever waited for the tutor goes if it's free (review LB11).
  async function claiming(fn) {
    claims++;
    try {
      return await fn();
    } finally {
      claims--;
      flushWhenFree();
    }
  }

  async function request(prompt, opts) {
    const origin = opts.origin || { track: track.id, lesson: ACT.app.currentLessonId() };
    const seq = courseSeq;
    const st = ACT.app.trackState();
    if (!st.sessionId) {
      st.sessionId = ACT.util.uuid();
      st.sessionStarted = false;
      await ACT.app.saveState();
    }
    const key = ACT.app.personaKey();
    if ((st.personaKey || 'none') !== key) {
      if (st.sessionStarted) {
        st.sessionId = ACT.util.uuid();
        st.sessionStarted = false;
        prompt = recap() + prompt;
      }
      st.personaKey = key;
      await ACT.app.saveState();
    }
    const msg = { role: 'tutor', id: ACT.util.uuid(), at: Date.now(), text: '', lesson: origin.lesson };
    const model = modelSel.value;
    const entry = { id: ACT.util.uuid(), msg, prompt, opts, attempts: opts.attempts || 0, track: origin.track, model };
    // If you left the course while that was saved, the reply comes in the background (review LB04).
    if (seq === courseSeq && shown === origin.track) {
      busy = entry;
      updateButtons();
      setStatus('thinking');
      renderStreaming();
    } else background.set(entry.id, entry);
    try {
      await ACT.native.call('tutor.send', {
        id: entry.id,
        model,
        effort: effortSel.value,
        system: ACT.app.systemPrompt(),
        prompt,
        sessionId: st.sessionId,
        resume: !!st.sessionStarted,
        web: true,
      });
    } catch (e) {
      if (busy === entry) fail({ message: e.message || String(e) });
      else background.delete(entry.id);
    }
    return true;
  }

  async function finish(ev) {
    const b = busy;
    busy = null;
    const seq = courseSeq;
    updateButtons();
    statusEl.hidden = true;
    const msg = b.msg;
    msg.text = ev.text || msg.text;
    msg.model = ev.model || b.model;
    // The picker learns which version an alias means from replies, but only from a model of that
    // family: Claude Code can fall back to another model for a reply (audit ACT-B15). It shows that exact
    // version ("Opus 5.5"), the last one a reply used, even after the alias moves on, until the next reply
    // (Ashley's decision, audit ACT-F26).
    if (ev.model && ev.model.startsWith(`claude-${b.model}-`) && resolved[b.model] !== ev.model) {
      resolved[b.model] = ev.model;
      labelModels();
      ACT.app.saveSettings({ resolved: Object.assign({}, resolved) });
    }
    if (ev.stopped) msg.text += msg.text ? '\n\n_(stopped)_' : '_(stopped)_';
    const st = ACT.app.trackState();
    if (!ev.stopped || msg.text) {
      st.sessionStarted = true;
      await ACT.app.saveState();
    }
    // You left the course while that was saved: the reply goes into its course's chat (review LB04).
    if (seq !== courseSeq) return finishInBackground(b, ev);
    msg.actions = [];
    messages.push(msg);
    if (tw && tw.msgId === msg.id) {
      // The typewriter carries out the actions as it reaches them, then re-renders the message.
      tw.update(renderTutorBody(msg, false), true, !ev.stopped);
      colorize(listEl.querySelector(`[data-mid="${msg.id}"]`) || listEl);
      save();
      return;
    }
    // Text speed "instant": no typing, but the character still takes the reply's last expression
    // and plays its sound cues.
    if (ACT.app.character()) {
      for (const sg of parse(msg.text, false)) {
        if (sg.type !== 'action') continue;
        if (sg.action.type === 'emote') ACT.scene.emote(sg.action.name);
        if (sg.action.type === 'sfx') ACT.scene.sfx(sg.action.name);
      }
    }
    // Carry out the tutor's actions, in order (only once, ever).
    if (!ev.stopped) await runActions(msg);
    // You left while they ran: the reply, with what was done, goes into its course's chat.
    if (seq !== courseSeq) return finishInBackground(b, ev, true);
    const el = listEl.querySelector(`[data-mid="${msg.id}"]`);
    const fresh = renderMessage(msg);
    if (el) el.replaceWith(fresh);
    else listEl.appendChild(fresh);
    colorize(fresh);
    scrollDown();
    save();
    flushWhenFree();
  }

  // A reply that finished after you left its course goes into that course's chat. Its code waits there
  // as a suggestion for its lesson and nothing runs; only "lesson finished" marks are recorded. `ran`:
  // its actions were already carried out, as far as they could be, before you left. If the course is
  // being opened, the reply waits for load(); if it's open again, it goes into the chat you see.
  function finishInBackground(b, ev, ran) {
    if (opening === b.track) {
      b.finished = { ev, ran };
      background.set(b.id, b);
      return;
    }
    background.delete(b.id);
    const msg = b.msg;
    msg.away = true;
    let done = [];
    if (!ran) {
      msg.text = ev.text || msg.text;
      msg.model = ev.model || msg.model;
      const actions = parse(msg.text, false).filter((s) => s.type === 'action');
      msg.actions = actions.map((s) => (s.action.type === 'complete' ? {} : { away: true, lesson: msg.lesson }));
      done = actions.filter((s) => s.action.type === 'complete').map((s) => s.action.id);
    }
    if (shown === b.track) {
      const i = messages.findIndex((m) => m.id === msg.id);
      if (i >= 0) messages[i] = msg;
      else messages.push(msg);
      const el = listEl.querySelector(`[data-mid="${msg.id}"]`);
      const fresh = renderMessage(msg);
      if (el) el.replaceWith(fresh);
      else {
        listEl.querySelector('.chat-empty')?.remove();
        listEl.appendChild(fresh);
      }
      colorize(fresh);
      scrollDown();
      ACT.app.recordReply({ started: !!msg.text, done });
      save();
      return;
    }
    backgroundSaves = backgroundSaves
      .then(() => ACT.app.saveAwayReply(b.track, msg, { started: !!msg.text, done }))
      .catch((e) => console.error(e));
  }

  // A reply for a course you left that failed: that course's chat says so, with Retry (Ashley's decision;
  // it used to be dropped without a word). Like finishInBackground, it waits for load() while the course is
  // opening, goes into the chat you see if the course is open again, or is saved into its chat on disk.
  function failInBackground(b, ev) {
    if (opening === b.track) {
      b.failed = ev;
      background.set(b.id, b);
      return;
    }
    background.delete(b.id);
    const err = {
      role: 'error',
      text: `The tutor's reply didn't arrive. ${ev.message || 'Unknown error'}`,
      retry: true,
      id: ACT.util.uuid(),
      at: Date.now(),
    };
    if (shown === b.track) {
      lastFailed = b;
      messages.push(err);
      listEl.appendChild(renderMessage(err));
      scrollDown();
      save();
      return;
    }
    failedAway.set(b.track, b);
    backgroundSaves = backgroundSaves
      .then(() => ACT.app.saveAwayReply(b.track, err, { started: false, done: [] }))
      .catch((e) => console.error(e));
  }

  // The open lesson changed: a code card for another lesson says which (its Apply goes there).
  function lessonChanged() {
    if (!listEl) return;
    const now = ACT.app.currentLessonId();
    for (const card of listEl.querySelectorAll('.codecard[data-lesson]')) {
      const label = card.querySelector('.cc-for');
      if (label) label.hidden = card.dataset.lesson === now;
    }
  }

  // Saves the chat into the course it belongs to; nothing once you've left it.
  function save() {
    if (shown) ACT.app.saveChat(messages, shown);
  }

  // The tutor is free when no reply is arriving or being typed.
  function isFree() {
    return !busy && !claims && !(tw && !tw.done);
  }

  // Runs fn once the tutor is free (at once if it is). Forgotten if you leave the course.
  function whenFree(fn) {
    if (isFree()) fn();
    else whenFreeQueue.push(fn);
  }

  function flushWhenFree() {
    while (whenFreeQueue.length && isFree()) whenFreeQueue.shift()();
  }

  async function runActions(msg) {
    const segs = parse(msg.text, false).filter((s) => s.type === 'action');
    for (let i = 0; i < segs.length; i++) msg.actions[i] = await runAction(segs[i].action, msg);
    ACT.scene.activity();
  }

  // Whether a reply's actions can still be carried out: you're in the course and lesson it was asked
  // in (an <act:lesson> earlier in the same reply moves it along). Once you've moved, the rest of the
  // reply waits: its code becomes a suggestion for its own lesson, and nothing runs, switches or
  // changes in the lesson you're in (Ashley's decision, audit ACT-F01).
  function stillHere(msg) {
    const here =
      !msg.away && ACT.app.currentTrackId() === track.id && (!msg.lesson || msg.lesson === ACT.app.currentLessonId());
    if (!here) msg.away = true;
    return here;
  }

  // Carries out one of the tutor's actions; returns what to remember about it. After a web lookup
  // (msg.usedWeb), code waits for a click instead of going into the editor or running by itself:
  // what the tutor read could have been written to trick it (Ashley's decision, audit ACT-B03).
  async function runAction(a, msg) {
    const rec = {};
    try {
      const here = stillHere(msg);
      const inCourse = ACT.app.currentTrackId() === track.id;
      if (a.type === 'code') {
        const auto = a.apply ? a.apply === 'auto' : ACT.app.fileIsEmpty(a.file);
        if (ACT.app.fileProblem(a.file, msg.lesson)) rec.badName = true;
        else if (!here) Object.assign(rec, { away: true, lesson: msg.lesson });
        else if (auto && !msg.usedWeb) {
          ACT.app.applyCode(a);
          rec.applied = true;
        }
      } else if (!here && ['highlight', 'run', 'lesson'].includes(a.type)) {
        rec.away = true;
      } else if (a.type === 'highlight') {
        if (a.clear) ACT.editor.clearHighlights(a.file);
        else ACT.editor.highlight(a);
      } else if (a.type === 'run') {
        if (msg.usedWeb) rec.held = true;
        else {
          // It runs the reply's lesson only: not one you switched to while its code was being saved
          // (LB08). A run that didn't happen is recorded, so the chip says so (audit ACT-B15).
          const ran = await ACT.app.run('run', { fromTutor: true, lesson: msg.lesson });
          if (ran === 'moved') {
            msg.away = true;
            rec.away = true;
          } else if (ran !== 'ran') rec.notRun = ran;
        }
      } else if (a.type === 'lesson') {
        await ACT.app.switchLesson(a.id, { fromTutor: true });
        // The rest of the reply is for that lesson. If the switch didn't happen (no such lesson, or you
        // clicked another one meanwhile), the rest waits as suggestions (review LB05).
        if (ACT.app.lessonById(a.id)) msg.lesson = a.id;
        if (ACT.app.currentLessonId() !== a.id) {
          msg.away = true;
          rec.away = true;
        }
      } else if (!inCourse) {
        rec.away = true;
      } else if (a.type === 'complete') {
        // Course progress isn't tied to the open lesson, so it's kept while you're in the course.
        await ACT.app.completeLesson(a.id);
      } else if (a.type === 'add-lesson') {
        // A detour goes after the reply's lesson, unless the tutor said where (review LB09).
        await ACT.app.addLesson(Object.assign({ after: msg.lesson }, a));
      }
    } catch (e) {
      console.error(e);
      rec.error = String(e);
    }
    return rec;
  }

  function fail(ev) {
    const b = busy;
    busy = null;
    if (tw && b && tw.msgId === b.msg.id) {
      tw.cancel();
      tw = null;
    }
    updateButtons();
    statusEl.hidden = true;
    const st = ACT.app.trackState();
    const text = ev.message || 'Unknown error';
    const el = b && listEl.querySelector(`[data-mid="${b.msg.id}"]`);
    if (el) el.remove();
    // The saved conversation is gone, or already exists: recover once by itself.
    if (b && b.attempts < 1 && (ev.code === 'session-missing' || /already in use|already exists/i.test(text))) {
      if (ev.code === 'session-missing') {
        st.sessionId = ACT.util.uuid();
        st.sessionStarted = false;
        b.prompt = recap() + b.prompt;
      } else st.sessionStarted = true;
      claiming(() =>
        ACT.app
          .saveState()
          .then(() => request(b.prompt, Object.assign({}, b.opts, { attempts: b.attempts + 1 })))
          .catch((e) => fail({ message: e.message || String(e) })),
      );
      return;
    }
    if (b && ev.partial) {
      b.msg.text = ev.partial + '\n\n_(cut off)_';
      b.msg.actions = [];
      messages.push(b.msg);
      listEl.appendChild(renderMessage(b.msg));
    }
    let shown = text;
    // The friendly line comes first, with Claude Code's own message after it (audit ACT-B11).
    if (ev.code === 'signed-out') {
      shown = `Claude Code is signed out. ${text}`;
      ACT.app.checkClaude();
    } else if (ev.code === 'busy') shown = `Claude is busy or your plan's limit was reached. ${text}`;
    const err = { role: 'error', text: shown, retry: !!b, id: ACT.util.uuid(), at: Date.now() };
    lastFailed = b;
    messages.push(err);
    listEl.appendChild(renderMessage(err));
    scrollDown(true);
    save();
    flushWhenFree();
  }

  // The recent conversation, for a fresh Claude session (after a tutor change or a lost session).
  function recap() {
    const recent = messages.filter((m) => m.role === 'user' || m.role === 'tutor').slice(-16);
    if (!recent.length) return '';
    return (
      '[ACT] (The conversation so far, carried over from an earlier session:)\n' +
      recent.map((m) => `${m.role === 'user' ? 'Learner' : 'Tutor'}: ${String(m.text).slice(0, 1500)}`).join('\n\n') +
      '\n\n'
    );
  }

  async function handleButton(btn) {
    const what = btn.dataset.do;
    const msg = messages.find((m) => m.id === btn.dataset.mid);
    const idx = +btn.dataset.idx;
    const action = msg ? (parse(msg.text, false).filter((s) => s.type === 'action')[idx] || {}).action : null;
    if (what === 'apply' && action) {
      // The code goes into its reply's lesson, wherever you are now (Ashley's decision).
      const target = ((msg.actions || [])[idx] || {}).lesson || msg.lesson;
      if (target && target !== ACT.app.currentLessonId()) {
        if (!ACT.app.lessonById(target)) return;
        await ACT.app.switchLesson(target);
        if (ACT.app.currentLessonId() !== target) return;
      }
      // A file ACT can't write is refused; the card is drawn again either way, so it says why.
      const applied = ACT.app.applyCode(action);
      msg.actions = msg.actions || [];
      if (applied) msg.actions[idx] = Object.assign({}, msg.actions[idx], { applied: true });
      redraw(msg);
      if (applied) save();
    } else if (what === 'run' && msg) {
      msg.actions[idx] = {};
      redraw(msg);
      save();
      ACT.app.run('run');
    } else if (what === 'copy' && action) {
      navigator.clipboard && navigator.clipboard.writeText(action.text);
    } else if (what === 'rehighlight' && action) {
      ACT.editor.highlight(action);
    } else if (what === 'lesson') {
      ACT.app.switchLesson(btn.dataset.id);
    } else if (what === 'expand') {
      btn.closest('.codecard').classList.remove('long');
      btn.remove();
    } else if (what === 'retry' && lastFailed && !busy && !claims) {
      const b = lastFailed;
      lastFailed = null;
      const el = btn.closest('.msg');
      messages = messages.filter((m) => m.id !== el.dataset.mid);
      el.remove();
      // Claimed like a send, so Return can't send a second request while it gets ready (review LB11).
      claiming(() => request(b.prompt, b.opts));
    }
  }

  function menu(anchor) {
    ACT.app.popupMenu(anchor, [
      { label: 'Start a fresh conversation', run: () => fresh() },
      { label: 'Clear highlights', run: () => ACT.editor.clearHighlights() },
    ]);
  }

  async function fresh() {
    if (busy || claims) return;
    if (
      !(await ACT.ui.confirm(
        'Start a fresh conversation with the tutor? Your lessons and code stay; the tutor forgets this chat.',
        { ok: 'Start Fresh' },
      ))
    )
      return;
    const st = ACT.app.trackState();
    st.sessionId = ACT.util.uuid();
    st.sessionStarted = false;
    await ACT.app.saveState();
    note('New conversation');
  }

  function prefill(text) {
    inputEl.value = text;
    grow();
    inputEl.focus();
    inputEl.setSelectionRange(text.length, text.length);
  }

  ACT.chat = {
    init,
    load,
    send,
    note,
    banner,
    prefill,
    setSettings,
    modelName,
    refresh,
    skipTyping,
    leave,
    hold,
    unhold,
    flushAway,
    whenFree,
    lessonChanged,
    get busy() {
      return !!busy || claims > 0;
    },
    get typing() {
      return !!tw && !tw.done;
    },
    // For tests: the parser for the tutor's markup (tools/test_js.sh) and the Markdown renderer
    // (tools/test_render.js).
    parse,
    md,
  };
})((window.ACT = window.ACT || {}));
