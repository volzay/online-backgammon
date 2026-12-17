/* ------------------------------------------------------------------
   board-engine.js - canvas board engine for dice and checker motion.
   Rules stay in game.js; this module owns visual physics.
   ------------------------------------------------------------------ */

window.NarduBoardEngine = (function () {
  const DIE_SIZE = 45;
  const DICE_GAP = 11;
  const DICE_ROLL_MS = 720;
  const HIT_COOLDOWN_MS = 74;
  const MAX_DPR = 2;
  const REST_YAW = [-9 * Math.PI / 180, 7 * Math.PI / 180];

  const OPPOSITE = { 1: 6, 2: 5, 3: 4, 4: 3, 5: 2, 6: 1 };
  const FACE_POOL = [1, 2, 3, 4, 5, 6];

  let placementToken = null;
  let placement = null;
  let openingPlacementToken = null;
  let openingPlacement = null;
  let placementColor = 'white';
  let lastDiceHitAt = 0;
  let lastDiceDebug = null;

  // Sample the playfield once per geometry update, outside the collision search.
  let measuredScale = 1;

  function diceScale(rect, bar) {
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    if (vw > vh && vh > 0 && vh <= 600) {
      // Twelve point columns share the field outside the bar. Leave room for
      // the tilted corners and the lower rim within a single checker diameter.
      const checker = (rect.width - (bar.right - bar.left)) / 12;
      return clamp(checker * 0.87, 18, DIE_SIZE) / DIE_SIZE;
    }
    const boardFocus = document.body?.classList.contains('board-focus');
    if (boardFocus || vw <= 520) return 0.82;
    if (vw <= 760) return 0.90;
    return 1;
  }

  function currentDieSize() {
    return Math.round(DIE_SIZE * measuredScale);
  }

  function currentDiceGap() {
    return Math.max(6, Math.round(DICE_GAP * measuredScale));
  }

  function diceGeometry() {
    const board = document.getElementById('board');
    const rect = board?.getBoundingClientRect();
    const bar = board?.querySelector('.bar')?.getBoundingClientRect();
    if (!rect?.width || !rect.height || !bar) return null;
    measuredScale = diceScale(rect, bar);
    return {
      width: rect.width,
      height: rect.height,
      key: [rect.width, rect.height, bar.left - rect.left, bar.right - rect.left,
        currentDieSize(), board.dataset.viewColor || 'white'].join(':'),
    };
  }

  function createDie(face, opts = {}) {
    const die = document.createElement('div');
    die.className = 'die tray-die';
    die.dataset.face = face;
    if (opts.used) die.classList.add('used');
    setDieFace(die, face);
    return die;
  }

  function renderDice(container, faces, opts = {}) {
    if (!container) return;
    if (opts.board) {
      renderBoardDice(container, faces, opts.usedMask || []);
      return;
    }

    container.innerHTML = '';
    faces.forEach((face, i) => {
      container.appendChild(createDie(face, {
        used: Boolean(opts.usedMask?.[i]),
      }));
    });
  }

  function setDieFace(die, face) {
    die.dataset.face = face;
    die.innerHTML = '';
    for (let p = 0; p < face; p++) {
      die.appendChild(Object.assign(document.createElement('div'), { className: 'pip' }));
    }
  }

  function renderBoardDice(layer, faces, usedMask) {
    const canvas = ensureDiceCanvas(layer);
    if (!canvas) return;
    canvas.__diceRedraw = () => renderBoardDice(layer, faces, usedMask);
    sizeCanvas(canvas);

    if (!faces.length) {
      clearCanvas(canvas);
      return;
    }

    const geometry = diceGeometry();
    if (!geometry) return;
    if (!placement?.dice || placement.dice.length !== faces.length || placement.geometryKey !== geometry.key) {
      placement = pickDicePlacement(placementColor, faces.length);
    }

    const bodies = placement.dice.map((spot, i) => ({
      ...spot,
      face: faces[i],
      used: Boolean(usedMask[i]),
      displayFaces: orientationFaces(faces[i], spot.seed || spot.rz || 0),
      rolling: false,
      z: 0,
    }));
    drawDiceScene(canvas, bodies);
  }

  function renderOpeningDice(layer, opening, opts = {}) {
    const canvas = ensureDiceCanvas(layer);
    if (!canvas || !opening) return;
    canvas.__diceRedraw = () => renderOpeningDice(layer, opening, opts);
    sizeCanvas(canvas);

    const geometry = diceGeometry();
    if (!geometry) return;
    const token = opts.token || `opening:${opening.at || ''}:${opening.host?.die}:${opening.guest?.die}`;
    if (!openingPlacement || openingPlacementToken !== token || openingPlacement.geometryKey !== geometry.key) {
      openingPlacement = pickOpeningPlacement(opening);
      openingPlacementToken = token;
    }

    const bodies = openingPlacement.dice.map((spot, i) => ({
      ...spot,
      face: i === 0 ? opening.host.die : opening.guest.die,
      used: false,
      displayFaces: orientationFaces(i === 0 ? opening.host.die : opening.guest.die, spot.seed || spot.rz || 0),
      rolling: false,
      z: 0,
    }));
    drawDiceScene(canvas, bodies);
  }

  function usedDiceMask(state) {
    const remaining = state.dice.reduce((acc, face) => {
      acc[face] = (acc[face] || 0) + 1;
      return acc;
    }, {});

    return state.rolled.map(face => {
      if (remaining[face] > 0) {
        remaining[face] -= 1;
        return false;
      }
      return true;
    });
  }

  function placeDiceLayer(layer, opts = {}) {
    if (!layer) return null;
    ensureDiceCanvas(layer);
    placementColor = opts.color || placementColor;
    const token = opts.token || `${placementColor}:${opts.faces?.join(',') || opts.diceCount}`;
    const diceCount = opts.diceCount || opts.faces?.length || 2;

    const geometry = diceGeometry();
    if (!placement || placementToken !== token || placement.dice?.length !== diceCount
        || placement.geometryKey !== geometry?.key) {
      placement = pickDicePlacement(placementColor, diceCount);
      placementToken = token;
    }
    return placement;
  }

  function animateDiceRoll(opts = {}) {
    const layer = opts.layer;
    const faces = opts.faces || [];
    if (!layer || faces.length === 0) return Promise.resolve();

    placementColor = opts.color || placementColor;
    const canvas = ensureDiceCanvas(layer);
    if (!canvas) return Promise.resolve();
    sizeCanvas(canvas);
    const geometry = diceGeometry();
    const drawFrame = bodies => drawAnimatedDiceScene(canvas, bodies, geometry);

    const area = diceRollArea(placementColor, faces.length);
    if (!area) return Promise.resolve();

    const duration = opts.duration || DICE_ROLL_MS;
    const blockers = checkerBlockers();
    layer.classList.add('tumbling');
    layer.dataset.diceEngineState = 'rolling';

    if (window.NarduDiceEngine?.roll) {
      layer.dataset.diceEngine = 'physics-v1';
      return window.NarduDiceEngine.roll({
        area,
        blockers,
        targets: pairTargets(area, blockers),
        color: placementColor,
        diceGap: currentDiceGap(),
        diceSize: currentDieSize(),
        duration,
        faces,
        onFrame: drawFrame,
        onImpact: intensity => diceHit(intensity),
        orientationFaces,
        randomOrientation,
      }).then(bodies => {
        settleBodies(bodies, area, blockers);
        bodies.forEach((body, i) => {
          body.face = faces[i];
          body.used = false;
          body.rolling = false;
          body.displayFaces = orientationFaces(faces[i], body.rz + i * 71);
        });
        placement = {
          geometryKey: geometry?.key,
          dice: bodies.map((body, i) => ({
            x: body.x,
            y: body.y,
            z: 0,
            rx: body.rx,
            ry: body.ry,
            rz: body.rz,
            seed: body.rz + i * 71,
          })),
        };
        placementToken = opts.token || `${placementColor}:${faces.join(',')}:${Date.now()}`;
        renderBoardDice(layer, faces, []);
        diceHit(0.62);

        return new Promise(resolve => {
          setTimeout(() => {
            layer.classList.remove('tumbling');
            layer.dataset.diceEngineState = 'settled';
            resolve();
          }, 90);
        });
      });
    }

    layer.dataset.diceEngine = 'legacy';
    const bodies = createDiceBodies(placementColor, faces.length, area, blockers);
    bodies.forEach((body, i) => { body.face = faces[i]; });
    const start = performance.now();
    let last = start;
    drawFrame(bodies);

    return new Promise(resolve => {
      function tick(now) {
        const done = now - start >= duration;
        const dt = Math.min(38, now - last) / 16.67;
        last = now;

        if (!done) {
          stepDiceBodies(bodies, area, blockers, dt, now, settleProgress(now - start, duration));
          drawFrame(bodies);
          requestAnimationFrame(tick);
          return;
        }

        settleBodies(bodies, area, blockers);
        bodies.forEach((body, i) => {
          body.face = faces[i];
          body.used = false;
          body.rolling = false;
          body.displayFaces = orientationFaces(faces[i], body.rz + i * 71);
        });

        placement = {
          geometryKey: geometry?.key,
          dice: bodies.map((body, i) => ({
            x: body.x,
            y: body.y,
            z: 0,
            rx: body.rx,
            ry: body.ry,
            rz: body.rz,
            seed: body.rz + i * 71,
          })),
        };
        placementToken = opts.token || `${placementColor}:${faces.join(',')}:${Date.now()}`;
        renderBoardDice(layer, faces, []);
        diceHit(0.62);

        setTimeout(() => {
          layer.classList.remove('tumbling');
          layer.dataset.diceEngineState = 'settled';
          resolve();
        }, 90);
      }

      requestAnimationFrame(tick);
    });
  }

  function animateOpeningRoll(opts = {}) {
    const layer = opts.layer;
    const opening = opts.opening;
    if (!layer || !opening?.host || !opening?.guest) return Promise.resolve();

    const canvas = ensureDiceCanvas(layer);
    if (!canvas) return Promise.resolve();
    sizeCanvas(canvas);
    const geometry = diceGeometry();
    const drawFrame = bodies => drawAnimatedDiceScene(canvas, bodies, geometry);

    const hostArea = diceRollArea(opening.host.color || 'white', 1);
    const guestArea = diceRollArea(opening.guest.color || 'dark', 1);
    if (!hostArea || !guestArea) return Promise.resolve();

    const duration = opts.duration || (DICE_ROLL_MS + 80);
    const blockers = checkerBlockers();
    const bodies = [
      {
        ...createDiceBodies(opening.host.color || 'white', 1, hostArea, blockers)[0],
        area: hostArea,
        finalFace: opening.host.die,
        face: opening.host.die,
      },
      {
        ...createDiceBodies(opening.guest.color || 'dark', 1, guestArea, blockers)[0],
        area: guestArea,
        finalFace: opening.guest.die,
        face: opening.guest.die,
      },
    ];
    const start = performance.now();
    let last = start;

    layer.classList.add('tumbling', 'opening-roll-active');
    layer.dataset.diceEngine = 'opening-physics-v1';
    layer.dataset.diceEngineState = 'opening-rolling';
    drawFrame(bodies);

    return new Promise(resolve => {
      function tick(now) {
        const done = now - start >= duration;
        const dt = Math.min(38, now - last) / 16.67;
        last = now;

        if (!done) {
          stepDiceBodies(bodies, null, blockers, dt, now, settleProgress(now - start, duration));
          drawFrame(bodies);
          requestAnimationFrame(tick);
          return;
        }

        settleOpeningBodies(bodies, blockers);
        bodies.forEach((body, i) => {
          body.face = body.finalFace;
          body.used = false;
          body.rolling = false;
          body.displayFaces = orientationFaces(body.finalFace, body.rz + i * 71);
        });

        openingPlacement = {
          geometryKey: geometry?.key,
          dice: bodies.map((body, i) => ({
            x: body.x,
            y: body.y,
            z: 0,
            rx: body.rx,
            ry: body.ry,
            rz: body.rz,
            seed: body.rz + i * 71,
          })),
        };
        openingPlacementToken = opts.token || `opening:${opening.at || ''}:${opening.host.die}:${opening.guest.die}`;
        renderOpeningDice(layer, opening, { token: openingPlacementToken });
        diceHit(0.72);

        setTimeout(() => {
          layer.classList.remove('tumbling', 'opening-roll-active');
          layer.dataset.diceEngineState = 'opening-settled';
          resolve();
        }, 110);
      }

      requestAnimationFrame(tick);
    });
  }

  function createDiceBodies(color, diceCount, area, blockers = []) {
    // Drop each die from just above a checker-free spot, so it falls onto the
    // board and bounces to rest rather than skidding in from the side rail.
    const settleArea = insetDiceArea(area) || area;
    const targets = pairTargets(area, blockers);
    const bodies = [];
    const placed = [];
    for (let i = 0; i < diceCount; i++) {
      const target = targets?.[i] ?? findClearSpot(settleArea, blockers, placed, currentDieSize(), currentDiceGap());
      placed.push(target);
      bodies.push({
        x: clamp(target.x + randomBetween(-8, 8), settleArea.xMin, settleArea.xMax),
        y: clamp(target.y + randomBetween(-8, 8), settleArea.yMin, settleArea.yMax),
        z: randomBetween(56, 80),
        vx: randomBetween(-1.8, 1.8),
        vy: randomBetween(-1.8, 1.8),
        vz: randomBetween(-1, 1),
        rx: randomBetween(-80, 80),
        ry: randomBetween(-80, 80),
        rz: randomBetween(0, 360),
        avx: randomBetween(13, 24) * randomSign(),
        avy: randomBetween(13, 24) * randomSign(),
        avz: randomBetween(11, 20) * randomSign(),
        face: 1 + Math.floor(Math.random() * 6),
        targetX: target.x,
        targetY: target.y,
        displayFaces: randomOrientation(),
        used: false,
        rolling: true,
        settle: 0,
        nextFaceAt: performance.now() + randomBetween(45, 95),
      });
    }
    return bodies;
  }

  function settleProgress(elapsed, duration) {
    const settleStart = duration * 0.62;
    if (elapsed <= settleStart) return 0;
    return Math.min(1, (elapsed - settleStart) / Math.max(1, duration - settleStart));
  }

  function easeSettle(t) {
    const x = Math.max(0, Math.min(1, t));
    return x * x * (3 - 2 * x);
  }

  // Signed clearance of a die centred at (x,y): >= 0 means it clears every checker
  // blocker and every already-placed die.
  function clearSpotScore(x, y, blockers, placed, size, gap) {
    const half = size / 2;
    const rect = { left: x - half, right: x + half, top: y - half, bottom: y + half };
    let minClear = Infinity;
    for (const b of blockers) {
      const dx = Math.max(b.left - rect.right, rect.left - b.right);
      const dy = Math.max(b.top - rect.bottom, rect.top - b.bottom);
      minClear = Math.min(minClear, Math.max(dx, dy));
    }
    for (const p of placed) {
      minClear = Math.min(minClear, Math.hypot(x - p.x, y - p.y) - (size + gap));
    }
    return minClear;
  }

  // Grid-search a roll area for a checker-free resting spot: a random clear cell
  // if one exists, else the least-crowded fallback.
  function findClearSpot(area, blockers, placed, size, gap) {
    const cols = 8;
    const rows = 10;
    const cellW = (area.xMax - area.xMin) / cols;
    const cellH = (area.yMax - area.yMin) / rows;
    let best = { x: (area.xMin + area.xMax) / 2, y: (area.yMin + area.yMax) / 2 };
    let bestScore = -Infinity;
    const clear = [];
    for (let cx = 0; cx <= cols; cx++) {
      for (let cy = 0; cy <= rows; cy++) {
        const x = clamp(area.xMin + cellW * cx, area.xMin, area.xMax);
        const y = clamp(area.yMin + cellH * cy, area.yMin, area.yMax);
        const score = clearSpotScore(x, y, blockers || [], placed, size, gap);
        if (score > bestScore) { bestScore = score; best = { x, y }; }
        if (score >= 0) clear.push({ x, y });
      }
    }
    if (clear.length) return clear[Math.floor(Math.random() * clear.length)];
    return best;
  }

  function stepDiceBodies(bodies, area, blockers, dt, now, settleT = 0) {
    bodies.forEach(body => {
      const bounds = body.area || area;
      if (!bounds) return;

      if (settleT > 0) {
        body.settle = settleT;
        // Settle phase: glide to a checker-free target while sinking to the board.
        // The spin stays frozen so the renderer can slerp the pose onto the rolled
        // value, and the die never rests on a checker.
        //
        // Anchor the glide the first time we settle. Gate on settleFromX (the
        // anchor itself), NOT targetX: createDiceBodies pre-assigns targetX/targetY,
        // so gating on targetX would skip this block and leave settleFromX
        // undefined — making `settleFromX + (targetX - settleFromX) * e` evaluate to
        // NaN and dropping the die to a (0,0)/off-screen position for the whole
        // settle, which read as the dice vanishing mid-roll.
        if (body.settleFromX === undefined) {
          if (body.targetX === undefined) {
            const settleArea = insetDiceArea(bounds);
            const placed = bodies
              .filter(other => other !== body && other.targetX !== undefined)
              .map(other => ({ x: other.targetX, y: other.targetY }));
            const target = findClearSpot(settleArea, blockers || [], placed, currentDieSize(), currentDiceGap());
            body.targetX = target.x;
            body.targetY = target.y;
          }
          body.settleFromX = body.x;
          body.settleFromY = body.y;
        }
        const e = easeSettle(settleT);
        body.z = Math.max(0, body.z * (1 - e) - 0.4);
        body.x = body.settleFromX + (body.targetX - body.settleFromX) * e;
        body.y = body.settleFromY + (body.targetY - body.settleFromY) * e;
        return;
      }

      body.x += body.vx * dt;
      body.y += body.vy * dt;
      body.z += body.vz * dt;
      body.vz -= 1.25 * dt;

      body.vx *= 0.88;
      body.vy *= 0.88;
      body.rx += body.avx * dt;
      body.ry += body.avy * dt;
      body.rz += body.avz * dt;
      body.avx *= 0.88;
      body.avy *= 0.88;
      body.avz *= 0.88;

      let railHit = false;
      let boardHit = false;
      if (body.z <= 0) {
        body.z = 0;
        if (body.vz < -1.0) {
          const impact = Math.abs(body.vz);
          body.vz = impact * 0.33;
          body.vx *= 0.85;
          body.vy *= 0.85;
          body.avx += randomBetween(-12, 12);
          body.avy += randomBetween(-12, 12);
          body.avz += randomBetween(-10, 10);
          body.displayFaces = randomOrientation();
          boardHit = true;
        } else {
          body.vz = 0;
        }
      }

      if (body.x < bounds.xMin) {
        body.x = bounds.xMin;
        body.vx = Math.abs(body.vx) * 0.7;
        body.avz += randomBetween(7, 12);
        railHit = true;
      } else if (body.x > bounds.xMax) {
        body.x = bounds.xMax;
        body.vx = -Math.abs(body.vx) * 0.7;
        body.avz -= randomBetween(7, 12);
        railHit = true;
      }

      if (body.y < bounds.yMin) {
        body.y = bounds.yMin;
        body.vy = Math.abs(body.vy) * 0.7;
        body.avx += randomBetween(6, 11);
        railHit = true;
      } else if (body.y > bounds.yMax) {
        body.y = bounds.yMax;
        body.vy = -Math.abs(body.vy) * 0.7;
        body.avx -= randomBetween(6, 11);
        railHit = true;
      }

      if (railHit) {
        body.displayFaces = randomOrientation();
        diceHit(speedOf(body) / 14);
      }
      if (boardHit) {
        diceHit(Math.min(1, Math.abs(body.vz) / 8 + 0.35));
      }

      if (now >= body.nextFaceAt && speedOf(body) + Math.abs(body.vz) > 2.4) {
        body.displayFaces = randomOrientation();
        body.nextFaceAt = now + randomBetween(55, 120);
      }
    });

    if (settleT === 0) {
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          collideDice(bodies[i], bodies[j]);
        }
      }
      bodies.forEach(body => keepAwayFromBlockers(body, blockers, body.area || area));
    }
  }

  function collideDice(a, b) {
    const dieSize = currentDieSize();
    if (Math.abs(a.z - b.z) > dieSize * 0.9) return;
    const minDistance = dieSize + 6;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distance = Math.hypot(dx, dy) || 1;
    if (distance >= minDistance) return;

    const nx = dx / distance;
    const ny = dy / distance;
    const overlap = (minDistance - distance) / 2;
    a.x -= nx * overlap;
    a.y -= ny * overlap;
    b.x += nx * overlap;
    b.y += ny * overlap;

    const impulse = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
    if (impulse > 0) return;

    const bounce = -impulse * 0.76;
    a.vx -= bounce * nx;
    a.vy -= bounce * ny;
    b.vx += bounce * nx;
    b.vy += bounce * ny;
    a.avz -= bounce * 2.6;
    b.avz += bounce * 2.6;
    a.displayFaces = randomOrientation();
    b.displayFaces = randomOrientation();
    diceHit(Math.min(1, Math.abs(impulse) / 13));
  }

  function keepAwayFromBlockers(body, blockers, area) {
    const dieSize = currentDieSize();
    const rect = spotRect(body);
    for (const blocker of blockers) {
      if (!rectsOverlap(rect, blocker)) continue;
      const leftPush = Math.abs(rect.right - blocker.left);
      const rightPush = Math.abs(blocker.right - rect.left);
      const upPush = Math.abs(rect.bottom - blocker.top);
      const downPush = Math.abs(blocker.bottom - rect.top);
      const minPush = Math.min(leftPush, rightPush, upPush, downPush);

      if (minPush === leftPush) {
        body.x = blocker.left - dieSize / 2;
        body.vx = -Math.abs(body.vx) * 0.68;
      } else if (minPush === rightPush) {
        body.x = blocker.right + dieSize / 2;
        body.vx = Math.abs(body.vx) * 0.68;
      } else if (minPush === upPush) {
        body.y = blocker.top - dieSize / 2;
        body.vy = -Math.abs(body.vy) * 0.68;
      } else {
        body.y = blocker.bottom + dieSize / 2;
        body.vy = Math.abs(body.vy) * 0.68;
      }
      body.x = clamp(body.x, area.xMin, area.xMax);
      body.y = clamp(body.y, area.yMin, area.yMax);
      body.displayFaces = randomOrientation();
      diceHit(0.44);
      return;
    }
  }

  function drawAnimatedDiceScene(canvas, bodies, originalGeometry) {
    canvas.__diceRedraw = () => drawAnimatedDiceScene(canvas, bodies, originalGeometry);
    const geometry = diceGeometry();
    if (!geometry) return;
    // Physics can finish in its original coordinate system while the viewport
    // changes. Project only the picture; never change the roll or game state.
    let projected = bodies;
    if (originalGeometry && geometry.key !== originalGeometry.key) {
      const margin = currentDieSize();
      projected = bodies.map(body => ({
        ...body,
        x: clamp(body.x * geometry.width / originalGeometry.width, margin, geometry.width - margin),
        y: clamp(body.y * geometry.height / originalGeometry.height, margin, geometry.height - margin),
      }));
    }
    drawDiceScene(canvas, projected);
  }

  function drawDiceScene(canvas, frame) {
    // Use landing order rather than the transient positions of bouncing dice.
    // Keep the original indices so faces and used masks always stay together.
    const left = frame.length === 2 && (frame[1].targetX ?? frame[1].x) < (frame[0].targetX ?? frame[0].x) ? 1 : 0;
    const bodies = frame.map((body, i) => ({
      ...body,
      restYaw: frame.length === 2 ? REST_YAW[i === left ? 0 : 1] : 0,
    }));
    sizeCanvas(canvas);
    captureDiceDebug(canvas, bodies);
    if (window.NarduDiceWebGL?.renderDiceScene?.(canvas, bodies, { diceSize: currentDieSize() })) {
      return;
    }

    sizeCanvas(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = canvas.__dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    bodies.forEach(body => drawDieShadow(ctx, body));
    [...bodies]
      .sort((a, b) => (a.y + a.z * 0.18) - (b.y + b.z * 0.18))
      .forEach(body => drawDie(ctx, body));
  }

  function captureDiceDebug(canvas, bodies) {
    const board = document.getElementById('board');
    const bar = board?.querySelector('.bar');
    const boardRect = board?.getBoundingClientRect();
    const barRect = bar?.getBoundingClientRect();
    lastDiceDebug = {
      diceSize: currentDieSize(),
      diceGap: currentDiceGap(),
      board: boardRect ? { width: boardRect.width, height: boardRect.height } : null,
      bar: boardRect && barRect ? {
        left: barRect.left - boardRect.left,
        right: barRect.right - boardRect.left,
        top: barRect.top - boardRect.top,
        bottom: barRect.bottom - boardRect.top,
      } : null,
      blockers: checkerBlockers(),
      dice: (bodies || []).map(body => ({
        x: body.x,
        y: body.y,
        z: body.z || 0,
        face: body.face,
        restYaw: body.restYaw,
        used: Boolean(body.used),
      })),
    };
    const layer = canvas?.closest?.('.board-dice-layer');
    if (layer) layer.dataset.diceDebug = JSON.stringify(lastDiceDebug);
  }

  function getDiceDebug() {
    return lastDiceDebug ? JSON.parse(JSON.stringify(lastDiceDebug)) : null;
  }

  function drawDieShadow(ctx, body) {
    const dieSize = currentDieSize();
    const height = Math.max(0, body.z);
    const liftScale = Math.min(height, 170) / 170;
    const scale = 1 + liftScale * 0.72;
    const alpha = Math.max(0.06, 0.20 - liftScale * 0.13);

    ctx.save();
    ctx.globalAlpha = body.used ? alpha * 0.40 : alpha;
    ctx.filter = `blur(${2.2 + liftScale * 7}px)`;
    ctx.fillStyle = 'rgba(96, 60, 34, 0.36)';
    ctx.beginPath();
    ctx.ellipse(body.x, body.y + dieSize * 0.24, dieSize * 0.40 * scale, dieSize * 0.23 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (height < 5) {
      ctx.save();
      ctx.globalAlpha = body.used ? 0.04 : 0.11;
      ctx.filter = 'blur(0.8px)';
      ctx.fillStyle = 'rgba(88, 56, 32, 0.48)';
      ctx.beginPath();
      ctx.ellipse(body.x + 1, body.y + dieSize * 0.31, dieSize * 0.34, dieSize * 0.13, canvasYaw(body), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function canvasYaw(body) {
    const rest = body.restYaw || 0;
    if (!body.rolling) return rest;
    const delta = body.rz * Math.PI / 180 - rest;
    return rest + Math.atan2(Math.sin(delta), Math.cos(delta)) * (1 - easeSettle(body.settle || 0));
  }

  function drawDie(ctx, body) {
    const shape = dieShape(body);
    const faces = body.displayFaces || orientationFaces(body.face || 1, body.rz);
    const size = currentDieSize();
    ctx.save();
    if (shape.thickness < size * 0.18) {
      // Only a slim, rounded lower edge is visible once the die settles.
      roundedPolygonPath(ctx, shape.bottom, size * 0.16);
      ctx.fillStyle = '#c7af91';
      ctx.fill();
    } else {
      shape.sideFaces.forEach(({ points }, i) => drawDiceFace(ctx, points, i ? faces.right : faces.front, {
        fillA: '#f4e3c9',
        fillB: '#dec4a3',
        rimA: '#ceaf8a',
        rimB: '#ffffff',
        stroke: 'rgba(188, 188, 188, 0.34)',
        pip: '#251b18',
        radius: 5,
        bevel: 3.2,
        pipRadius: 2,
        side: 'side',
      }));
    }
    drawDiceFace(ctx, shape.top, faces.top, {
      fillA: '#fff9ef',
      fillB: '#fff3d9',
      rimA: '#efd7b6',
      rimB: '#ffffff',
      stroke: 'rgba(188, 188, 188, 0.36)',
      pip: '#251b18',
      radius: size * 0.16,
      bevel: 1,
      pipRadius: size * 0.0715,
      side: 'top',
    });

    if (body.used) drawUsedOverlay(ctx, shape);
    ctx.restore();
  }

  function dieShape(body) {
    const yaw = canvasYaw(body);
    const dieSize = currentDieSize();
    const half = dieSize / 2;
    const heightLift = Math.max(0, body.z) * 0.57;
    const tumble = body.rolling ? 1 - easeSettle(body.settle || 0) : 0;
    const thickness = dieSize * (0.105 + tumble * (0.335 + Math.abs(Math.sin((body.ry || 0) * Math.PI / 180)) * 0.10));
    const drop = { x: -Math.sin(yaw) * thickness * (1 - tumble), y: thickness };
    const center = { x: body.x - drop.x / 2, y: body.y - heightLift - drop.y / 2 };
    const topPulse = 1 + Math.sin(((body.rx || 0) + (body.ry || 0)) * Math.PI / 180) * 0.015 * tumble;
    const top = [
      projectSquareCorner(center, -half, -half, yaw, topPulse),
      projectSquareCorner(center, half, -half, yaw, topPulse),
      projectSquareCorner(center, half, half, yaw, topPulse),
      projectSquareCorner(center, -half, half, yaw, topPulse),
    ];
    const bottom = top.map(p => ({ x: p.x + drop.x, y: p.y + drop.y }));
    const low = top.reduce((best, point, i) => point.y > top[best].y ? i : best, 0);
    const prev = (low + 3) % 4;
    const next = (low + 1) % 4;
    const sideFaces = [
      {
        points: [top[prev], top[low], bottom[low], bottom[prev]],
        edge: [prev, low],
      },
      {
        points: [top[low], top[next], bottom[next], bottom[low]],
        edge: [low, next],
      },
    ].sort((a, b) => avgX(a.points) - avgX(b.points));

    return {
      top,
      bottom,
      thickness,
      sideFaces,
    };
  }

  function projectSquareCorner(center, x, y, yaw, scale) {
    return {
      x: center.x + (x * Math.cos(yaw) - y * Math.sin(yaw)) * scale,
      y: center.y + (x * Math.sin(yaw) + y * Math.cos(yaw)) * scale,
    };
  }

  function avgX(points) {
    return points.reduce((sum, p) => sum + p.x, 0) / points.length;
  }

  function drawDiceFace(ctx, points, value, opts) {
    const innerPoints = insetPolygon(points, opts.bevel || 4);
    const gradient = ctx.createLinearGradient(innerPoints[0].x, innerPoints[0].y, innerPoints[2].x, innerPoints[2].y);
    gradient.addColorStop(0, opts.fillA);
    gradient.addColorStop(1, opts.fillB);

    ctx.save();
    roundedPolygonPath(ctx, points, opts.radius);
    ctx.fillStyle = opts.rimA || '#c8ccd0';
    ctx.fill();
    ctx.clip();
    drawBevelBands(ctx, points, opts);
    roundedPolygonPath(ctx, innerPoints, Math.max(2, opts.radius - (opts.bevel || 4) * 0.85));
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.clip();
    drawFaceShade(ctx, points, opts.side !== 'top');
    drawPipsOnQuad(ctx, opts.side === 'top' ? points : innerPoints, value, opts);
    ctx.restore();

    ctx.save();
    roundedPolygonPath(ctx, points, opts.radius);
    ctx.strokeStyle = opts.stroke;
    ctx.lineWidth = opts.side === 'top' ? 0.26 : 0.2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  function drawBevelBands(ctx, points, opts) {
    const band = opts.bevel || 4;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = band;
    ctx.strokeStyle = opts.rimA || '#c8ccd0';
    drawEdge(ctx, points[0], points[1]);
    drawEdge(ctx, points[3], points[0]);
    ctx.strokeStyle = opts.rimB || '#ffffff';
    drawEdge(ctx, points[1], points[2]);
    drawEdge(ctx, points[2], points[3]);
    ctx.restore();
  }

  function drawEdge(ctx, a, b) {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  function drawFaceShade(ctx, points, side) {
    const gradient = ctx.createLinearGradient(points[0].x, points[0].y, points[3].x, points[3].y);
    gradient.addColorStop(0, side ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.20)');
    gradient.addColorStop(1, side ? 'rgba(170,170,170,0.10)' : 'rgba(170,170,170,0.04)');
    ctx.fillStyle = gradient;
    ctx.fillRect(
      Math.min(...points.map(p => p.x)) - 2,
      Math.min(...points.map(p => p.y)) - 2,
      Math.max(...points.map(p => p.x)) - Math.min(...points.map(p => p.x)) + 4,
      Math.max(...points.map(p => p.y)) - Math.min(...points.map(p => p.y)) + 4
    );
  }

  function drawEdgeHighlights(ctx, shape) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(189, 189, 189, 0.42)';
    ctx.lineWidth = 0.35;
    roundedPolygonPath(ctx, shape.top, 11);
    ctx.stroke();
    ctx.restore();
  }

  function drawUsedOverlay(ctx, shape) {
    ctx.save();
    ctx.fillStyle = 'rgba(90, 96, 104, 0.30)';
    [...shape.sideFaces.map(face => face.points), shape.top].forEach(points => {
      roundedPolygonPath(ctx, points, 10);
      ctx.fill();
    });
    ctx.strokeStyle = 'rgba(189, 189, 189, 0.28)';
    ctx.lineWidth = 0.35;
    roundedPolygonPath(ctx, shape.top, 11);
    ctx.stroke();
    ctx.restore();
  }

  function roundedPolygonPath(ctx, points, radius) {
    const maxRadius = Math.min(radius, ...points.map((point, i) => {
      const prev = points[(i - 1 + points.length) % points.length];
      const next = points[(i + 1) % points.length];
      return Math.min(distance(point, prev), distance(point, next)) * 0.34;
    }));
    const center = polygonCenter(points);

    ctx.beginPath();
    points.forEach((point, i) => {
      const prev = points[(i - 1 + points.length) % points.length];
      const next = points[(i + 1) % points.length];
      const from = insetPoint(point, prev, maxRadius);
      const to = insetPoint(point, next, maxRadius);
      const control = pullPoint(point, center, Math.min(maxRadius * 0.16, 1.8));
      if (i === 0) ctx.moveTo(from.x, from.y);
      else ctx.lineTo(from.x, from.y);
      ctx.quadraticCurveTo(control.x, control.y, to.x, to.y);
    });
    ctx.closePath();
  }

  function drawPipsOnQuad(ctx, points, value, opts) {
    const spots = pipSpots(value);
    ctx.save();
    ctx.fillStyle = opts.pip;
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 0.45;
    for (const [u, v] of spots) {
      const p = quadPoint(points, u, v);

      ctx.beginPath();
      ctx.arc(p.x, p.y, opts.pipRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  function pipSpots(face) {
    const low = 0.235;
    const mid = 0.5;
    const high = 0.765;
    const map = {
      1: [[mid, mid]],
      2: [[low, low], [high, high]],
      3: [[low, low], [mid, mid], [high, high]],
      4: [[low, low], [high, low], [low, high], [high, high]],
      5: [[low, low], [high, low], [mid, mid], [low, high], [high, high]],
      6: [[low, low], [high, low], [low, mid], [high, mid], [low, high], [high, high]],
    };
    return map[face] || map[1];
  }

  function quadPoint(points, u, v) {
    const a = lerpPoint(points[0], points[1], u);
    const b = lerpPoint(points[3], points[2], u);
    return lerpPoint(a, b, v);
  }

  function lerpPoint(a, b, t) {
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    };
  }

  function insetPolygon(points, amount) {
    const center = polygonCenter(points);
    return points.map(point => pullPoint(point, center, amount));
  }

  function insetPoint(point, target, amount) {
    const len = distance(point, target) || 1;
    return {
      x: point.x + (target.x - point.x) / len * amount,
      y: point.y + (target.y - point.y) / len * amount,
    };
  }

  function pullPoint(point, center, amount) {
    const len = distance(point, center) || 1;
    return {
      x: point.x + (center.x - point.x) / len * amount,
      y: point.y + (center.y - point.y) / len * amount,
    };
  }

  function polygonCenter(points) {
    return {
      x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
      y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
    };
  }

  function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function ensureDiceCanvas(layer) {
    if (!layer) return null;
    let canvas = layer.querySelector('canvas.board-dice-canvas');
    if (!canvas) {
      layer.innerHTML = '';
      canvas = document.createElement('canvas');
      canvas.className = 'board-dice-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      layer.appendChild(canvas);
      observeDiceCanvas(canvas, layer);
    }
    return canvas;
  }

  function observeDiceCanvas(canvas, layer) {
    let scheduled = false;
    const redraw = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        if (canvas.isConnected) canvas.__diceRedraw?.();
      });
    };
    if (window.ResizeObserver) {
      canvas.__diceResizeObserver = new window.ResizeObserver(redraw);
      canvas.__diceResizeObserver.observe(layer);
    } else {
      window.addEventListener?.('resize', redraw);
      window.addEventListener?.('orientationchange', redraw);
    }
  }

  function sizeCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.__dpr = dpr;
  }

  function clearCanvas(canvas) {
    if (window.NarduDiceWebGL?.clearDiceScene?.(canvas)) return;

    sizeCanvas(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = canvas.__dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
  }

  function checkerMoveDuration() {
    const raw = parseInt(localStorage.getItem('narduh-animation-speed') || '60', 10);
    const value = Math.max(0, Math.min(100, Number.isFinite(raw) ? raw : 60));
    return Math.round(260 + value * 6);
  }

  function animateCheckerMove(opts = {}) {
    const fromEl = document.querySelector(`[data-point="${opts.from}"]`);
    const stackEl = fromEl?.querySelector('.stack');
    const checker = stackEl?.lastElementChild;
    if (!checker) return Promise.resolve(false);

    const movingChecker = opts.movingChecker || null;
    const source = (movingChecker || checker).getBoundingClientRect();
    const target = checkerTargetRect({
      color: opts.color,
      to: opts.to,
      source,
      destinationCount: opts.destinationCount || 0,
    });
    if (!target) {
      movingChecker?.remove();
      return Promise.resolve(false);
    }

    const clone = movingChecker || checker.cloneNode(true);
    clone.classList.add('board-flying-checker');
    clone.classList.remove('board-drag-checker');
    Object.assign(clone.style, {
      position: 'fixed',
      left: `${source.left}px`,
      top: `${source.top}px`,
      width: `${source.width}px`,
      height: `${source.height}px`,
      margin: '0',
      zIndex: '9999',
      pointerEvents: 'none',
      filter: 'drop-shadow(0 8px 18px oklch(0 0 0 / 0.46))',
      transform: 'translate3d(0, 0, 0) scale(1)',
    });
    if (!movingChecker) {
      document.body.appendChild(clone);
      checker.style.opacity = '0';
    }

    return animateCheckerArc(clone, source, target, opts.durationMs).then(() => {
      clone.remove();
      return true;
    });
  }

  function animateCheckerArc(clone, source, target, durationMs) {
    const duration = Number.isFinite(durationMs) ? Math.max(120, durationMs) : checkerMoveDuration();
    const start = {
      x: source.left,
      y: source.top,
    };
    const end = {
      x: target.x,
      y: target.y,
    };
    const control = checkerArcControlPoint(source, target);
    const landingScale = target.diameter && source.width ? target.diameter / source.width : 1;
    const startedAt = performance.now();

    return new Promise(resolve => {
      function frame(now) {
        const t = Math.min(1, (now - startedAt) / duration);
        const eased = easeInOutCubic(t);
        const x = quadraticPoint(start.x, control.x, end.x, eased);
        const y = quadraticPoint(start.y, control.y, end.y, eased);
        const lift = Math.sin(Math.PI * eased);
        const scale = 1 + (landingScale - 1) * eased + lift * 0.14;
        clone.style.transform = `translate3d(${x - start.x}px, ${y - start.y}px, 0) scale(${scale})`;
        clone.style.filter = `drop-shadow(0 ${Math.round(8 + lift * 18)}px ${Math.round(16 + lift * 24)}px oklch(0 0 0 / ${0.5 - lift * 0.08})) brightness(${1 + lift * 0.08})`;
        if (t < 1) {
          requestAnimationFrame(frame);
          return;
        }
        resolve();
      }
      requestAnimationFrame(frame);
    });
  }

  function quadraticPoint(start, control, end, t) {
    const inv = 1 - t;
    return inv * inv * start + 2 * inv * t * control + t * t * end;
  }

  function easeInOutCubic(t) {
    return t < 0.5
      ? 4 * t * t * t
      : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function checkerArcControlPoint(source, target) {
    const boardRect = document.getElementById('board')?.getBoundingClientRect();
    const start = {
      x: source.left + source.width / 2,
      y: source.top + source.height / 2,
    };
    const end = {
      x: target.x + source.width / 2,
      y: target.y + source.height / 2,
    };
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const lift = Math.min(260, Math.max(150, distance * 0.42));
    const middle = {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
    };
    if (!boardRect) {
      return {
        x: middle.x - source.width / 2,
        y: middle.y - lift - source.height / 2,
      };
    }

    const boardCenterY = boardRect.top + boardRect.height / 2;
    const bothTop = start.y < boardCenterY && end.y < boardCenterY;
    const bothBottom = start.y >= boardCenterY && end.y >= boardCenterY;
    let controlY;
    if (bothTop) {
      controlY = Math.max(start.y, end.y) + lift;
    } else if (bothBottom) {
      controlY = Math.min(start.y, end.y) - lift;
    } else {
      controlY = boardCenterY + (start.y < boardCenterY ? lift * 0.62 : -lift * 0.62);
    }
    return {
      x: middle.x - source.width / 2,
      y: controlY - source.height / 2,
    };
  }

  function checkerTargetRect(opts) {
    if (opts.to === 0) {
      const tr = document.querySelector(`.bear-track.${opts.color}`)?.getBoundingClientRect();
      if (!tr) return null;
      // A phone tray may be only 42px wide. Keep the landing point inside
      // the tray in both portrait and landscape, including a reversed board.
      const offset = Math.min(60, tr.width / 2);
      const cx = opts.color === 'white' ? tr.left + offset : tr.right - offset;
      return {
        x: cx - opts.source.width / 2,
        y: tr.top + tr.height / 2 - opts.source.height / 2,
      };
    }

    const targetPoint = document.querySelector(`[data-point="${opts.to}"]`);
    const targetRect = targetPoint?.getBoundingClientRect();
    if (!targetRect) return null;

    // A dragged checker is enlarged and one on the bar can be smaller.
    // Aim its centre at the final stack slot and scale around that centre.
    const measure = document.getElementById('checker-measure')?.getBoundingClientRect?.();
    const diameter = measure?.width || opts.source.width;
    const inset = measure?.height || boardCssPx('--checker-seat-inset', Math.max(6, currentCheckerSize() * 0.36));
    const gap = checkerStackGap(opts.destinationCount + 1, {
      checker: diameter,
      height: document.getElementById('board')?.getBoundingClientRect().height || targetRect.height * 2,
      inset,
    });
    const offset = inset + diameter / 2 + opts.destinationCount * gap;
    const centerY = targetPoint.classList.contains('bottom') ? targetRect.bottom - offset : targetRect.top + offset;
    return {
      diameter,
      x: targetRect.left + targetRect.width / 2 - opts.source.width / 2,
      y: centerY - opts.source.height / 2,
    };
  }

  function boardCssPx(name, fallback) {
    const board = document.getElementById('board');
    if (!board) return fallback;
    const value = parseFloat(getComputedStyle(board).getPropertyValue(name));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  // Static stacks and animation targets must occupy the same space. Leave a
  // free strip across the centre for dice, even for opposing stacks of 15.
  function checkerStackGap(count, { checker, height, inset }) {
    if (count <= 1) return 0;
    const available = height * (count >= 9 ? .48 : .43) - inset - checker;
    return Math.max(0, Math.min(checker * .95, available / (count - 1)));
  }

  function currentCheckerSize() {
    const checker = document.querySelector('.chk');
    const rect = checker?.getBoundingClientRect();
    if (rect?.height) return rect.height;
    return boardCssPx('--checker-size', 42);
  }

  function diceRollArea(color, diceCount) {
    const board = document.getElementById('board');
    const bar = board?.querySelector('.bar');
    const boardRect = board?.getBoundingClientRect();
    const barRect = bar?.getBoundingClientRect();
    if (!boardRect || !barRect) return null;
    const dieSize = currentDieSize();

    const defaultGap = boardRect.height < 420 ? Math.max(42, dieSize + 12) : 46;
    // Keep a valid landing area on very short landscape boards.
    const topGap = Math.min(boardRect.height * 0.24, boardRect.height < 420 ? Math.max(52, dieSize + 18) : 70);
    const barLeft = barRect.left - boardRect.left;
    const barRight = barRect.right - boardRect.left;

    const viewColor = board.dataset.viewColor || 'white';
    const rollOnRight = color === viewColor;
    // Fixed rail margins would squeeze two dice into a single column on phones.
    const halfWidth = rollOnRight ? boardRect.width - barRight : barLeft;
    const railGap = Math.min(defaultGap, halfWidth * (diceCount === 2 ? 0.055 : 0.2));

    return {
      xMin: rollOnRight
        ? barRight + railGap + dieSize / 2
        : railGap + dieSize / 2,
      xMax: rollOnRight
        ? boardRect.width - railGap - dieSize / 2
        : barLeft - railGap - dieSize / 2,
      yMin: topGap + dieSize / 2,
      yMax: boardRect.height - topGap - dieSize / 2,
      diceCount,
    };
  }

  // Choose the same landing layout before a roll and when restoring a turn.
  // Prefer the middle lane, moving the pair together around tall checker stacks.
  function pairTargets(area, blockers) {
    if (area.diceCount !== 2) return null;
    const { xMin, xMax, yMin, yMax } = insetDiceArea(area);
    const size = currentDieSize();
    const step = Math.max(size * 1.35, size + currentDiceGap());
    const spare = xMax - xMin - step;
    if (spare < 0 || yMax <= yMin) return null;

    const offsets = [0, -0.125, 0.125, -0.25, 0.25, -0.375, 0.375, -0.5, 0.5];
    for (const dy of offsets) {
      const y = yMin + (0.5 + dy) * (yMax - yMin);
      for (const dx of offsets) {
        const x = xMin + (0.5 + dx) * spare;
        const pair = [{ x, y }, { x: x + step, y }];
        if (pair.every(spot => isSpotClear(spot, blockers, []))) return pair;
      }
    }
    return null; // No clear pair fits. Search for separate spots as usual.
  }

  function pickDicePlacement(color, diceCount) {
    const board = document.getElementById('board');
    const boardRect = board?.getBoundingClientRect();
    const area = diceRollArea(color, diceCount);
    if (!boardRect || !area || area.xMin >= area.xMax || area.yMin >= area.yMax) {
      return { geometryKey: diceGeometry()?.key,
        dice: fallbackDice(boardRect || { width: 640, height: 380 }, diceCount, color) };
    }

    const blockers = checkerBlockers();
    const targets = pairTargets(area, blockers);
    const dice = [];
    for (let i = 0; i < diceCount; i++) {
      dice.push(pickRestingSpot(area, blockers, dice, targets?.[i]));
    }
    return { geometryKey: diceGeometry()?.key, dice };
  }

  function pickOpeningPlacement(opening) {
    const hostArea = diceRollArea(opening.host.color || 'white', 1);
    const guestArea = diceRollArea(opening.guest.color || 'dark', 1);
    const blockers = checkerBlockers();
    const hostSpot = hostArea
      ? pickRestingSpot(hostArea, blockers, [])
      : fallbackDice(document.getElementById('board')?.getBoundingClientRect() || { width: 640, height: 380 }, 1, opening.host.color || 'white')[0];
    const guestSpot = guestArea
      ? pickRestingSpot(guestArea, blockers, [])
      : fallbackDice(document.getElementById('board')?.getBoundingClientRect() || { width: 640, height: 380 }, 1, opening.guest.color || 'dark')[0];
    return { geometryKey: diceGeometry()?.key, dice: [hostSpot, guestSpot] };
  }

  function pickRestingSpot(area, blockers, placed, target) {
    const spot = target ?? findClearSpot(area, blockers || [], placed, currentDieSize(), currentDiceGap());
    return {
      x: spot.x,
      y: spot.y,
      z: 0,
      rx: randomBetween(-4, 4),
      ry: randomBetween(-4, 4),
      rz: randomBetween(0, 360),
      seed: Math.random() * 1000,
    };
  }

  function settleBodies(bodies, area, blockers) {
    const settleArea = insetDiceArea(area);
    const placed = [];
    bodies.forEach(body => {
      body.z = 0;
      body.vz = 0;
      body.vx = 0;
      body.vy = 0;
      // The roll already glided the die to a checker-free target; trust it, and
      // only grid-search a fresh clear spot if no target was assigned.
      let x = body.targetX;
      let y = body.targetY;
      if (x === undefined) {
        const spot = findClearSpot(settleArea, blockers || [], placed, currentDieSize(), currentDiceGap());
        x = spot.x;
        y = spot.y;
      }
      body.x = clamp(x, settleArea.xMin, settleArea.xMax);
      body.y = clamp(y, settleArea.yMin, settleArea.yMax);
      placed.push({ x: body.x, y: body.y });
    });
  }

  function settleOpeningBodies(bodies, blockers) {
    bodies.forEach(body => {
      const settleArea = insetDiceArea(body.area);
      body.z = 0;
      body.vz = 0;
      body.vx = 0;
      body.vy = 0;
      let x = body.targetX;
      let y = body.targetY;
      if (x === undefined) {
        const spot = findClearSpot(settleArea, blockers || [], [], currentDieSize(), currentDiceGap());
        x = spot.x;
        y = spot.y;
      }
      body.x = clamp(x, settleArea.xMin, settleArea.xMax);
      body.y = clamp(y, settleArea.yMin, settleArea.yMax);
    });
  }

  function insetDiceArea(area) {
    if (!area) return null;
    const inset = Math.max(4, currentDiceGap() * 0.75);
    const xMin = area.xMin + inset;
    const xMax = area.xMax - inset;
    const yMin = area.yMin + inset;
    const yMax = area.yMax - inset;
    if (xMin >= xMax || yMin >= yMax) return area;
    return { ...area, xMin, xMax, yMin, yMax };
  }

  function separateRestingDice(a, b, area) {
    const minDistance = currentDieSize() + currentDiceGap();
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distanceValue = Math.hypot(dx, dy) || 1;
    if (distanceValue >= minDistance) return;
    const push = (minDistance - distanceValue) / 2;
    const nx = dx / distanceValue;
    const ny = dy / distanceValue;
    a.x = clamp(a.x - nx * push, area.xMin, area.xMax);
    a.y = clamp(a.y - ny * push, area.yMin, area.yMax);
    b.x = clamp(b.x + nx * push, area.xMin, area.xMax);
    b.y = clamp(b.y + ny * push, area.yMin, area.yMax);
  }

  function checkerBlockers() {
    const board = document.getElementById('board');
    const boardRect = board?.getBoundingClientRect();
    if (!boardRect) return [];
    const padding = Math.min(12, Math.ceil(currentDieSize() / 3));
    return [...board.querySelectorAll('.chk')].map(el => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left - boardRect.left - padding,
        right: r.right - boardRect.left + padding,
        top: r.top - boardRect.top - padding,
        bottom: r.bottom - boardRect.top + padding,
      };
    });
  }

  function isSpotClear(spot, blockers, placed) {
    const rect = spotRect(spot);
    if (blockers.some(blocker => rectsOverlap(rect, blocker))) return false;
    return !placed.some(other => Math.hypot(spot.x - other.x, spot.y - other.y) < currentDieSize() + currentDiceGap());
  }

  function spotRect(spot) {
    const dieSize = currentDieSize();
    return {
      left: spot.x - dieSize / 2,
      right: spot.x + dieSize / 2,
      top: spot.y - dieSize / 2,
      bottom: spot.y + dieSize / 2,
    };
  }

  function fallbackDice(boardRect, diceCount, color) {
    const dieSize = currentDieSize();
    const baseX = color === 'white' ? boardRect.width * 0.72 : boardRect.width * 0.28;
    const baseY = boardRect.height * 0.52;
    const dice = Array.from({ length: diceCount }, (_, i) => ({
      x: baseX + (i - (diceCount - 1) / 2) * (dieSize * 0.86),
      y: baseY + ((i % 2) ? 18 : -13),
      z: 0,
      rx: randomBetween(-3, 3),
      ry: randomBetween(-3, 3),
      rz: randomBetween(0, 360),
      seed: Math.random() * 1000,
    }));
    return dice;
  }

  function orientationFaces(top, seed = 0) {
    const available = FACE_POOL.filter(face => face !== top && face !== OPPOSITE[top]);
    const index = Math.abs(Math.floor(seed / 90)) % available.length;
    const front = available[index];
    const sideCandidates = available.filter(face => face !== front && face !== OPPOSITE[front]);
    const right = sideCandidates[Math.abs(Math.floor(seed / 37)) % sideCandidates.length];
    return { top, front, right };
  }

  function randomOrientation() {
    const top = 1 + Math.floor(Math.random() * 6);
    return orientationFaces(top, Math.random() * 1440);
  }

  function randomBetween(min, max) {
    return min + Math.random() * (max - min);
  }

  function randomSign() {
    return Math.random() > 0.5 ? 1 : -1;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function speedOf(body) {
    return Math.hypot(body.vx, body.vy);
  }

  function diceHit(intensity) {
    const now = performance.now();
    if (now - lastDiceHitAt < HIT_COOLDOWN_MS) return;
    lastDiceHitAt = now;
    window.NarduSound?.diceHit?.(intensity);
  }

  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  return {
    animateCheckerMove,
    checkerStackGap,
    animateDiceRoll,
    animateOpeningRoll,
    createDie,
    getDiceDebug,
    placeDiceLayer,
    renderOpeningDice,
    renderDice,
    usedDiceMask,
  };
})();
