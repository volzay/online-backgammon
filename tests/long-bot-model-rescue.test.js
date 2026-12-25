'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../scripts/generate-long-bot-shadow-replay');
const {liveOptions} = require('../scripts/long-bot-board-model-worker');
const {FENCE_ATTACK_NATIVE_CACHE_POLICY} = require('../scripts/long-bot-paired-rollout');
const {game,engine} = H.loadRuntime();

function board(rear, opponentHome, off = 0) {
  return H.stateFromSnapshot({
    turn:'white', firstMoveDone:{white:true,dark:true}, off:{white:0,dark:off},
    dice:[4,6], rolled:[4,6], points:{
      24:{color:'white',count:rear}, 19:{color:'white',count:rear},
      7:{color:'white',count:15-2*rear}, [opponentHome ? 17 : 12]:{color:'dark',count:15-off},
    },
  });
}

test('the common model exit guard protects real rescue opportunities and the final two rear checkers', async () => {
  const {preservesBoardModelKoksRescue} = await import('../bot-engine/long/engine.ts');
  const hold = {features:{missedKoksRescue:1}}, release = {features:{missedKoksRescue:0}};
  const eligible = state => preservesBoardModelKoksRescue(state,'white',hold,release);
  assert.equal(eligible(board(5,false)),true);
  assert.equal(eligible(board(5,true)),false);
  assert.equal(eligible(board(5,true,1)),false);
  assert.equal(eligible(board(1,false)),false);
  assert.equal(preservesBoardModelKoksRescue(board(5,true),'white',release,hold),true);
});

test('the same slower-exit advice reaches deeper analysis only when a rescue is not at stake', () => {
  // Synthetic recommendations exercise the exact live ranking path without
  // creating any training records or treating the claimed gain as evidence.
  const proposal = [{from:7,to:3,die:4},{from:7,to:1,die:6}];
  for (const [state,reason] of [
    [board(5,false),'deep-safety'],
    [board(5,true),'koks-risk'],
    [board(1,false),'koks-risk'],
  ]) {
    const options = liveOptions(state);
    engine.beginExperienceSession('exit-guard');
    engine.setExperience([],'server');
    const cold = engine.rank(state,options)[0];
    assert.equal(cold.features.boardModelLessonRejection,undefined);
    assert.ok(H.applyLegalSequence(game,state,proposal));
    const described = engine.describeSequence(state,proposal,options);
    assert.ok(described.features.startZoneReduction < cold.features.startZoneReduction);
    const lesson = {
      ...require('./fixtures/long-bot-live-transfer.json').lessons[0],
      policyImplementationId:FENCE_ATTACK_NATIVE_CACHE_POLICY.policyImplementationId,
      positionKey:engine.boardLessonPositionKey(state), contextKey:cold.experience.contextKey,
      actionKey:cold.experience.actionKey, preferredMoves:proposal, preferredActionKey:described.experience.actionKey,
    };
    engine.setExperience([lesson],'server');
    assert.equal(engine.experienceSize(),1);
    const warm = engine.rank(state,options)[0];
    assert.equal(warm.features.boardModelLessonRejection,reason);
    assert.equal(H.afterPositionKey(warm.after),H.afterPositionKey(cold.after));
    engine.setExperience([],'server');
  }
});
