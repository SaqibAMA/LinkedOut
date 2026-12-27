(() => {
  if (globalThis.LinkedInSwipe) return;

  const PAGE_SIZE = 40;
  const PREFETCH_BELOW = 10;
  const UNDO_MS = 5000;
  const SEEK_OVERLAP = 5;
  const REMOVAL_GAP_MS = 2000;
  const HOST_ID = 'linkedout-host';

  const storage = globalThis.chrome?.storage?.local ?? { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  let deck = [];
  let queue = [];
  let history = [];
  const seen = new Set();
  const kept = new Set();
  const removed = new Set();
  const details = new Map();
  const cards = new Map();

  let cursor = 0;
  let pool = null;
  let newest = null;
  let frontier = null;
  let catchingUp = false;
  let seeking = false;
  let restored = false;
  let loading = false;
  let loadFailed = false;
  let reachedEnd = false;
  let removing = null;
  let sending = false;
  let sendTimer;
  let lastRemovalAt = 0;
  let error = null;
  let fetchingDetails = false;
  let drag = null;
  let toastEntry = null;
  let panelKey = null;
  let celebrated = false;

  document.getElementById(HOST_ID)?.remove();
  const host = document.createElement('div');
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <dialog tabindex="-1" aria-label="LinkedOut">
      <header>
        <div class="brand">
          <svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="12"/><path d="M16 15h-3a6 6 0 0 0 0 12h3M24 11h3a6 6 0 0 1 0 12h-3"/></svg>
          <span>LinkedOut</span>
        </div>
        <div class="counts">
          <span class="count left" data-ref="left" hidden><b data-ref="leftCount"></b> left</span>
          <span class="count removed"><b data-ref="removedCount">0</b> removed</span>
          <span class="count kept"><b data-ref="keptCount">0</b> kept</span>
        </div>
        <button class="close" data-ref="close" aria-label="Close LinkedOut"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
        <progress data-ref="progress" aria-label="Connections gone through" hidden></progress>
        <div class="toast" data-ref="toast" hidden>
          <span data-ref="toastText"></span>
          <button data-ref="toastUndo">Undo</button>
          <i data-ref="toastBar"></i>
        </div>
      </header>
      <main data-ref="stage">
        <section class="panel" data-ref="panel" hidden>
          <div class="badge" data-ref="badge" aria-hidden="true"></div>
          <h2 data-ref="panelTitle"></h2>
          <p data-ref="panelText"></p>
          <button data-ref="panelAction"></button>
        </section>
      </main>
      <footer>
        <div class="controls">
          <button class="remove" data-ref="remove" aria-label="Remove connection"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg></button>
          <button class="undo" data-ref="undo" aria-label="Undo last swipe"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4L3 9l5 5M4 9h10a6 6 0 0 1 0 12h-3"/></svg></button>
          <button class="keep" data-ref="keep" aria-label="Keep connection"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21C5 15.5 2 12 2 8a5 5 0 0 1 10-1.5A5 5 0 0 1 22 8c0 4-3 7.5-10 13z"/></svg></button>
        </div>
        <p class="hint"><kbd>&larr;</kbd> Remove <kbd>Z</kbd> Undo <kbd>&rarr;</kbd> Keep</p>
      </footer>
      <div class="status" role="status" data-ref="status"></div>
    </dialog>`;
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = globalThis.chrome?.runtime?.getURL ? chrome.runtime.getURL('src/app.css') : '../src/app.css';
  root.prepend(stylesheet);
  document.documentElement.append(host);

  const dialog = root.querySelector('dialog');
  const ui = Object.fromEntries([...root.querySelectorAll('[data-ref]')].map((el) => [el.dataset.ref, el]));
  const isOpen = () => dialog.open && dialog.isConnected;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // A removal landing while a page is being listed shifts server offsets and skips someone, so the two never overlap.
  let lock = Promise.resolve();
  const exclusive = (task) => {
    const run = lock.then(task);
    lock = run.catch(() => {});
    return run;
  };

  const persist = async (method, value) => {
    try {
      await storage[method](value);
    } catch {
      error = { title: 'Could not save that', text: 'Reload this LinkedIn page before you carry on, or your choices may be forgotten.' };
      render();
    }
  };

  // Everyone connected between newest and frontier is kept, removed, or listed in undecided.
  const point = () => ({
    point: {
      newest,
      frontier,
      cursor,
      undecided: [...(removing ? [removing] : []), ...queue.map((entry) => entry.connection), ...deck],
    },
  });

  async function restore() {
    const saved = await storage.get(null);
    for (const key of Object.keys(saved)) {
      if (key.startsWith('kept:')) kept.add(key.slice(5));
      if (key.startsWith('removed:')) removed.add(key.slice(8));
    }
    if (saved.point) {
      ({ newest, frontier, cursor } = saved.point);
      deal(saved.point.undecided.filter(({ id }) => !removed.has(String(id))));
      catchingUp = seeking = true;
    }
    restored = true;
    render();
  }

  function deal(connections) {
    for (const connection of connections) {
      if (seen.has(connection.id)) continue;
      seen.add(connection.id);
      if (!kept.has(String(connection.id))) deck.push(connection);
    }
  }

  async function catchUp() {
    const fresh = [];
    for (let start = 0; ; ) {
      const page = await LinkedInApi.listConnections({ start, count: PAGE_SIZE });
      const added = page.filter(({ connectedAt }) => connectedAt > newest);
      fresh.push(...added);
      start += page.length;
      if (added.length < page.length || !page.length) break;
      await sleep(400);
    }
    cursor += fresh.length;
    newest = fresh[0]?.connectedAt ?? newest;
    deal(fresh);
    catchingUp = false;
  }

  async function nextPage() {
    let start = seeking ? Math.max(0, cursor - SEEK_OVERLAP) : cursor;
    let page = await LinkedInApi.listConnections({ start, count: PAGE_SIZE });
    while (seeking && start > 0 && !(page[0]?.connectedAt > frontier)) {
      await sleep(400);
      start = Math.max(0, start - PAGE_SIZE);
      page = await LinkedInApi.listConnections({ start, count: PAGE_SIZE });
    }
    seeking = false;
    cursor = start + page.length;
    newest ??= page[0]?.connectedAt ?? null;
    frontier = page.at(-1)?.connectedAt ?? frontier;
    deal(page);
    return page;
  }

  async function load() {
    if (loading || reachedEnd || loadFailed) return;
    loading = true;
    render();
    try {
      if (!restored) await restore();
      if (catchingUp) {
        await exclusive(catchUp);
        persist('set', point());
        render();
      }
      while (isOpen() && !reachedEnd && deck.length < PREFETCH_BELOW) {
        const page = await exclusive(nextPage);
        reachedEnd = page.length === 0;
        persist('set', point());
        render();
        if (!reachedEnd && page.every(({ id }) => kept.has(String(id)))) await sleep(400);
      }
    } catch (reason) {
      loadFailed = reason?.message || 'Check that you are signed in to LinkedIn, then try again.';
    }
    loading = false;
    render();
  }

  async function countPool() {
    if (pool !== null || !restored || loadFailed) return;
    try {
      await exclusive(async () => {
        pool = (await LinkedInApi.countConnections()) + removed.size;
      });
    } catch {
      return;
    }
    render();
  }

  function scheduleRemoval() {
    clearTimeout(sendTimer);
    if (sending || !queue.length) return;
    sendTimer = setTimeout(sendRemoval, Math.max(0, queue[0].due - Date.now(), lastRemovalAt + REMOVAL_GAP_MS - Date.now()));
  }

  async function sendRemoval() {
    sending = true;
    await exclusive(async () => {
      if (!isOpen() || !queue.length || queue[0].due > Date.now()) return;
      const entry = queue.shift();
      const { connection } = entry;
      history.splice(0, history.indexOf(entry) + 1);
      removing = connection;
      render();
      let outcome = {};
      try {
        await LinkedInApi.removeConnection(connection);
        removed.add(String(connection.id));
        outcome = { [`removed:${connection.id}`]: Date.now() };
        announce(`Removed ${connection.name}.`);
      } catch (reason) {
        error = { title: `Could not remove ${connection.name}`, text: reason?.message || 'LinkedIn did not accept the removal.' };
        returnToDeck([entry, ...queue]);
      }
      // A failed call may still have gone through. Stepping back once either way costs one duplicate at most.
      cursor = Math.max(0, cursor - 1);
      removing = null;
      persist('set', { ...outcome, ...point() });
      lastRemovalAt = Date.now();
    });
    sending = false;
    scheduleRemoval();
    render();
  }

  function returnToDeck(entries) {
    clearTimeout(sendTimer);
    queue = [];
    history = history.filter((entry) => !entries.includes(entry));
    deck.unshift(...entries.map((entry) => entry.connection));
  }

  function swipe(keep) {
    if (!isOpen() || error || drag || !deck.length) return;
    const connection = deck.shift();
    const entry = { connection, keep, due: Date.now() + UNDO_MS };
    history.push(entry);
    if (keep) {
      kept.add(String(connection.id));
      persist('set', { [`kept:${connection.id}`]: Date.now(), ...point() });
    } else {
      queue.push(entry);
      scheduleRemoval();
    }
    const card = cards.get(connection.id);
    cards.delete(connection.id);
    card.inert = true;
    card.classList.add('flying');
    card.style.setProperty('--pull', keep ? 1 : -1);
    const side = keep ? 1 : -1;
    const from = card.style.transform || 'none';
    card.animate(
      calm.matches
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ transform: from }, { transform: `translate(${side * (innerWidth / 2 + 420)}px, 40px) rotate(${side * 28}deg)` }],
      { duration: calm.matches ? 120 : 380, easing: 'ease-in', fill: 'forwards' },
    ).finished.finally(() => card.remove());
    render();
    announce(`${keep ? 'Kept' : 'Removing'} ${connection.name}${keep ? '' : ' in 5 seconds. Press Z to undo'}.${deck.length ? ` Next: ${deck[0].name}.` : ''}`);
    load();
  }

  function undo(entry) {
    if (!isOpen() || error || drag || !history.includes(entry)) return;
    history.splice(history.indexOf(entry), 1);
    const { connection } = entry;
    if (entry.keep) {
      kept.delete(String(connection.id));
    } else {
      queue.splice(queue.indexOf(entry), 1);
      scheduleRemoval();
    }
    deck.unshift(connection);
    // Saved before the keep is erased: a refresh between the two writes must not lose this person.
    persist('set', point());
    if (entry.keep) persist('remove', `kept:${connection.id}`);
    render();
    if (!calm.matches) {
      const side = entry.keep ? 1 : -1;
      cards.get(connection.id).animate(
        [{ transform: `translate(${side * innerWidth}px, 40px) rotate(${side * 28}deg)` }, { transform: 'none' }],
        { duration: 380, easing: 'cubic-bezier(.2, .9, .3, 1.1)' },
      );
    }
    announce(`${connection.name} is back on the deck.`);
  }

  function announce(message) {
    ui.status.textContent = message;
  }

  function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function createCard(connection) {
    const card = element('article', 'card');
    const photo = element('div', 'photo');
    const words = connection.name.trim().split(/\s+/);
    const initials = [words[0], words.length > 1 ? words.at(-1) : ''].map((word) => [...word][0] ?? '').join('');
    photo.dataset.tone = connection.name.length % 4;
    photo.append(element('span', 'initials', initials.toUpperCase()));
    if (connection.photoUrl) {
      const img = element('img', '');
      img.alt = '';
      img.onerror = () => img.remove();
      img.src = connection.photoUrl;
      photo.append(img);
    }
    const intro = element('div', 'intro');
    const heading = element('h2', '');
    const link = element('a', '', connection.name);
    if (connection.profileUrl?.startsWith('https://')) {
      link.href = connection.profileUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `${connection.name}, open profile in a new tab`);
    }
    heading.append(link);
    intro.append(heading);
    if (connection.connectedAt) {
      const since = new Date(connection.connectedAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
      intro.append(element('p', '', `Connected ${since}`));
    }
    photo.append(element('span', 'stamp keep', 'Keep'), element('span', 'stamp remove', 'Remove'));

    const facts = element('div', 'facts');
    facts.append(intro);
    if (connection.headline) facts.append(element('p', 'tagline', connection.headline));
    for (const [key, label] of [['work', 'Works at'], ['school', 'Studied at']]) {
      const row = element('div', `fact ${key}`);
      const value = element('span', 'value');
      value.append(element('span', 'skeleton'));
      row.append(element('span', 'label', label), value);
      facts.append(row);
    }
    card.append(photo, facts);
    card.addEventListener('dragstart', (event) => event.preventDefault());
    card.addEventListener('pointerdown', startDrag);
    card.addEventListener('pointermove', moveDrag);
    card.addEventListener('pointerup', endDrag);
    card.addEventListener('pointercancel', endDrag);
    return card;
  }

  function fillDetails(connection) {
    const card = cards.get(connection.id);
    const found = details.get(connection.id);
    if (!card || !found) return;
    const work = [found.company, found.title].filter(Boolean);
    card.querySelector('.work .value').replaceChildren(
      element('b', '', work[0] || 'Not listed'),
      ...(work[1] ? [element('small', '', work[1])] : []),
    );
    card.querySelector('.school .value').replaceChildren(element('b', '', found.school || 'Not listed'));
  }

  async function fetchDetails() {
    const connection = deck.slice(0, 3).find(({ id }) => !details.has(id));
    if (fetchingDetails || !isOpen() || !connection) return;
    fetchingDetails = true;
    details.set(connection.id, null);
    details.set(connection.id, await LinkedInApi.getDetails(connection).catch(() => ({})));
    fetchingDetails = false;
    fillDetails(connection);
    fetchDetails();
  }

  function startDrag(event) {
    if (drag || error || event.button !== 0 || !event.isPrimary || event.currentTarget !== cards.get(deck[0]?.id)) return;
    drag = { card: event.currentTarget, connection: deck[0], x: event.clientX, y: event.clientY, moved: false, samples: [] };
  }

  function moveDrag(event) {
    if (drag?.card !== event.currentTarget) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      drag.moved = true;
      drag.card.setPointerCapture(event.pointerId);
      drag.card.classList.add('dragging');
    }
    drag.samples = [...drag.samples.filter((sample) => event.timeStamp - sample.at < 100), { at: event.timeStamp, x: event.clientX }];
    drag.card.style.transform = `translate(${dx}px, ${dy * 0.4}px) rotate(${dx / 18}deg)`;
    drag.card.style.setProperty('--pull', Math.max(-1, Math.min(1, dx / 110)));
  }

  function endDrag(event) {
    if (drag?.card !== event.currentTarget) return;
    const { card, connection, moved, samples, x } = drag;
    drag = null;
    card.classList.remove('dragging');
    const dx = event.clientX - x;
    const recent = samples.filter((sample) => event.timeStamp - sample.at < 100);
    const velocity = recent.length > 1 ? (recent.at(-1).x - recent[0].x) / Math.max(1, event.timeStamp - recent[0].at) : 0;
    const flung = Math.abs(dx) > 30 && Math.abs(velocity) > 0.5 && Math.sign(velocity) === Math.sign(dx);
    const far = Math.abs(dx) > Math.min(130, card.offsetWidth * 0.33);
    if (moved && event.type === 'pointerup' && (flung || far) && !error && deck[0] === connection) {
      swipe(dx > 0);
    } else {
      card.style.transform = '';
      card.style.removeProperty('--pull');
    }
  }

  function currentPanel() {
    if (error) return { key: 'error', badge: '!', ...error, action: 'Keep swiping', run: () => { error = null; render(); load(); } };
    if (deck.length) return null;
    if (loadFailed) {
      return {
        key: 'loadError',
        badge: '!',
        title: 'No cards came back',
        text: loadFailed,
        action: 'Retry',
        run: () => { loadFailed = false; load(); },
      };
    }
    if (reachedEnd) {
      const waiting = queue.length + (removing ? 1 : 0);
      return {
        key: 'end',
        badge: '♥',
        title: 'That is everyone!',
        text: `${kept.size} kept, ${removed.size} removed.${waiting ? ` ${waiting} still being removed, so leave this open for a moment.` : ''}`,
        action: 'Done',
        run: () => dialog.close(),
      };
    }
    return { key: 'loading', badge: '', title: 'Shuffling the deck', text: 'Loading your connections.' };
  }

  function renderPanel() {
    const panel = currentPanel();
    ui.panel.hidden = !panel;
    if (panel) {
      ui.panel.dataset.state = panel.key;
      ui.badge.textContent = panel.badge;
      ui.panelTitle.textContent = panel.title;
      ui.panelText.textContent = panel.text;
      ui.panelAction.hidden = !panel.action;
      ui.panelAction.textContent = panel.action ?? '';
      ui.panelAction.onclick = panel.run;
    }
    if (panel?.key !== panelKey) {
      panelKey = panel?.key;
      if (panel) announce(`${panel.title}. ${panel.text}`);
      if (panel?.action) ui.panelAction.focus();
      if (panel?.key === 'end' && !celebrated) celebrate();
    }
  }

  function renderToast() {
    const entry = queue.at(-1) ?? null;
    if (entry === toastEntry) return;
    toastEntry = entry;
    ui.toast.hidden = !entry;
    if (!entry) return;
    ui.toastText.textContent = `Removing ${entry.connection.name}`;
    ui.toastBar.getAnimations().forEach((animation) => animation.cancel());
    if (calm.matches) return;
    ui.toastBar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: Math.max(0, entry.due - Date.now()), fill: 'forwards' });
  }

  function renderProgress(waiting) {
    ui.left.hidden = ui.progress.hidden = pool === null;
    if (pool === null) return;
    const done = kept.size + removed.size + waiting;
    const left = reachedEnd ? deck.length : Math.max(deck.length, pool - done);
    ui.leftCount.textContent = left;
    ui.progress.max = done + left || 1;
    ui.progress.value = done;
  }

  function render() {
    if (!isOpen()) return;
    const visible = deck.slice(0, 3);
    for (const [id, card] of cards) {
      if (visible.some((connection) => connection.id === id)) continue;
      card.remove();
      cards.delete(id);
    }
    visible.forEach((connection, depth) => {
      if (!cards.has(connection.id)) {
        const card = createCard(connection);
        cards.set(connection.id, card);
        ui.stage.append(card);
        fillDetails(connection);
      }
      const card = cards.get(connection.id);
      card.dataset.depth = depth;
      card.inert = depth > 0 || Boolean(error);
    });
    fetchDetails();
    const waiting = queue.length + (removing ? 1 : 0);
    ui.keptCount.textContent = kept.size;
    ui.removedCount.textContent = waiting ? `${removed.size} +${waiting}` : removed.size;
    ui.keep.disabled = ui.remove.disabled = !deck.length || Boolean(error);
    ui.undo.disabled = !history.length || Boolean(error);
    renderProgress(waiting);
    renderToast();
    renderPanel();
  }

  function celebrate() {
    celebrated = true;
    if (calm.matches) return;
    for (let i = 0; i < 60; i++) {
      const piece = element('i', 'confetti');
      piece.style.background = ['#ff385c', '#ffb3c1', '#222222', '#dddddd', '#e00b41'][i % 5];
      dialog.append(piece);
      const angle = Math.random() * Math.PI * 2;
      const reach = 120 + Math.random() * 320;
      const x = Math.cos(angle) * reach;
      const y = Math.sin(angle) * reach - 120;
      piece.animate(
        [
          { transform: 'translate(0, 0)', opacity: 1 },
          { transform: `translate(${x}px, ${y}px) rotate(${Math.random() * 540}deg)`, opacity: 1, offset: 0.45, easing: 'ease-in' },
          { transform: `translate(${x * 1.2}px, ${y + 420}px) rotate(${Math.random() * 1080}deg)`, opacity: 0 },
        ],
        { duration: 1500 + Math.random() * 900, easing: 'ease-out' },
      ).finished.finally(() => piece.remove());
    }
  }

  dialog.addEventListener('close', () => {
    returnToDeck(queue);
    drag = null;
    panelKey = null;
    celebrated = false;
    cards.forEach((card) => card.remove());
    cards.clear();
  });
  ui.close.onclick = () => dialog.close();
  ui.keep.onclick = () => swipe(true);
  ui.remove.onclick = () => swipe(false);
  ui.undo.onclick = () => undo(history.at(-1));
  ui.toastUndo.onclick = () => undo(toastEntry);

  const heldKeys = new Set();
  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, (event) => {
      const releasesOurKey = type === 'keyup' && heldKeys.delete(event.code);
      if (!isOpen() && !releasesOurKey) return;
      event.stopImmediatePropagation();
      if (type === 'keydown') heldKeys.add(event.code);
      if (type !== 'keydown' || event.metaKey || event.ctrlKey || event.altKey) return;
      const action = {
        ArrowLeft: () => swipe(false),
        ArrowRight: () => swipe(true),
        z: () => undo(history.at(-1)),
        Escape: () => dialog.close(),
      }[event.key === 'Z' ? 'z' : event.key];
      if (!action) return;
      event.preventDefault();
      if (!event.repeat) action();
    }, true);
  }

  globalThis.LinkedInSwipe = {
    toggle() {
      if (dialog.open) return dialog.close();
      dialog.showModal();
      dialog.focus();
      loadFailed = false;
      render();
      load().then(countPool);
    },
  };
})();
