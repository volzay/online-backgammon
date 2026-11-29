'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Opening = require('../opening-turn.js');
const { rules, validateTransition, positionHash } = require('../lib/fair-dice-rules.js');
const clone = value => JSON.parse(JSON.stringify(value));

function opened(variant, winner, protocol = 'system-csprng-v1') {
  const initial = Opening.initialize(Object.assign(clone(rules.initialState(variant)), {
    mode:'remote', roomCode:'TEST-OPEN', startedAt:1790000000000,
  }));
  const pair = winner === 'white' ? [6, 1] : [2, 5];
  const proof = { protocol, dice:pair, rerolls:0, sha256:'a'.repeat(64), sha256Input:'fixed-opening-proof',
    request:{ id:'opening-proof-1', nonce:1, label:'opening', color:'none', variant,
      roomCode:initial.roomCode, gameId:'fixed-game', positionHash:'b'.repeat(64) } };
  const state = clone(initial);
  rules.decideOpeningRoll(state, { color:'white', die:pair[0] }, { color:'dark', die:pair[1] });
  Object.assign(state.openingRoll, { fairDiceProof:clone(proof), sha256:proof.sha256,
    sha256Input:proof.sha256Input, rerolls:0 });
  Object.assign(state.history[0], { openingMove:true, fairDiceProof:clone(proof), sha256:proof.sha256,
    sha256Input:proof.sha256Input, rerolls:0 });
  return { initial, state, pair, proof };
}

for (const variant of ['long', 'short']) for (const winner of ['white', 'dark']) {
  for (const protocol of ['system-csprng-v1', 'drand-quicknet-v1']) {
    test(`${variant} ${winner} uses the single issued ${protocol} opening pair through move, undo and next turn`, () => {
      const x = opened(variant, winner, protocol), actor = { actorColor:winner, fairDiceProtocol:protocol };
      assert.equal(validateTransition(null, x.initial, { ...actor, allowInitial:true }), true);
      assert.equal(validateTransition(x.initial, x.state, { actorColor:'white', issuedProof:x.proof }), true);
      const ready = clone(x.state), history = clone(ready.history);
      assert.equal(Opening.start(ready, rules), true);
      assert.equal(ready.turn, winner);
      assert.equal(ready.phase, 'move');
      assert.deepEqual(ready.dice, x.pair);
      assert.deepEqual(ready.rolled, x.pair);
      assert.deepEqual(ready.history, history, 'transfer must not issue, duplicate or rewrite a proof');
      assert.deepEqual(ready.points, x.initial.points);
      assert.equal(Opening.isOpeningTurn(ready), true);
      assert.equal(Opening.start(ready, rules), false, 'transfer cannot reset spent dice');
      assert.equal(validateTransition(x.state, ready, actor), true);

      const sequence = rules.bestMoveSequences(clone(ready), winner)[0];
      assert.equal(sequence.length, 2);
      const moved = clone(ready);
      assert(rules.applyMove(moved, sequence[0].from, sequence[0].die, { autoEnd:false }));
      assert.equal(validateTransition(ready, moved, actor), true);
      assert.equal(validateTransition(x.state, moved, actor), true, 'a delayed transfer acknowledgement cannot lose the first move');
      assert.equal(validateTransition(moved, ready, actor), true, 'undo restores the opening pair without another roll');
      assert.equal(Opening.isOpeningTurn(moved), true);
      assert(rules.applyMove(moved, sequence[1].from, sequence[1].die, { autoEnd:false }));
      assert.equal(moved.dice.length, 0);
      const ended = clone(moved); rules.endTurn(ended);
      assert.equal(validateTransition(moved, ended, actor), true);
      assert.equal(ended.phase, 'roll');
      assert.notEqual(ended.turn, winner);
      assert.equal(Opening.isOpeningTurn(ended), false);

      for (const alter of [s => { s.phase = 'roll'; s.rolled = []; s.dice = []; },
        s => { s.dice = [3, 4]; s.rolled = [3, 4]; }]) {
        const forged = clone(ready); alter(forged);
        assert.throws(() => validateTransition(ready, forged, actor), e => e.code === 'fair_position_mismatch');
      }
      const downgrade = clone(ready); delete downgrade.openingDiceMode;
      assert.notEqual(positionHash(ready), positionHash(downgrade));
      assert.throws(() => validateTransition(ready, downgrade, actor), e => e.code === 'fair_epoch_changed');
    });
  }
}

test('old rounds retain their issued separate-roll transition', () => {
  const x = opened('long', 'white'); delete x.state.openingDiceMode; delete x.state.history[0].openingMove;
  assert(Opening.start(x.state, rules));
  assert.equal(x.state.phase, 'roll');
  assert.deepEqual(Array.from(x.state.dice), []);
});

test('invalid opening values cannot partly clear the known result', () => {
  const x = opened('short', 'dark'); x.state.openingRoll.host.die = 5;
  const before = clone(x.state);
  assert.throws(() => Opening.start(x.state, rules), /Invalid opening dice/);
  assert.deepEqual(clone(x.state), before);
});

const controller = fs.readFileSync(require.resolve('../game-controller.js'), 'utf8');
const transfer = controller.slice(controller.indexOf('async function startOpeningTurnRoll()'),
  controller.indexOf('function canConfirmPracticeTurn()'));
