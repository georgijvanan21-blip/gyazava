(() => {
  'use strict';

  const inventoryRoot = document.getElementById('inventory');
  const inventory = [...document.querySelectorAll('.candle-choice')];
  const sockets = [...document.querySelectorAll('.socket')];
  const note = document.getElementById('selectionNote');
  const placedCount = document.getElementById('placedCount');
  const litCount = document.getElementById('litCount');
  const lightAll = document.getElementById('lightAll');
  const reset = document.getElementById('resetCandles');
  const toast = document.getElementById('toast');
  const state = Array(9).fill(null);
  let selected = null;
  let toastTimer = 0;
  let pointerGesture = null;
  let dragGhost = null;
  let dropTarget = null;
  let suppressNextSocketClick = null;
  const DRAG_THRESHOLD = 8;

  function announce(message) {
    note.textContent = message;
    toast.textContent = message;
    toast.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2600);
  }

  function candleNumber(id) {
    return String(id + 1).padStart(2, '0');
  }

  function isCandlePlaced(id) {
    return state.some(item => item && item.id === id);
  }

  function update() {
    const placed = state.filter(Boolean).length;
    const lit = state.filter(item => item && item.lit).length;
    placedCount.textContent = `${placed} / 9`;
    litCount.textContent = String(lit);
    lightAll.disabled = placed === 0 || lit === placed;

    inventory.forEach(button => {
      const id = Number(button.dataset.candle);
      const used = isCandlePlaced(id);
      button.disabled = used;
      button.setAttribute('aria-pressed', String(selected === id));
      button.setAttribute('aria-grabbed', String(Boolean(pointerGesture && pointerGesture.id === id && pointerGesture.dragging)));
      button.title = used
        ? 'Эта свеча уже установлена'
        : `Перетащить трубу СБТ ${candleNumber(id)} в свободное гнездо`;
    });

    sockets.forEach((button, index) => {
      const item = state[index];
      button.classList.toggle('occupied', Boolean(item));
      button.classList.toggle('lit', Boolean(item && item.lit));
      button.innerHTML = item
        ? `<span class="pipe" aria-hidden="true"><span class="pipe-coupling"></span><span class="pipe-base"></span><span class="flame"></span></span><span class="socket-well"></span><span class="socket-number">${candleNumber(index)}</span>`
        : `<span class="socket-well"></span><span class="socket-number">${candleNumber(index)}</span>`;
      button.setAttribute('aria-label', item
        ? `Гнездо ${index + 1}: труба СБТ ${candleNumber(item.id)}, ${item.lit ? 'горит; нажмите, чтобы погасить' : 'не горит; нажмите, чтобы зажечь'}`
        : `Пустое гнездо ${index + 1}; сюда можно перетащить свечу`);
      button.classList.toggle('done', Boolean(item));
    });
  }

  function clearDropTarget() {
    if (dropTarget) {
      dropTarget.classList.remove('drag-over', 'drop-invalid');
      dropTarget = null;
    }
  }

  function cleanupDrag() {
    clearDropTarget();
    if (dragGhost) {
      dragGhost.remove();
      dragGhost = null;
    }
    if (pointerGesture && pointerGesture.button) {
      pointerGesture.button.classList.remove('drag-source');
      pointerGesture.button.setAttribute('aria-grabbed', 'false');
    }
    inventoryRoot.classList.remove('is-dragging');
    pointerGesture = null;
  }

  function createDragGhost(id, x, y) {
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.innerHTML = '<span class="mini-pipe"></span><span>СБТ · ' + candleNumber(id) + '</span>';
    document.body.appendChild(ghost);
    dragGhost = ghost;
    moveDragGhost(x, y);
  }

  function moveDragGhost(x, y) {
    if (dragGhost) {
      dragGhost.style.left = `${x}px`;
      dragGhost.style.top = `${y}px`;
    }

    clearDropTarget();
    const element = document.elementFromPoint(x, y);
    const candidate = element && element.closest ? element.closest('.socket') : null;
    if (candidate && sockets.includes(candidate)) {
      dropTarget = candidate;
      const slot = Number(candidate.dataset.slot);
      candidate.classList.add(state[slot] ? 'drop-invalid' : 'drag-over');
    }
  }

  function selectCandle(id) {
    if (isCandlePlaced(id)) return;
    selected = selected === id ? null : id;
    update();
    announce(selected === null
      ? 'Выбор отменён.'
      : `Выбрана труба СБТ ${candleNumber(id)}. Теперь нажми на свободное гнездо или перетащи трубу туда.`);
  }

  function placeCandle(id, slot) {
    if (slot < 0 || slot >= state.length || state[slot]) return false;
    if (isCandlePlaced(id)) return false;
    state[slot] = { id, lit: false };
    selected = null;
    update();
    announce(`Труба СБТ ${candleNumber(id)} установлена в гнездо ${slot + 1}. Нажми на неё, чтобы зажечь.`);
    return true;
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const button = event.currentTarget;
    if (button.disabled) return;
    const id = Number(button.dataset.candle);
    pointerGesture = {
      id,
      button,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false
    };
  }

  function onPointerMove(event) {
    if (!pointerGesture || event.pointerId !== pointerGesture.pointerId) return;
    const dx = event.clientX - pointerGesture.startX;
    const dy = event.clientY - pointerGesture.startY;
    if (!pointerGesture.dragging && Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
      pointerGesture.dragging = true;
      pointerGesture.button.classList.add('drag-source');
      pointerGesture.button.setAttribute('aria-grabbed', 'true');
      inventoryRoot.classList.add('is-dragging');
      createDragGhost(pointerGesture.id, event.clientX, event.clientY);
      announce(`Перетаскивается труба СБТ ${candleNumber(pointerGesture.id)}. Отпусти её над свободным гнездом.`);
    }
    if (pointerGesture.dragging) {
      if (event.cancelable) event.preventDefault();
      moveDragGhost(event.clientX, event.clientY);
    }
  }

  function onPointerUp(event) {
    if (!pointerGesture || event.pointerId !== pointerGesture.pointerId) return;
    const gesture = pointerGesture;
    if (gesture.dragging) {
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const target = element && element.closest ? element.closest('.socket') : null;
      const slot = target && sockets.includes(target) ? Number(target.dataset.slot) : -1;
      const placed = placeCandle(gesture.id, slot);
      if (target && sockets.includes(target)) {
        // Browsers may synthesize a click after pointerup; consume only that drop click.
        suppressNextSocketClick = target;
        window.setTimeout(() => {
          if (suppressNextSocketClick === target) suppressNextSocketClick = null;
        }, 0);
      }
      if (!placed) {
        announce(slot >= 0
          ? 'Это гнездо уже занято. Перетащи трубу в свободное гнездо.'
          : 'Свеча не установлена: отпусти трубу над одним из девяти гнёзд.');
      }
    } else {
      // A short tap selects the candle; keyboard users have the same fallback below.
      selectCandle(gesture.id);
    }
    cleanupDrag();
  }

  function onPointerCancel(event) {
    if (!pointerGesture || event.pointerId !== pointerGesture.pointerId) return;
    const wasDragging = pointerGesture.dragging;
    cleanupDrag();
    if (wasDragging) announce('Перетаскивание отменено. Свеча возвращена в арсенал.');
  }

  inventory.forEach(button => {
    button.addEventListener('pointerdown', onPointerDown);
    // Native click remains available for keyboard activation (Enter/Space).
    button.addEventListener('click', event => {
      if (event.detail !== 0) return;
      selectCandle(Number(button.dataset.candle));
    });
  });

  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('blur', () => {
    if (pointerGesture) {
      const wasDragging = pointerGesture.dragging;
      cleanupDrag();
      if (wasDragging) announce('Перетаскивание отменено. Свеча возвращена в арсенал.');
    }
  });

  sockets.forEach((button, index) => button.addEventListener('click', () => {
    // Suppress only the synthetic click generated on the exact drop target.
    if (suppressNextSocketClick === button) {
      suppressNextSocketClick = null;
      return;
    }
    const current = state[index];
    if (current) {
      current.lit = !current.lit;
      update();
      announce(current.lit
        ? `Свеча-СБТ в гнезде ${index + 1} зажжена.`
        : `Свеча-СБТ в гнезде ${index + 1} погашена.`);
      return;
    }
    if (selected === null) {
      announce('Сначала выбери трубу СБТ в арсенале или перетащи её в свободное гнездо.');
      return;
    }
    placeCandle(selected, index);
  }));

  lightAll.addEventListener('click', () => {
    let changed = 0;
    state.forEach(item => { if (item && !item.lit) { item.lit = true; changed++; } });
    update();
    announce(changed ? `Зажжено свечей: ${changed}.` : 'Все установленные свечи уже горят.');
  });

  reset.addEventListener('click', () => {
    state.fill(null);
    selected = null;
    cleanupDrag();
    update();
    announce('Подсвечник очищен. Можно начать заново.');
  });

  document.getElementById('year').textContent = new Date().getFullYear();
  update();
})();
