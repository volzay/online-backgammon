'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../scripts/generate-long-bot-shadow-replay');
const teacher = require('../scripts/long-bot-board-model-worker');
const { game, engine } = H.loadRuntime();
const id = teacher.identity();
const source = { trainingGameId:'test-game', fingerprint:'a'.repeat(64), roomCode:'test' };

function turn() {
  const state = H.stateFromSnapshot({
    turn:'white', firstMoveDone:{white:true,dark:true}, off:{white:9,dark:9},
    points:{ ...Object.fromEntries([1,2,3,4,5,6].map(i => [i,{color:'white',count:1}])),
      18:{color:'dark',count:6} },
    dice:[1,2], rolled:[1,2],
  });
  return { state, sourceTurnIndex:15, executedMoves:game.bestMoveSequences(state,state.turn)[0] };
}

function memoryStore() {
  const files = new Map();
  return { files,
    read(key) { return files.has(key) ? JSON.parse(files.get(key)) : null; },
    write(key, value) { files.set(key, JSON.stringify(value)); },
  };
}

test('restarts consume only missing complete reply batches and match an uninterrupted review', async () => {
  const store = memoryStore();
  const options = { analysisStore:store, maxWorkBatches:1 };
  const full = await teacher.reviewTurn(turn(),source,0,id);
  const first = await teacher.reviewTurn(turn(),source,0,id,options);
  assert.equal(first.status,'capacity');
  assert.equal(first.reason,'analysis-budget');
  assert.equal(first.analysis.completed,4);
  const { key } = first.analysis;
  const second = await teacher.reviewTurn(turn(),source,0,id,options);
  assert.deepEqual(second.analysis,{ key, total:21, resumed:4, completed:8 });
  const { analysis, ...result } = await teacher.reviewTurn(turn(),source,0,id,{ analysisStore:store });
  assert.deepEqual(analysis,{ key, total:21, resumed:8, completed:21 });
  assert.deepEqual(result,full);
  assert.equal(store.read(key).scores.every(s => s.rolls === 21 && s.distributionWeight === 36),true);
  assert.ok(store.files.get(key).length < 500000);
});

test('8JPN saves scores in legal board order despite in-place tactical sorting', async () => {
  const fixture = require('./fixtures/long-bot-board-learning-rooms.json');
  const board = fixture.positions.find(p => p.room === '8JPN-KUD8');
  const analysisStore = memoryStore();
  const review = options => teacher.reviewTurn(structuredClone(board),source,board.turnIndex,id,
    { analysisStore,...options });
  const { analysis:first, ...full } = await review({});
  const { analysis:second, ...restored } = await review({ maxWorkBatches:0 });
  assert.equal(first.total,30);
  assert.equal(second.resumed,first.total);
  assert.equal(full.reason,'score-threshold');
  assert.deepEqual(restored,full);
});

test('mismatched sources, releases and incomplete roll coverage never reuse a checkpoint', async () => {
  const store = memoryStore();
  const options = { analysisStore:store, maxWorkBatches:1 };
  const original = await teacher.reviewTurn(turn(),source,0,id,options);
  const saved = store.read(original.analysis.key);
  for (const [t,s,release] of [
    [turn(),{...source,fingerprint:'b'.repeat(64)},id],
    [turn(),source,{...id,runtimeDigest:'c'.repeat(64)}],
    [{...turn(),sourceTurnIndex:16},source,id],
  ]) {
    const next = await teacher.reviewTurn(t,s,0,release,{...options,maxWorkBatches:0});
    assert.notEqual(next.analysis.key,original.analysis.key);
    assert.equal(next.analysis.resumed,0);
  }
  store.write(original.analysis.key,{...saved,key:'other'});
  await assert.rejects(teacher.reviewTurn(turn(),source,0,id,options),/Invalid board analysis checkpoint/);
  saved.scores[0].rolls = 20;
  store.write(original.analysis.key,saved);
  await assert.rejects(teacher.reviewTurn(turn(),source,0,id,options),/Incomplete teacher dice coverage/);
});

test('a slower exit requires live applicability and a strict terminal win, even on resume', async t => {
  // Synthetic policy for this integration boundary. The native rules, board
  // enumeration, 21-roll evaluations and live lesson validator remain real.
  let proposal = null, applies = true;
  t.mock.method(engine,'setExperience',patterns => { proposal = patterns[0]; });
  t.mock.method(engine,'rank',(state,options) => {
    const sequence = proposal?.preferredMoves ?? [{from:6,to:5,die:1},{from:5,to:3,die:2}];
    const d = engine.describeSequence(state,sequence,options);
    return { 0:{...d,sequence,after:H.applyLegalSequence(game,state,sequence),
      features:{...d.features,startZoneReduction:proposal ? 0 : 1,boardModelLessonApplied:proposal && applies ? 1 : 0} } };
  });
  const analysisStore = memoryStore();
  const first = await teacher.reviewTurn(turn(),source,0,id,{
    analysisStore,screenLesson:async () => ({ status:'capacity', key:'f'.repeat(64) }),
  });
  assert.equal(first.phase,'terminal-screen');
  assert.equal(first.analysis.completed,21);
  const resume = comparison => teacher.reviewTurn(turn(),source,0,id,{
    analysisStore,maxWorkBatches:0,
    screenLesson:async () => ({status:'complete',complete:true,accepted:true,comparison}),
  });
  const tie = await resume(0);
  assert.equal(tie.reason,'screen-tie');
  assert.equal(tie.lesson,undefined);
  assert.equal(tie.analysis.resumed,21);
  applies = false;
  const veto = await resume(1);
  assert.equal(veto.reason,'not-applied');
  assert.equal(veto.lesson,undefined);
  applies = true;
  const win = await resume(1);
  assert.equal(win.status,'model-reviewed');
  assert.equal(win.lesson.screening.comparison,1);
  assert.notEqual(win.learnedAction,win.coldAction);
  assert.equal(proposal,undefined);
  const legacy = await teacher.reviewTurn(turn(),source,0,id,{ analysisStore,maxWorkBatches:0 });
  assert.equal(legacy.reason,'safety');
  assert.equal(legacy.lesson,undefined);
});