for (const mode of ['remote', 'bot', 'hotseat']) for (const variant of ['long', 'short']) {
  test(`${mode} ${variant} controller commits and places the same pair without requesting or animating another throw`, async () => {
    const x = opened(variant, 'dark'), calls = []; let accept;
    const pending = new Promise(resolve => { accept = resolve; });
    const context = vm.createContext({ state:clone(x.state), mode, remoteCode:'TEST-OPEN', practiceMode:false,
      window:{ NarduOpeningTurn:Opening }, NarduGame:rules, botAnalysisRestorePending:false,
      botAnalysisStartupGeneration:1, isRolling:false, fairDiceError:'', undoStack:[{}],
      NEXT_ROLL_DELAY_MS:200, Date, isRemoteHost:() => true,
      publishRemoteState:() => { calls.push('commit'); return pending; },
      render:() => calls.push('render'), persistRoomSnapshot:() => calls.push('persist'),
      ensureAutoProgress:() => calls.push('progress'), handleFairDiceFailure:() => { throw Error('Unexpected failure'); },
      shaDiceRoll:() => { throw Error('A second roll is forbidden'); },
      NarduSound:{ dice:() => { throw Error('A transfer is not a throw'); } },
    });
    vm.runInContext(transfer, context);
    const done = context.startOpeningTurnRoll();
    if (mode !== 'hotseat') {
      assert.equal(context.isRolling, true, 'interaction waits for the authoritative checkpoint');
      assert.equal(calls.includes('progress'), false);
      accept(true);
    }
    await done;
    assert.equal(context.isRolling, false);
    assert.equal(context.state.phase, 'move');
    assert.equal(context.state.turn, 'dark');
    assert.deepEqual(Array.from(context.state.dice), x.pair);
    assert.equal(context.state.rollToken, 'opening-turn:' + 'a'.repeat(16));
    assert.equal(calls.filter(x => x === 'commit').length, mode === 'hotseat' ? 0 : 1);
    assert.equal(calls.filter(x => x === 'progress').length, 1);
  });
}

const renderDice = controller.slice(controller.indexOf('function renderBoardDice()'), controller.indexOf('function turnName('));
const verifyRestore = controller.slice(controller.indexOf('async function verifyRestoredFairDiceState('),
  controller.indexOf('async function handleFairDiceFailure('));
for (const variant of ['long', 'short']) for (const color of ['white', 'dark']) {
  test(`${variant} ${color} renders both unchanged faces on the starting player's field and verifies its original opening receipt on reload`, async () => {
    const x = opened(variant, color); Opening.start(x.state, rules);
    const classes = new Set(), rendered = [], placements = [], checked = [];
    const layer = { dataset:{}, classList:{ add:(...xs) => xs.forEach(x => classes.add(x)),
      remove:(...xs) => xs.forEach(x => classes.delete(x)) } };
    const context = vm.createContext({ state:x.state, isRolling:false,
      document:{ getElementById:() => layer }, boardDiceFaces:faces => faces, boardDiceUsedMask:() => [false,false],
      NarduBoardEngine:{ placeDiceLayer:(_layer,o) => placements.push(o),
        renderDice:(_layer,faces) => rendered.push(Array.from(faces)), renderOpeningDice:() => { throw Error('Pair must be on one side'); } },
      window:{ NarduOpeningTurn:Opening, NARDU_ENV:{ fairDicePublicKey:'b'.repeat(64) },
        NarduFairDice:{ verifyProof:async (_proof,options) => { checked.push(options.context);return { reservationVerified:true,commitmentVerified:true }; } } },
    });
    vm.runInContext(renderDice+'\n'+verifyRestore, context);
    context.renderBoardDice();
    assert.deepEqual(rendered, [x.pair]);
    assert.equal(placements[0].color, color);
    assert.equal(placements[0].diceCount, 2);
    assert.equal(classes.has('head-home-'+color), true);
    assert.equal(classes.has('head-home-'+(color === 'white' ? 'dark' : 'white')), false);
    assert.equal(await context.verifyRestoredFairDiceState({ state:x.state, version:2 },
      { protocol:'system-csprng-v1', gameId:'fixed-game' }, x.state.roomCode), true);
    assert.equal(checked[0].label, 'opening');
    assert.equal(checked[0].color, 'none');
  });
}

test('native bot execution anchors recognize the original opening receipt', () => {
  const source = controller.slice(controller.indexOf('function matchesDecisionHistory('),
    controller.indexOf('function initialBotDecisionExecution('));
  const x = opened('long', 'dark'); Opening.start(x.state, rules);
  const moves = Array.from(rules.bestMoveSequences(x.state, 'dark')[0], m => ({ from:m.from,to:m.to,die:m.die }));
  for (const move of moves) assert(rules.applyMove(x.state, move.from, move.die, { autoEnd:false }));
  const c = vm.createContext({}); vm.runInContext(source, c);
  const anchor = { eventCount:x.state.history.length, rollHash:x.proof.sha256 };
  assert.equal(c.matchesDecisionHistory(x.state.history, anchor, 'dark', moves), true);
  assert.equal(c.matchesDecisionHistory(x.state.history, anchor, 'white', moves), false);
  assert.equal(c.matchesDecisionHistory(x.state.history, { ...anchor, rollHash:'c'.repeat(64) }, 'dark', moves), false);
});
