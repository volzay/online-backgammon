'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const harness = require('./simulate-short-bot-regression');
const ROOT = path.join(__dirname, '..');
const MODEL = '0a120dd6657913e9eba41a821419be65e236055bbfa10d70e77d050d46b0bc53';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const swap = board => Int8Array.from(Array.from(board).reverse().map(value => -value));

function reviewPosition(runtime, row, {candidateLimit = 4} = {}) {
  const {game, engine, wildbgAnalyzer: wildbg} = runtime;
  const state = Object.assign(game.initialState('short'), row.position || {}, {
    turn: row.color, phase: 'move', dice: row.dice,
  });
  const prepared = row.board ? {board: row.board, die1: row.dice[0], die2: row.dice[1]}
    : engine.prepareWildbgRequest(state);
  if (!prepared) throw Error('Review position has no legal dice');
  const board = Array.from(prepared.board);
  const dice = [prepared.die1, prepared.die2].sort((a,b) => a-b);
  const positionKey = engine.positionKey(board, dice);
  const analysis = wildbg.analyze(Int8Array.from(board), dice[0], dice[1], false);
  if (!analysis.moves?.length) throw Error('No review candidates');
  const candidates = analysis.moves.filter((move, index) => index === 0
    || analysis.moves[0].equity - move.equity <= 0.06).slice(0, candidateLimit);
  const reviewed = candidates.map((candidate, rank) => {
    const responses = [];
    const replyBoard = swap(candidate.position);
    const terminal = wildbg.evaluate(replyBoard);
    const terminalWin = terminal.probabilities.win === 0 || terminal.probabilities.win === 1;
    const ownOff = 15 - Array.from(candidate.position).filter(v=>v>0).reduce((a,b)=>a+b,0);
    const otherOff = 15 + Array.from(candidate.position).filter(v=>v<0).reduce((a,b)=>a+b,0);
    for (let first=1; first<=6; first++) for (let second=first; second<=6; second++) {
      const weight = first === second ? 1 : 2;
      // Terminal results must not be sent back through move generation.
      let equity, play;
      if (terminalWin && (ownOff === 15 || otherOff === 15)) {
        equity = -terminal.equity; play = [];
      } else {
        const reply = wildbg.analyze(replyBoard, first, second, false).moves?.[0];
        if (!reply || !Number.isFinite(reply.equity)) throw Error('Incomplete opponent response');
        equity = -reply.equity; play = reply.play;
      }
      responses.push({dice:[first,second], weight, equity, play});
    }
    if (responses.length !== 21 || responses.reduce((n,r)=>n+r.weight,0) !== 36) throw Error('Incomplete dice distribution');
    return {rank, position:Array.from(candidate.position), baseEquity:candidate.equity,
      replyEquity:responses.reduce((n,r)=>n+r.weight*r.equity,0)/36, responses};
  });
  const baseline = reviewed[0];
  const best = [...reviewed].sort((a,b)=>b.replyEquity-a.replyEquity || a.rank-b.rank)[0];
  const report = {schema:'short-reply-review-v1', modelSha256:MODEL, positionKey,
    board, dice, sourceSamples:Number(row.sourceSamples)||1, sourceTrainingId:row.trainingId,
    sourceDecisionId:row.decisionId, candidates:reviewed, gain:best.replyEquity-baseline.replyEquity};
  if (best !== baseline && report.gain >= 0.005) {
    report.lesson = {schema:'short-reply-36-v1', modelSha256:MODEL, positionKey, board, dice,
      sourceSamples:report.sourceSamples, diceOutcomes:21, diceWeight:36,
      baselinePosition:baseline.position, chosenPosition:best.position,
      baselineReplyEquity:baseline.replyEquity, chosenReplyEquity:best.replyEquity,
      candidatesReviewed:reviewed.length, evidenceHash:digest(reviewed)};
    report.lesson.id = digest(report.lesson);
    if (!engine.validVerifiedLesson(report.lesson)) throw Error('Reviewer produced an invalid lesson');
  }
  return report;
}

function loadReviewer() {
  const actual = createHash('sha256').update(fs.readFileSync(path.join(ROOT,'vendor/wildbg/wildbg_wasm_bg.wasm'))).digest('hex');
  if (actual !== MODEL) throw Error('Reviewer model bytes differ from the supported runtime');
  return harness.loadRuntime();
}

function main(argv=process.argv.slice(2)) {
  const [input, output, mode='all'] = argv;
  if (!input || !output) throw Error('Usage: node scripts/short-bot-reply-review.js INPUT OUTPUT [initial|all]');
  const runtime = loadReviewer();
  const rows = JSON.parse(fs.readFileSync(input));
  const initial = runtime.game.initialState('short'); initial.phase='move'; initial.turn='white'; initial.dice=[1,2];
  const initialBoard = Array.from(runtime.engine.prepareWildbgRequest(initial).board).join(',');
  const unique = new Map();
  for (const row of rows) {
    const state = Object.assign(runtime.game.initialState('short'),row.position,{turn:row.color,phase:'move',dice:row.dice});
    const prepared = runtime.engine.prepareWildbgRequest(state);
    if (!prepared || (mode === 'initial' && Array.from(prepared.board).join(',') !== initialBoard)) continue;
    const key = runtime.engine.positionKey(prepared.board, row.dice);
    const previous = unique.get(key);
    if (previous) previous.sourceSamples++;
    else unique.set(key,{...row,sourceSamples:1});
  }
  const result = {schema:'short-reply-review-batch-v1', complete:false, total:unique.size, reviews:[], lessons:[]};
  const save = () => fs.writeFileSync(output, JSON.stringify(result,null,2));
  save();
  for (const row of unique.values()) {
    const review = reviewPosition(runtime,row);
    result.reviews.push(review);
    if (review.lesson) result.lessons.push(review.lesson);
    save();
    console.log(JSON.stringify({done:result.reviews.length,total:result.total,dice:review.dice,gain:review.gain,lesson:Boolean(review.lesson)}));
  }
  result.complete = true; save();
}
if (require.main === module) main();
module.exports = {reviewPosition, loadReviewer, MODEL, digest};
