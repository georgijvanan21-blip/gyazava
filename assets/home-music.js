(() => {
  const audio = document.getElementById('homeMusic');
  const dock = document.getElementById('homeMusicDock');
  const toggle = document.getElementById('homeMusicToggle');
  const mute = document.getElementById('homeMusicMute');
  const volume = document.getElementById('homeMusicVolume');
  const status = document.getElementById('homeMusicStatus');
  if (!audio || !dock || !toggle || !mute || !volume || !status) return;

  audio.volume = Number(volume.value || 0.35);
  audio.loop = true;

  function updateUi(message) {
    const playing = !audio.paused && !audio.ended;
    toggle.textContent = playing ? 'Ⅱ' : '▶';
    toggle.setAttribute('aria-label', playing ? 'Приостановить музыку' : 'Включить музыку');
    mute.textContent = audio.muted || audio.volume === 0 ? '×' : '♫';
    mute.setAttribute('aria-label', audio.muted || audio.volume === 0 ? 'Включить звук' : 'Выключить звук');
    if (message) status.textContent = message;
    else if (playing) status.textContent = 'Сейчас играет';
    else if (audio.paused) status.textContent = 'Музыка приостановлена';
  }

  let gestureHandlerActive = true;
  const removeGestureHandlers = () => {
    if (!gestureHandlerActive) return;
    gestureHandlerActive = false;
    document.removeEventListener('pointerdown', startAfterGesture, true);
    document.removeEventListener('keydown', startAfterGesture, true);
  };

  async function startPlayback() {
    try {
      await audio.play();
      removeGestureHandlers();
      updateUi('Сейчас играет');
      return true;
    } catch (error) {
      updateUi('Нажмите на страницу, чтобы включить');
      return false;
    }
  }

  function startAfterGesture(event) {
    if (event && event.target && dock.contains(event.target)) return;
    if (audio.paused) startPlayback();
  }

  document.addEventListener('pointerdown', startAfterGesture, true);
  document.addEventListener('keydown', startAfterGesture, true);

  toggle.addEventListener('click', async () => {
    if (audio.paused) await startPlayback();
    else { audio.pause(); updateUi('Музыка приостановлена'); }
  });

  mute.addEventListener('click', () => {
    audio.muted = !audio.muted;
    if (!audio.muted && audio.volume === 0) {
      audio.volume = 0.35;
      volume.value = '0.35';
    }
    updateUi();
  });

  volume.addEventListener('input', () => {
    audio.volume = Number(volume.value);
    audio.muted = audio.volume === 0;
    updateUi();
  });

  audio.addEventListener('play', () => updateUi('Сейчас играет'));
  audio.addEventListener('pause', () => updateUi('Музыка приостановлена'));
  audio.addEventListener('error', () => updateUi('Не удалось загрузить аудиофайл'));

  // Попытка автозапуска. Браузер может запретить звук до первого действия пользователя.
  startPlayback();

  // Музыка существует только на главной странице и останавливается при уходе с неё.
  window.addEventListener('pagehide', () => audio.pause(), { once: true });
})();
