function createTemplateAudio(button, musicVolume, effectVolume, ambience = {}) {
  const music = new Audio(templateAudioSources.music);
  music.loop = true;
  music.preload = 'none';
  music.volume = musicVolume;
  const effects = new Map();
  const loops = new Map([['music', music]]);
  const suspended = new Set();
  for (const [name, volume] of Object.entries(ambience)) {
    if (!templateAudioSources[name]) continue;
    const audio = new Audio(templateAudioSources[name]);
    audio.loop = true;
    audio.preload = 'none';
    audio.volume = volume;
    loops.set(name, audio);
  }
  let started = false;
  let muted = false;

  function playMusic() {
    if (muted || document.hidden) return;
    for (const [name, loop] of loops) if (!suspended.has(name) && loop.paused) void loop.play().catch(() => {});
  }

  function pauseAudio() {
    for (const loop of loops.values()) loop.pause();
    for (const effect of effects.values()) effect.pause();
  }

  function startFromInteraction(event) {
    if (!event.isTrusted || button.contains(event.target)) return;
    started = true;
    playMusic();
  }

  for (const event of ['pointerup', 'click', 'keydown']) {
    document.addEventListener(event, startFromInteraction, { capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseAudio();
    else if (started) playMusic();
  });
  button.addEventListener('click', () => {
    muted = !muted;
    started = true;
    button.setAttribute('aria-pressed', String(muted));
    button.title = muted ? '取消静音' : '静音';
    if (muted) pauseAudio();
    else playMusic();
  });

  return {
    setLoopActive(name, active) {
      if (active) {
        suspended.delete(name);
        if (started) playMusic();
      } else {
        suspended.add(name);
        loops.get(name)?.pause();
      }
    },
    play(name, rate = 1, volume = effectVolume) {
      if (muted || document.hidden) return;
      const source = templateAudioSources[name];
      if (!source) return;
      let effect = effects.get(name);
      if (!effect) {
        effect = new Audio(source);
        effects.set(name, effect);
      }
      effect.volume = volume;
      effect.currentTime = 0;
      effect.playbackRate = rate;
      void effect.play().catch(() => {});
    },
  };
}
