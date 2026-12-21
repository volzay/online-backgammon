// Optional, transient decorations. Dice and checker motion remain owned by the board.
(() => {
  'use strict';

  const arms = [];
  const runners = new Set();
  let hideTimer;

  function svg(className, size) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('class', className);
    node.setAttribute('viewBox', `0 0 ${size} ${size}`);
    node.setAttribute('aria-hidden', 'true');
    node.setAttribute('focusable', 'false');
    return node;
  }

  const palm = `
    <path d="M-9-6 C-16-9-18-19-24-25 C-28-30-22-35-18-31 L-12-25 L-17-40 C-19-46-11-48-9-42 L-4-29 L-5-46 C-5-52 3-52 4-46 L5-29 L9-41 C11-47 19-44 17-37 L13-20 L18-25 C25-31 31-23 23-16 L16-7 Q13-3 9-2 Z"/>
    <path d="M13-20 Q4-20 1-13" fill="none" stroke-width="2"/>
    <rect x="-12" y="-7" width="24" height="10" rx="5" fill="#ffdb9c"/>
    <path d="M-8-4 H4" stroke="#fff9df" stroke-width="2"/>
    <path d="M-30-46 L-38-54 M-35-36 L-45-39" stroke="#ffedb9" stroke-width="4.5"/>`;

  const thumb = `
    <path d="M-4-15 Q-10-25-3-31 Q4-36 4-48 Q3-56 10-55 C19-54 19-40 15-33 L29-33 Q39-32 35-24 Q41-19 35-14 Q38-8 31-5 Q32 1 23 2 Q12 3 6 0Z"/>
    <path d="M35-24 H25 M35-14 H25 M31-5 H24 M15-33 Q15-24 8-20" stroke-width="2" fill="none"/>
    <g transform="rotate(-27 -4 -6)">
      <rect x="-10" y="-19" width="11" height="26" rx="5" fill="#ffdb9c"/>
      <path d="M-6-14 V-4" stroke="#fff9df" stroke-width="2"/>
    </g>
    <path d="M25-50 L30-58 M34-42 L43-47" stroke="#ffedb9" stroke-width="4.5"/>`;

  function clearDice() {
    clearTimeout(hideTimer);
    for (const arm of arms) arm.remove();
    arms.length = 0;
  }

  function wave(layer, spots, size) {
    clearDice();
    if (!spots.length || !(size > 0)) return;
    const width = layer.clientWidth;
    const height = layer.clientHeight;
    spots.slice(0, 2).sort((a, b) => a.x - b.x).forEach(({x, y}, index) => {
      const arm = svg('live-die-arm', 68);
      arm.style.cssText = `left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px`;
      const side = index ? 1 : -1;
      const kind = index ? 'thumb' : 'palm';
      // Move the glove above/below a die near the rim, keeping the thumb upright.
      const narrow = (index ? width - x : x) < 1.9 * size;
      const above = y >= 1.9 * size || y >= height / 2;
      const insetX = index ? Math.min(-12, 68 * (width - x) / size - 56) : Math.max(0, 66 - 68 * x / size);
      const wristX = narrow ? insetX : (index ? 61 : -68);
      const wristY = narrow ? (above ? -55 : 106) : (y < size ? 24 : -4);
      const elbow = narrow ? `${side * 42} ${wristY / 2}` : `${side * 53} ${30 + wristY}`;
      const path = `M0 0 Q${elbow} ${wristX} ${wristY}`;
      arm.innerHTML = `
        <defs>
          <linearGradient id="live-${kind}" x2=".28" y2="1">
            <stop stop-color="#fff"/><stop offset=".6" stop-color="#fff7e6"/><stop offset="1" stop-color="#eeb97d"/>
          </linearGradient>
        </defs>
        <g transform="translate(34 34)">
          <g class="live-arm-pop">
            <path d="${path}" fill="none" stroke="#291d1b" stroke-width="9"/>
            <path d="${path}" fill="none" stroke="#916948" stroke-width="3"/>
            <g transform="translate(${wristX} ${wristY})">
              <g class="live-${kind}" stroke="#30201d" stroke-width="2.8" fill="url(#live-${kind})">
                ${index ? thumb : palm}
              </g>
            </g>
          </g>
        </g>`;
      // The canvas stays in front even as the arm unfolds from the die's centre.
      layer.prepend(arm);
      arms.push(arm);
    });
    hideTimer = setTimeout(clearDice, 900);
  }

  const leg = `
    <g>
      <path fill="none" stroke="#34221b" stroke-width="7"/>
      <g stroke="#291a19" stroke-width="2.6">
        <path d="M-5-8 L6-8 7 0 -7 0 Z" fill="#fff6e3"/>
        <path d="M-8-3 Q-2 0 5-4 C8-6 10-5 12-3 L20 0 Q25 2 24 7 L-9 7Z" fill="#ef5031"/>
        <path d="M-7 0 Q3 5 22 3 L21 6 H-7Z" stroke="none" fill="#b52b22"/>
        <path d="M-9 5 Q12 7 24 3 Q27 9 20 10 L-8 10 Z" fill="#ffefc9"/>
        <path d="M9-3 L6 0 M14-1 L12 1" stroke="#fff6e3" stroke-width="2"/>
      </g>
    </g>`;

  function attachFeet(clone, dx, dy) {
    const feet = svg('live-checker-feet', 52);
    feet.innerHTML = `<g transform="translate(26 26) scale(${dx < 0 ? -1 : 1} 1)"><g>${leg}${leg}</g></g>`;
    const legs = feet.firstElementChild.firstElementChild;
    const parts = Array.from(legs.children, node => ({shin: node.firstElementChild, shoe: node.lastElementChild}));
    const cycles = Math.min(3.5, 1.5 + Math.hypot(dx, dy) / 200);
    function step(t) {
      if (!runners.has(remove)) return;
      const run = Math.max(0, Math.min(1, t * 8, (1 - t) * 7));
      const cycle = 2 * Math.PI * cycles * t;
      const jump = Math.sin(Math.PI * Math.max(0, (t - .61) / .39));
      legs.setAttribute('transform', `translate(0 18) scale(1 ${run}) translate(0 -18)`);
      for (let i = 0; i < 2; i++) {
        const sign = i ? 1 : -1;
        const swing = Math.sin(cycle) * sign;
        const up = Math.max(0, Math.cos(cycle) * sign);
        const x = sign * 9 + swing * 19;
        const y = 50 - up * 14 - jump * 13;
        const knee = sign * 7 + 6 + swing * 11 + up * 2;
        const {shin, shoe} = parts[i];
        shin.setAttribute('d', `M${sign * 8} 17 L${knee} ${34 - up * 6} L${x} ${y}`);
        shoe.setAttribute('transform', `translate(${x} ${y}) rotate(${up * 36 - 14 * swing}) scale(.82)`);
      }
    }
    function remove() {
      runners.delete(remove);
      feet.remove();
    }
    runners.add(remove);
    step(0);
    clone.appendChild(feet);
    return {step, remove};
  }

  function clearFeet() {
    for (const remove of runners) remove();
  }

  window.NarduLiveEffects = {
    wave, clearDice, attachFeet, clearFeet,
    get showingSingleDie() { return arms.length === 1; },
  };
})();
