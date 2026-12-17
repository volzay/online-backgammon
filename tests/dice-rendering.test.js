const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");

test("WebGL dice use a uniform orthographic camera and recover their context", () => {
  const source = fs.readFileSync(path.join(ROOT, "dice-webgl.js"), "utf8");
  assert.match(source, /const matrix = orthoBoardMatrix\(/);
  assert.match(source, /webglcontextlost/);
  assert.match(source, /event\.preventDefault\(\)/);
  assert.match(source, /webglcontextrestored/);
  assert.match(source, /renderers\.delete\(canvas\)/);
  assert.match(source, /gl\.isContextLost/);
  assert.match(source, /const VIEW_TILT =/);
});

test("board dice use drop-and-settle physics without the old disappearing-canvas path", () => {
  const board = fs.readFileSync(path.join(ROOT, "board-engine.js"), "utf8");
  const controller = fs.readFileSync(path.join(ROOT, "game-controller.js"), "utf8");

  assert.match(board, /const DICE_ROLL_MS = 720;/);
  assert.match(board, /function settleProgress\(/);
  assert.match(board, /body\.settleFromX === undefined/);
  assert.match(board, /function findClearSpot\(/);
  assert.match(controller, /if \(isRolling\) return;/);
  assert.doesNotMatch(controller, /layer\.innerHTML = '';/);
  // System commit/reveal uses a shorter visual settle after proof verification;
  // quicknet and legacy rolls keep their previous opening/default durations.
  assert.match(controller, /duration: fair\.proof\?\.protocol === 'system-csprng-v1' \? 380 : 800/);
  assert.match(controller, /duration: fair\.proof\?\.protocol === 'system-csprng-v1' \? 380 : undefined/);
  assert.match(board, /const duration = opts\.duration \|\| DICE_ROLL_MS;/);
  assert.match(board, /const duration = opts\.duration \|\| \(DICE_ROLL_MS \+ 80\);/);
  assert.match(controller, /Opening roll failed/);
  assert.match(controller, /Turn roll failed/);
});

for (const protocol of ['system-csprng-v1', 'drand-quicknet-v1', undefined]) {
  test(`incoming ${protocol || 'legacy'} dice choose only their protocol animation duration and preserve the canvas`, async () => {
    const controller = fs.readFileSync(path.join(ROOT, 'game-controller.js'), 'utf8');
    const captured = [];
    const layer = { dataset: {} };
    Object.defineProperty(layer, 'innerHTML', { set() { throw new Error('The existing dice layer must not be destroyed.'); } });
    const proof = protocol ? { protocol } : undefined;
    const state = { rollToken: 'fixture-token', turn: 'dark', rolled: [2, 4],
      openingRoll: { host: 2, guest: 4, fairDiceProof: proof }, history: [{ fairDiceProof: proof }] };
    const context = vm.createContext({ state, isRolling: true, console,
      document: { getElementById: () => layer }, NarduSound: { dice() {} },
      DICE_VISUAL_TIMEOUT_MS: 1600,
      visualAnimationWithDeadline: start => Promise.resolve().then(start),
      NarduBoardEngine: {
        animateOpeningRoll(options) { captured.push({ kind: 'opening', ...options }); return Promise.resolve(); },
        animateDiceRoll(options) { captured.push({ kind: 'turn', ...options }); return Promise.resolve(); },
      }, trayRollAnimation: () => Promise.resolve(), boardDiceFaces: values => values,
      render() {}, scheduleOpeningTurnRoll() {}, ensureAutoProgress() {}, OPENING_RESULT_PAUSE_MS: 1 });
    const start = controller.indexOf('function animateRemoteIncomingOpeningRoll()');
    const end = controller.indexOf('function renderUndo()', start);
    assert.ok(start >= 0 && end > start);
    vm.runInContext(controller.slice(start, end), context);
    context.animateRemoteIncomingOpeningRoll();
    await Promise.resolve();
    context.animateRemoteIncomingRoll();
    await Promise.resolve();
    assert.equal(captured.length, 2);
    assert.equal(captured[0].duration, protocol === 'system-csprng-v1' ? 380 : 800);
    assert.equal(captured[1].duration, protocol === 'system-csprng-v1' ? 380 : undefined);
    assert.equal(captured.every(options => options.layer === layer && options.token === state.rollToken), true);
    assert.equal(layer.dataset.boardDiceCount, '2');
  });
}

test("the first player transfers opening dice without another throw", () => {
  const controller = fs.readFileSync(path.join(ROOT, "game-controller.js"), "utf8");
  const transition = controller.slice(
    controller.indexOf("async function startOpeningTurnRoll()"),
    controller.indexOf("function canConfirmPracticeTurn()"),
  );

  assert.match(transition, /NarduOpeningTurn\.start\(state, NarduGame\)/);
  assert.match(transition, /'opening-turn'/);
  assert.match(transition, /await publishRemoteState\(\{ protectedRoll: true \}\)/);
  assert.doesNotMatch(transition, /animateDiceRoll|shaDiceRoll|NarduSound\.dice/);
  const html = fs.readFileSync(path.join(ROOT, 'room.html'), 'utf8');
  assert.ok(html.indexOf('src="opening-turn.js"') < html.indexOf('src="game-controller.js'));

});

test('Canvas and WebGL settle to the requested screen angles without a last-frame snap', () => {
  // Expose the private geometry functions only inside these isolated test contexts.
  function geometry(file, name) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const window = { innerWidth: 1024, innerHeight: 768 };
    const before = source.lastIndexOf('\n  return {');
    assert.ok(before > 0);
    vm.runInNewContext(source.slice(0, before) + '\n  window.geometry = ' + name + ';' +
      source.slice(before), { window, document: {} });
    return window.geometry;
  }
  const bodyTransform = geometry('dice-webgl.js', 'bodyTransform');
  const dieShape = geometry('board-engine.js', 'dieShape');
  for (const degrees of [-9, 7]) {
    const restYaw = degrees * Math.PI / 180;
    for (const rolling of [true, false]) {
      const body = { x: 620, y: 240, z: 0, rx: 120, ry: -215, rz: 582, rolling, settle: 1, restYaw };
      const { rot } = bodyTransform(body, 820, 480);
      const glAngle = Math.atan2(-rot[1], rot[0]);
      const { top, front, right } = dieShape(body);
      const [a, b] = top;
      const canvasAngle = Math.atan2(b.y - a.y, b.x - a.x);
      assert.ok(Math.abs(glAngle - restYaw) < 1e-8);
      assert.ok(Math.abs(canvasAngle - restYaw) < 1e-8);
      // In an orthographic view the projected area of a unit face equals
      // its normal's Z component. Both sides must clear the pip threshold.
      assert.ok(rot[8] > 0.9 && -rot[5] > 0.15 && rot[2] > 0.15);
      for (const [quad, expected] of [[top, rot[8]], [front, -rot[5]], [right, rot[2]]]) {
        const [p, q, , r] = quad;
        const area = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
        assert.ok(Math.abs(area / (45 * 45) - expected) < 1e-8);
      }
    }
  }
});
