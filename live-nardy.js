// Local presentation only. Nothing here is shared in the room state or roll proofs.
(() => {
  'use strict';
  const menu = document.querySelector('.live-options');
  const board = document.getElementById('board');
  if (!menu || !board) return;
  const dice = document.getElementById('live-dice');
  const checkers = document.getElementById('live-checkers');
  const backgrounds = [...menu.querySelectorAll('[data-live-background]')];
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const effects = window.NarduLiveEffects;
  let key;
  let prefs;

  function apply() {
    dice.checked = prefs.dice;
    checkers.checked = prefs.checkers;
    dice.disabled = checkers.disabled = reduced.matches;
    menu.querySelector('.live-motion-note').hidden = !reduced.matches;
    if (reduced.matches || !prefs.dice) effects?.clearDice();
    if (reduced.matches || !prefs.checkers) effects?.clearFeet();
    if (prefs.scene === 'plain') delete board.dataset.liveScene;
    else board.dataset.liveScene = prefs.scene;
    for (const button of backgrounds) {
      button.setAttribute('aria-pressed', String(button.dataset.liveBackground === prefs.scene));
    }
  }

  function restore() {
    const id = window.NarduApp?.getUser()?.id;
    key = id ? 'narduh-live:' + id : null;
    let saved;
    try { saved = key && JSON.parse(localStorage.getItem(key)); } catch {}
    prefs = {
      dice: saved?.dice === true,
      checkers: saved?.checkers === true,
      scene: backgrounds.some(b => b.dataset.liveBackground === saved?.scene) ? saved.scene : 'plain',
    };
    apply();
  }

  function save(change) {
    Object.assign(prefs, change);
    apply();
    try { if (key) localStorage.setItem(key, JSON.stringify(prefs)); } catch {}
  }

  dice.addEventListener('change', () => save({ dice: dice.checked }));
  checkers.addEventListener('change', () => save({ checkers: checkers.checked }));
  for (const button of backgrounds) {
    button.addEventListener('click', () => save({ scene: button.dataset.liveBackground }));
  }
  menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    // In landscape only the menu should scroll, never the game or the page.
    const toolbar = menu.closest('.room-toolbar');
    const view = toolbar.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    toolbar.scrollTop += Math.max(0, Math.min(box.top - view.top - 6, box.bottom - view.bottom + 6));
  });
  window.addEventListener('storage', e => {
    if (e.key === key || e.key === 'narduh-user' || e.key === null) restore();
  });
  reduced.addEventListener('change', apply);
  function cleanup() {
    effects?.clearDice();
    effects?.clearFeet();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) cleanup(); });
  window.addEventListener('pagehide', cleanup);
  window.addEventListener('pageshow', event => { if (event.persisted) restore(); });
  window.addEventListener('resize', cleanup);
  restore();

  window.NarduLive = {
    clearDice() { effects?.clearDice(); },
    get showingSingleDie() { return effects?.showingSingleDie; },
    wave(layer, spots, size) {
      if (!prefs.dice || reduced.matches || document.hidden) return;
      try { effects?.wave(layer, spots, size); }
      catch { effects?.clearDice(); }
    },
    attachFeet(clone, dx, dy) {
      if (!prefs.checkers || reduced.matches || document.hidden) return;
      try { return effects?.attachFeet(clone, dx, dy); }
      catch { effects?.clearFeet(); }
    },
  };
})();
