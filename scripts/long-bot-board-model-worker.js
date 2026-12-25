#!/usr/bin/env node
'use strict';
// Deterministic, model-scoped self-improvement. These are NOT terminal outcome
// confidence certificates and never enter long_bot_causal_evidence.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { loadRuntime, stateFromSnapshot, afterPositionKey, canonicalMoveKey,
  canonicalMoves, applyLegalSequence, stableStringify } = require('./generate-long-bot-shadow-replay');
const { runtimeClosureFiles, supabaseRpc } = require('./long-bot-causal-worker');
const { policyImplementationId } = require('./build-long-bot-engine');
const Opening = require('../opening-turn');
const ROOT = path.join(__dirname, '..');
const VERSION = 'long-board-model-review-v1';
const WEIGHTS = Object.freeze({ opponentHeadFreedom:48000, headLandingExposure:62000,
  headRelease:9800, foothold:4300, homeEntry:145000, rushPenalty:12500,
  trapRisk:62000, escapeGatewayRisk:800000, distribution:780 });
function sha(value) { return createHash('sha256').update(value).digest('hex'); }
function identity({ production = false } = {}) {
  const files = [...runtimeClosureFiles().map(([name]) => name), 'scripts/long-bot-board-model-worker.js', 'opening-turn.js'].sort();
  const h = createHash('sha256').update(`${VERSION}\0${process.version}\0${process.versions.v8}\0`);
  for (const name of files) {
    const file = path.join(ROOT, name), stat = fs.lstatSync(file);
    if (production && (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022) || stat.nlink !== 1
      || fs.realpathSync(file) !== file)) throw Error('Board reviewer closure is not immutable');
    h.update(name).update('\0').update(fs.readFileSync(file)).update('\0');
  }
  const { engine } = loadRuntime();
  if (engine.policyImplementationId !== policyImplementationId()) throw Error('Stale generated policy');
  return { runtimeDigest:h.digest('hex'), policyImplementationId:engine.policyImplementationId };
}
function replayFinishedHistory(finalState, botColor, runtime = loadRuntime(), options = {}) {
  const { game } = runtime;
  if (finalState?.variant !== 'long' || !['white','dark'].includes(botColor)
    || !(options.allowWins ? ['white','dark'].includes(finalState.winner) : finalState.winner === game.opponentOf(botColor)) || finalState.off?.[finalState.winner] !== 15
    || !Array.isArray(finalState.history) || finalState.history.length > 1500) throw Error('Not a complete long loss');
  const state = game.initialState('long');
  let start = null, moves = [], opening = false;
  const turns = [];
  const flush = () => {
    if (!start) return;
    const legal = game.bestMoveSequences(start, start.turn);
    if (!legal.some(q => canonicalMoveKey(q) === canonicalMoveKey(moves))
      && (moves.length || legal.some(q => q.length))) throw Error('Incomplete maximum-use history turn');
    if (start.turn === botColor || options.includeOpponent) turns.push({ state:stateFromSnapshot(start), executedMoves:canonicalMoves(moves),
      ...(options.includeOpponent ? { actor:start.turn === botColor ? 'bot' : 'opponent' } : {}) });
    game.endTurn(state); start = null; moves = [];
  };
  for (const event of [...Opening.forTurnAnalysis(finalState).history].reverse()) {
    if (event.opening) {
      if (opening || start || !['white','dark'].includes(event.winnerColor)) throw Error('Invalid opening ledger');
      opening = true; state.turn = event.winnerColor; continue;
    }
    if (event.roll) {
      flush();
      if (!opening || state.winner || event.color !== state.turn || !/^[1-6]:[1-6]$/.test(event.roll)) throw Error('Invalid roll ledger');
      const [a,b] = event.roll.split(':').map(Number);
      state.dice = a === b ? [a,a,a,a] : [a,b]; state.rolled = [...state.dice]; state.phase = 'move';
      state.history = []; start = structuredClone(state); continue;
    }
    if (event.from === undefined) continue;
    if (!start || event.color !== state.turn || !Number.isInteger(event.from) || !Number.isInteger(event.die)) throw Error('Invalid move ledger');
    const to = game.moveTo(state.turn, event.from, event.die, state);
    if ((event.to === 'снято' ? 0 : event.to) !== to
      || !game.applyMove(state, event.from, event.die, { autoEnd:false })) throw Error('Illegal historical move');
    moves.push({ from:event.from, to, die:event.die });
  }
  flush();
  if (!turns.length || state.winner !== finalState.winner || afterPositionKey(state) !== afterPositionKey(finalState)) throw Error('Replayed final board mismatch');
  return turns;
}
function liveOptions(state) {
  return { strategyProfile:'v26', weights:WEIGHTS,
    ...(state.dice.length === 4 ? { maxCandidates:16, initialSequenceLimit:16,
      maxTacticalCandidates:2, analysisNodeBudget:58 } : { maxCandidates:64, analysisNodeBudget:480 }) };
}
let imports;
async function teacherModules() {
  return imports ||= Promise.all(['analysis','nardu-game-adapter','evaluator','engine','metrics'].map(name =>
    import(pathToFileURL(path.join(ROOT, 'bot-engine/long', `${name}.ts`)).href)));
}
const BATCH_SIZE = 4;
const MAX_COMPARISONS = 6;
const PREVIOUS = {
  runtimeDigest:'f3a48e914220951eb9edb83fc2ea0ebb6f3a29b041b5d795a112a6c22905e154',
  policyImplementationId:'70cabec12b48dce6a587e06906052e85dd7e24ff2ce7ea2b03cc1d7b441b9410',
};
const TACTICAL_FIELDS = ['expectedEquity','lowerTailEquity','upperTailEquity',
  'expectedSelfEvaluation','expectedOpponentEvaluation'];
