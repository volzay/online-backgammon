'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const library = require('../scripts/long-bot-training-library');
const worker = require('../scripts/long-bot-training-library-worker');
const teacher = require('../scripts/long-bot-board-model-worker');
const fixture = require('./fixtures/long-bot-board-learning-rooms.json');
const lock = require('../ops/timeweb/training-queue-runtime-lock.json');

test('partial claims verify the full move, skip the teacher and cannot mint a lesson', async () => {
  const turn = library.verifyTurn({...fixture.positions[0],actor:'bot'});
  const claim = { classificationStatus:'partial',cursor:0,turn };
  assert.deepEqual(await worker.reviewClaim(claim),{status:'history-only',turnIndex:0,positionHash:turn.positionHash});
  await assert.rejects(worker.reviewClaim({...claim,turn:{...turn,positionHash:'bad'}}),/identity changed/);
  await assert.rejects(worker.reviewClaim({...claim,classificationStatus:'ready',classification:{historyVerified:true}}),/continuation missing/);
});
test('a pending paired screen is kept even across a new calculation of the roots', async t => {
  const turn = {...library.verifyTurn({...fixture.positions[0],actor:'bot'}),sourceTurnIndex:17};
  const claim = { classificationStatus:'ready',cursor:0,turn,classification:{historyVerified:true},
    replayTape:[],resumePhase:'terminal-screen' };
  const batches = {};
  t.mock.method(teacher,'reviewTurn',async (position,source,index,id,opts) => {
    assert.equal(opts.resumeScreen,true);
    assert.equal(opts.analysisStore,batches);
    assert.equal(opts.maxRootPositions,256);
    return {status:'capacity',phase:'analysis',turnIndex:index};
  });
  const result = await worker.reviewClaim(claim,{runtimeDigest:lock.libraryRuntime},null,batches);
  assert.equal(result.sourceTurnIndex,17);
  assert.equal(result.positionHash,turn.positionHash);
});
test('training release retains the unchanged playing policy and only replaces the three review files', () => {
  const old = require('../ops/timeweb/fence-attack-runtime-lock.json');
  assert.equal(lock.policy,old.policy);
  const files = Object.keys(lock.files).filter(f => lock.files[f]!==old.files[f]);
  assert.deepEqual(files.sort(),['scripts/long-bot-board-model-worker.js','scripts/long-bot-model-terminal-screen.js','scripts/long-bot-training-library-worker.js']);
});

test('coverage release pins the live playing policy and both server identities', () => {
  const active = require('../ops/timeweb/coverage-runtime-lock.json');
  const causal = require('../scripts/long-bot-causal-worker');
  assert.equal(active.policy,causal.policyImplementationId());
  if(process.version===active.node && process.versions.v8===active.v8) {
    assert.equal(worker.identity().runtimeDigest,active.libraryRuntime);
    assert.equal(causal.runtimeDigest(),active.causalRuntime);
  }
});
