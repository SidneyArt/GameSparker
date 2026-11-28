function createTemplateAudio(button, musicVolume, effectVolume) {
  const music = new Audio(templateAudioSources.music);
  music.loop = true;
  music.preload = 'none';
  music.volume = musicVolume;
  const effects = new Map();
  let started = false;
  let muted = false;

  function playMusic() {
    if (!muted && !document.hidden && music.paused) void music.play().catch(() => {});
  }

  function pauseAudio() {
    music.pause();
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
    play(name, rate = 1) {
      if (muted || document.hidden) return;
      const source = templateAudioSources[name];
      if (!source) return;
      let effect = effects.get(name);
      if (!effect) {
        effect = new Audio(source);
        effect.volume = effectVolume;
        effects.set(name, effect);
      }
      effect.currentTime = 0;
      effect.playbackRate = rate;
      void effect.play().catch(() => {});
    },
  };
}