function compactResult(t) {
  if (t?.distributionComplete !== true || t.rolls !== 21 || t.distributionWeight !== 36
    || !TACTICAL_FIELDS.every(k => Number.isFinite(t[k]))) throw Error('Incomplete teacher dice coverage');
  return Object.fromEntries(['distributionComplete','rolls','distributionWeight',...TACTICAL_FIELDS].map(k => [k,t[k]]));
}
// The private store checksums and atomically replaces each checkpoint. Bind
// the compact scores to the actual legal ordering, not just the queue cursor.
function analysisCheckpoint(store, id, source, turn, turnIndex, cold, candidates) {
  if (!store) return null;
  const batchKey = release => sha(stableStringify({
    schema:'long-board-reply-batches-v1', id:release, batchSize:BATCH_SIZE, weights:WEIGHTS,
    fingerprint:source.fingerprint, game:source.trainingGameId || source.archiveId,
    sourceTurnIndex:turn.sourceTurnIndex ?? turnIndex, state:stateFromSnapshot(turn.state),
    executed:canonicalMoveKey(turn.executedMoves), baseline:canonicalMoveKey(cold.sequence),
    roots:candidates.map(c => [afterPositionKey(c.after),canonicalMoveKey(c.sequence)]),
  }));
  const key = batchKey(id);
  let saved = store.read(key);
  // Only rank with experience changed in this policy. Reuse matching cold
  // reply scores, never a predecessor's vetoes, decisions or results.
  if (!saved && id.policyImplementationId === '5f1e5bf7a25fc5af558f2447db984eeaf3c1aa42db45d0cfcf42941a80477edb') {
    const oldKey = batchKey(PREVIOUS), old = store.read(oldKey);
    if (old?.key === oldKey) saved = { key, scores:old.scores, applicable:{} };
  }
  saved ??= { key, scores:[], applicable:{} };
  saved.veto ??= {};
  saved.rejected ??= {};
  const { scores, applicable } = saved;
  if (saved.key !== key || !Array.isArray(scores) || scores.length > candidates.length
    || (scores.length !== candidates.length && scores.length % BATCH_SIZE)
    || !applicable || typeof applicable !== 'object' || Array.isArray(applicable)
    || Object.entries(applicable).some(([i,v]) => scores.length !== candidates.length
      || !/^\d+$/.test(i) || Number(i) >= candidates.length || typeof v !== 'boolean')) {
    throw Error('Invalid board analysis checkpoint');
  }
  scores.forEach((s,i) => { candidates[i].tactical = compactResult(s); });
  const progress = { key, total:candidates.length, completed:scores.length, resumed:scores.length };
  return { progress, applicable, veto:saved.veto, rejected:saved.rejected,
    save(batch = []) {
      scores.push(...batch.map(c => c.tactical));
      progress.completed = scores.length;
      store.write(key, saved);
    },
  };
}
function appliedMove(engine, lesson, state, runtimeOptions, recommended, entry) {
  const trial = { ...lesson, aggregateId:sha(stableStringify(lesson)) };
  if (!engine.validBoardModelLesson(trial)) {
    if (entry) entry.reason = 'invalid-lesson';
    return null;
  }
  try {
    engine.setExperience([trial], 'server');
    const learned = engine.rank(state, runtimeOptions)[0];
    if (learned?.features.boardModelLessonApplied === 1
      && afterPositionKey(learned.after) === afterPositionKey(recommended.after)) return learned;
    if (entry) entry.reason = learned?.features.boardModelLessonRejection || 'not-applied';
    return null;
  } finally { engine.setExperience([], 'server'); }
}
async function reviewTurn(turn, source, turnIndex, id = identity(), options = {}) {
  const { game, engine } = loadRuntime();
  const [analysis, { createNarduGameAdapter }, { mergeWeights }, { preservesContactDefense },
    { defensiveLearningContext }] = await teacherModules();
  const { analyzeOpponentReplies, assessLongBotSituation, createAnalysisBudget, adaptiveReplyUtility } = analysis;
  const adapter = createNarduGameAdapter(game, { generatedSequenceFastPath:true });
  const state = turn.state, runtimeOptions = liveOptions(state), deadline = Date.now() + (options.maxElapsedMs || 180000);
  engine.setExperience([], 'server');
  const cold = engine.rank(state, runtimeOptions)[0];
  if (!cold) return { status:'forced-pass', turnIndex };
  const unique = new Map();
  for (const sequence of game.bestMoveSequences(state, state.turn)) {
    const after = applyLegalSequence(game, state, sequence);
    if (!after) throw Error('Native legal sequence failed replay');
    const key = afterPositionKey(after);
    if (unique.has(key)) continue;
    if (unique.size >= (options.maxRootPositions || 256)) {
      return { status:'capacity', phase:'analysis', reason:'root-limit', turnIndex };
    }
    const described = engine.describeSequence(state, sequence, runtimeOptions);
    unique.set(key, { after, sequence, score:0, features:described.features, experience:described.experience });
  }
  const candidates = [...unique.values()];
  if (candidates.length < 2) return { status:'forced-board', turnIndex };
  const situation = assessLongBotSituation(state, state.turn);
  const checkpoint = analysisCheckpoint(options.analysisStore,id,source,turn,turnIndex,cold,candidates);
  const progress = checkpoint ? { analysis:checkpoint.progress } : {};
  const pause = () => ({ status:'capacity', turnIndex, phase:'analysis', reason:'analysis-budget', ...progress });
  // Exhaust every admitted root resulting board and all 21 dice outcomes.
  // Opponent actions use the explicitly named bounded native reply model.
  // Budgets stop after primary replies: conditional deep proxy frontiers are
  // not misrepresented as complete nested game-tree coverage.
  let batches = 0;
  for (let i=checkpoint?.progress.resumed || 0; i<candidates.length; i+=BATCH_SIZE) {
    if (Date.now() >= deadline || batches >= (options.maxWorkBatches ?? Infinity)) return pause();
    const batch = candidates.slice(i,i+BATCH_SIZE);
    // The evaluator sorts its input in place. Store in original legal
    // sequence order so each score stays attached to the same board.
    analyzeOpponentReplies(adapter, state.turn, [...batch], mergeWeights(WEIGHTS),
      createAnalysisBudget(batch.length*21), { expandDoubles:true, situation });
    for (const c of batch) c.tactical = compactResult(c.tactical);
    checkpoint?.save(batch);
    batches++;
  }
  const baseline = candidates.find(c => afterPositionKey(c.after) === afterPositionKey(cold.after));
  if (!baseline) throw Error('Cold baseline missing');
  const utility = c => adaptiveReplyUtility(c.tactical, situation);
  const promising = candidates.filter(c => c !== baseline
    && c.tactical.expectedEquity - baseline.tactical.expectedEquity >= 0.025
    && utility(c) - utility(baseline) >= 0.025);
  // The live policy can trade ordinary opening progress for a stronger
  // blockade or escape. Its critical start, bridge and deep-safety vetoes
  // remain mandatory. Never relax the legacy unscreened reviewer.
  const slowerExit = c => Number(c.features.startZoneReduction || 0) < Number(cold.features.startZoneReduction || 0);
  const alternatives = promising.filter(c => preservesContactDefense(state, state.turn, c, baseline)
    && Number(c.features.resultSafetyAfter || 0) >= Number(cold.features.resultSafetyAfter || 0)
    && (options.screenLesson || !slowerExit(c))
    && c.tactical.lowerTailEquity >= baseline.tactical.lowerTailEquity - 0.06)
    .sort((a,b) => Number(slowerExit(a))-Number(slowerExit(b)) || utility(b)-utility(a)
      || canonicalMoveKey(a.sequence).localeCompare(canonicalMoveKey(b.sequence)));
  const measurements = c => ({ expectedEquity:c.tactical.expectedEquity, utility:utility(c),
    lowerTailEquity:c.tactical.lowerTailEquity, selfEvaluation:c.tactical.expectedSelfEvaluation,
    opponentEvaluation:c.tactical.expectedOpponentEvaluation });
  const diagnostics = { total:candidates.length, promising:promising.length, eligible:alternatives.length,
    screened:0, limited:false, candidates:[] };
  const entries = new Map();
  for (const c of [...alternatives, ...candidates.filter(c => c !== baseline && !alternatives.includes(c))]) {
    const reason = alternatives.includes(c) ? 'pending' : !promising.includes(c) ? 'score-threshold'
      : !preservesContactDefense(state,state.turn,c,baseline) ? 'contact'
      : c.tactical.lowerTailEquity < baseline.tactical.lowerTailEquity-0.06 ? 'tail' : 'safety';
    const entry = {move:canonicalMoveKey(c.sequence), reason};
    diagnostics.candidates.push(entry);
    entries.set(c,entry);
  }
  if (options.screenLesson) progress.diagnostics = diagnostics;
  let screened = 0;
  let reason = !promising.length ? 'score-threshold' : !alternatives.length ? 'safety' : 'not-applied';
  const rejectedScreens = [];
  for (const recommended of alternatives) {
    const entry = entries.get(recommended);
    const lesson = { creditVersion:10, evidenceSchema:'long-server-board-model-pattern-v1',
      trustDomain:'nardu/server-long-bot-board-model/v1', reviewerVersion:VERSION,
      scoreSemantics:'heuristic-turn-equity-v1', opponentReplyModel:'best-of-bounded-legal-replies-v1',
      ...id, positionKey:engine.boardLessonPositionKey(state),
      defensiveContext:defensiveLearningContext(state, state.turn),
      contextKey:cold.experience.contextKey, actionKey:cold.experience.actionKey,
      preferredActionKey:recommended.experience.actionKey, preferredMoves:canonicalMoves(recommended.sequence),
      utilityGain:utility(recommended)-utility(baseline),
      equityGain:recommended.tactical.expectedEquity-baseline.tactical.expectedEquity,
      diceOutcomes:21, diceWeight:36, rootPositions:candidates.length,
      sourceRoom:source.roomCode,
      ...(source.trainingGameId ? { sourceKind:'bot-training-game',sourceTrainingGameId:source.trainingGameId,
        ...(source.archiveId ? { sourceArchiveId:source.archiveId } : {}) } : { sourceArchiveId:source.archiveId }),
      sourceFingerprint:source.fingerprint,
      sourcePolicyImplementationId:source.sourcePolicyImplementationId || null, turnIndex,
      samples:1, losses:0, wins:0, outcomeUsed:false, terminalOutcomeConfirmed:false,
      baseline:measurements(baseline), recommended:measurements(recommended),
      historicalExecutedMoves:turn.executedMoves, baselineMoves:canonicalMoves(cold.sequence) };
    if (options.screenLesson) {
      // Only count a candidate when we actually compare continuations.
      // The persisted negative receipt is bound to this exact ordered root.
      if (screened >= MAX_COMPARISONS) {
        diagnostics.limited = true;
        entry.reason = 'limit';
        continue;
      }
      const index = candidates.indexOf(recommended);
      const rejected = options.multiPair && checkpoint?.rejected[index];
      if (rejected) {
        if (rejected.move !== entry.move || !['screen-tie','screen-loss','panel-rejected'].includes(rejected.reason))
          throw Error('Invalid candidate checkpoint');
        reason = rejected.reason;
        Object.assign(entry,rejected);
        diagnostics.screened = ++screened;
        continue;
      }
      if (Date.now() >= deadline) return pause();
      let applicable = checkpoint?.applicable[index];
      if (applicable === undefined) {
        applicable = Boolean(appliedMove(engine,lesson,state,runtimeOptions,recommended,entry));
        if (checkpoint) {
          checkpoint.applicable[index] = applicable;
          if (!applicable) checkpoint.veto[index] = entry.reason;
          checkpoint.save();
        }
      }
      if (!applicable) {
        entry.reason = checkpoint?.veto[index] || entry.reason;
        continue;
      }
      if (Date.now() >= deadline) return pause();
      diagnostics.screened = ++screened;
      entry.reason = 'screen-pending';
      const screening = await options.screenLesson({ state, baselineMoves:lesson.baselineMoves,
        preferredMoves:lesson.preferredMoves, sourceTurnIndex:turn.sourceTurnIndex,
        source, id, maxElapsedMs:Math.max(1, Math.min(60000, deadline-Date.now())) });
      entry.comparisons = screening.panel?.comparisons || (Number.isInteger(screening.comparison) ? [screening.comparison] : []);
      if (screening.status === 'capacity') return { status:'capacity', turnIndex,
        phase:'terminal-screen', reason:'terminal-budget', screeningKey:screening.key, ...progress };
      if (screening.complete !== true || screening.accepted !== true || screening.comparison !== 1) {
        reason = ['verified-history-required','panel-rejected'].includes(screening.reason) ? screening.reason
          : screening.comparison === 0 ? 'screen-tie' : screening.comparison === -1 ? 'screen-loss' : 'screen-rejected';
        entry.reason = reason;
        if (options.multiPair && checkpoint && ['screen-tie','screen-loss','panel-rejected'].includes(reason)) {
          checkpoint.rejected[index] = {...entry};
          checkpoint.save();
        }
        rejectedScreens.push({ reason, manifestHash:screening.manifestHash, comparison:screening.comparison,
          control:screening.control, recommended:screening.recommended });
        continue;
      }
      if (options.multiPair && (screening.panel?.comparisons.length !== 3 || screening.panel.trials.length !== 2))
        throw Error('Incomplete paired evidence');
      lesson.screening = screening;
    }
    const learned = appliedMove(engine,lesson,state,runtimeOptions,recommended,entry);
    if (learned) {
      entry.reason = 'accepted';
      for (const row of diagnostics.candidates) if (row.reason === 'pending') row.reason = 'skipped';
      // Native rank adds opportunity-relative koks/home annotations which a
      // single described sequence cannot know. Preserve the actual applied key.
      lesson.preferredActionKey = learned.experience.actionKey;
      lesson.aggregateId = sha(stableStringify(lesson));
      if (!engine.validBoardModelLesson(lesson)) throw Error('Invalid native lesson');
      return { status:'model-reviewed', turnIndex, lesson, ...progress,
        ...(rejectedScreens.length ? { rejectedScreens } : {}),
        coverage:{rootPositions:candidates.length,diceOutcomes:21,diceWeight:36},
        coldAction:canonicalMoveKey(cold.sequence), learnedAction:canonicalMoveKey(learned.sequence) };
    } else reason = 'not-applied';
  }
  return { status:'no-applicable-improvement', turnIndex, reason, ...progress, rootPositions:candidates.length,
    ...(rejectedScreens.length ? { rejectedScreens } : {}) };
}
async function runOnce({ rooms = null, maxTurns = 1 } = {}) {
  const id = identity({ production:true });
  const rpc = (name,args) => supabaseRpc(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,name,args);
  let source = await rpc('next_long_bot_board_review', { p_policy:id.policyImplementationId,
    p_runtime:id.runtimeDigest, p_rooms:rooms });
  if (!source && rooms) source = await rpc('next_long_bot_board_review', {
    p_policy:id.policyImplementationId,p_runtime:id.runtimeDigest,p_rooms:null });
  if (!source) return { reviewerVersion:VERSION, ...id, reviewed:0, lessons:0 };
  let turns;
  try {
    turns = replayFinishedHistory(source.finalState, source.botColor);
    if (turns.length > 240) throw Error('History turn capacity');
  } catch (error) {
    await rpc('quarantine_long_bot_board_review', { p_archive_id:source.archiveId,
      p_fingerprint:source.fingerprint,p_policy:id.policyImplementationId,
      p_runtime:id.runtimeDigest,p_reason:error.message.slice(0,200) });
    return { ...id,roomCode:source.roomCode,quarantined:true,reviewed:0,lessons:0 };
  }
  let cursor = source.reviewedTurns, count=0, lessons=0;
  const started=Date.now();
  while (cursor < turns.length && count < maxTurns && Date.now()-started < 180000) {
    const review = await reviewTurn(turns[cursor], source, cursor, id);
    // Resource exhaustion remains pending work. Never advance its cursor.
    if (review.status === 'capacity') return { reviewerVersion:VERSION,...id,roomCode:source.roomCode,
      reviewed:count,reviewedTurns:cursor,totalTurns:turns.length,lessons,deferred:true };
    const receipt = await rpc('checkpoint_long_bot_board_review', { p_archive_id:source.archiveId,
      p_fingerprint:source.fingerprint, p_policy:id.policyImplementationId, p_runtime:id.runtimeDigest,
      p_previous:cursor, p_total:turns.length, p_review:review });
    if (receipt.reviewedTurns !== cursor+1) throw Error('Board review checkpoint rejected');
    cursor++; count++; if (review.lesson) lessons++;
  }
  return { reviewerVersion:VERSION,...id,roomCode:source.roomCode,reviewed:count,
    reviewedTurns:cursor,totalTurns:turns.length,lessons };
}
if (require.main === module) {
  (async () => {
    const args=process.argv.slice(2);
    if (args[0]==='--identity' && args.length===1) return identity();
    if (args[0]!=='--once' || args.length>2) throw Error('Use --identity or --once [ROOM1,ROOM2]');
    return runOnce({ rooms:args[1]?args[1].split(','):null });
  })().then(r=>process.stdout.write(JSON.stringify(r)+'\n')).catch(e=>{console.error(`Board review failed: ${e.message}`);process.exitCode=1;});
}
module.exports={ VERSION, WEIGHTS, identity, replayFinishedHistory, liveOptions, reviewTurn, runOnce };
