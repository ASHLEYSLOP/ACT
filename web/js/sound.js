// Sound effects (from Ace Attorney, in web/sfx). Web Audio keeps the dialogue blips tight;
// each sound is loaded once and can overlap itself.
(function (ACT) {
  let ctx = null;
  const buffers = {};
  const loading = {};
  let settings = { enabled: true, volume: 0.7, blips: true };

  function context() {
    if (!ctx) ctx = new AudioContext();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function load(name) {
    if (buffers[name]) return Promise.resolve(buffers[name]);
    if (loading[name]) return loading[name];
    const c = context();
    loading[name] = fetch(`sfx/${name}.wav`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      // The promise form only: given callbacks too, WebKit also rejects the promise it returns, and
      // nothing handled that when a file wasn't a sound (review FR09).
      .then((data) => c.decodeAudioData(data))
      .then((buf) => {
        buffers[name] = buf;
        return buf;
      })
      .catch((e) => {
        // A sound that didn't load plays nothing, and is tried again next time (audit ACT-F20).
        console.warn(`Couldn't load the sound ${name}: ${e?.message || e}`);
        delete loading[name];
        return null;
      });
    return loading[name];
  }

  function play(name, opts) {
    opts = opts || {};
    if (!settings.enabled) return;
    const c = context();
    const go = (buf) => {
      if (!buf) return;
      const src = c.createBufferSource();
      src.buffer = buf;
      const gain = c.createGain();
      gain.gain.value = Math.max(0, Math.min(1, (opts.volume == null ? 1 : opts.volume) * settings.volume));
      src.connect(gain).connect(c.destination);
      src.start();
    };
    if (buffers[name]) go(buffers[name]);
    else load(name).then(go);
  }

  // One dialogue blip, for the speaker's voice ("female" or "male").
  function blip(voice) {
    if (!settings.blips) return;
    play(voice === 'male' ? 'blipmale' : 'blipfemale', { volume: 0.55 });
  }

  function configure(s) {
    settings = Object.assign(settings, s || {});
  }

  function preload(names) {
    names.forEach(load);
  }

  // Browsers start audio only after the first click or key press.
  ['mousedown', 'keydown'].forEach((t) => document.addEventListener(t, () => context(), { once: true, capture: true }));

  ACT.sound = { play, blip, configure, preload };
})((window.ACT = window.ACT || {}));
