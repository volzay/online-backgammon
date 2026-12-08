const SHORT_ENGINE_VERSION = 'short-analytic-v7-verified-reply-v1';
const SHORT_WILDBG_NEAR_EQUITY_MARGIN = 0.025;
const SHORT_WILDBG_MODEL_SHA256 = '0a120dd6657913e9eba41a821419be65e236055bbfa10d70e77d050d46b0bc53';
const SHORT_WILDBG_EQUITY_EPSILON = 0.000001;

export function shortVerifiedPositionKey(board, dice) {
  const values = Array.from(dice || []).slice(0, 2).map(Number).sort((a, b) => a - b);
  return `short-reply-v1|${Array.from(board || []).join(',')}|${values.join(',')}`;
}

export function validShortVerifiedLesson(lesson) {
  if (!lesson || lesson.schema !== 'short-reply-36-v1'
    || lesson.modelSha256 !== SHORT_WILDBG_MODEL_SHA256
    || typeof lesson.id !== 'string' || !/^[a-f0-9]{64}$/.test(lesson.id)
    || !validWildbgPosition(lesson.board) || !validWildbgPosition(lesson.baselinePosition)
    || !validWildbgPosition(lesson.chosenPosition)
    || !Array.isArray(lesson.dice) || lesson.dice.length !== 2
    || !lesson.dice.every(n => Number.isInteger(n) && n >= 1 && n <= 6)
    || lesson.positionKey !== shortVerifiedPositionKey(lesson.board, lesson.dice)
    || lesson.diceOutcomes !== 21 || lesson.diceWeight !== 36
    || !Number.isSafeInteger(lesson.sourceSamples) || lesson.sourceSamples < 1
    || !Number.isFinite(lesson.baselineReplyEquity) || !Number.isFinite(lesson.chosenReplyEquity)
    || Math.abs(lesson.baselineReplyEquity) > 3 || Math.abs(lesson.chosenReplyEquity) > 3
    || lesson.chosenReplyEquity - lesson.baselineReplyEquity < 0.005) return false;
  return true;
}

export function shortStateToWildbgBoard(game, state, color = state?.turn) {
  if (!game || !state || state.variant !== 'short' || !color) return null;
  const opponent = game.opponentOf(color);
  const board = new Int8Array(26);
  Object.entries(state.points || {}).forEach(([rawPoint, stack]) => {
    const point = Number(rawPoint);
    const pathPosition = game.pathPos(color, point, state);
    const count = Number(stack?.count) || 0;
    if (pathPosition < 0 || pathPosition > 23 || count < 1) return;
    board[24 - pathPosition] = stack.color === color ? count : -count;
  });
  board[25] = Number(state.bar?.[color]) || 0;
  board[0] = -(Number(state.bar?.[opponent]) || 0);
  return board;
}

export function prepareShortWildbgRequest(game, state, color = state?.turn) {
  if (!state || state.variant !== 'short' || !color) return null;
  const dice = (state.dice || []).map(Number);
  const isDouble = dice.length === 4 && dice.every(die => die === dice[0]);
  if ((!isDouble && dice.length !== 2)
    || dice.slice(0, 2).some(die => !Number.isInteger(die) || die < 1 || die > 6)) {
    return null;
  }
  const board = shortStateToWildbgBoard(game, state, color);
  return board ? {
    board,
    die1: dice[0],
    die2: dice[1],
    // The product distinguishes normal, Mars (gammon), and Koks
    // (backgammon) results. Money-game equity preserves those different
    // values; one-pointer scoring deliberately treats them as equal.
    isOnePointer: false,
  } : null;
}

function shortWildbgPlayForSequence(game, adapter, state, color, sequence) {
  let preview = cloneShortState(state);
  const play = [];
  (sequence || []).forEach(move => {
    const from = Number(move.from) === game.barPoint(color)
      ? 25
      : 24 - game.pathPos(color, Number(move.from), preview);
    const to = move.bearOff || Number(move.to) === 0
      ? 0
      : 24 - game.pathPos(color, Number(move.to), preview);
    play.push({ from, to });
    preview = adapter.applySequence(preview, [move], color);
  });
  return {
    play,
    position: shortStateToWildbgBoard(game, preview, color),
  };
}

function validWildbgPlay(play) {
  return Array.isArray(play) && play.length > 0 && play.length <= 4 && play.every(step => (
    Number.isInteger(Number(step?.from))
    && Number(step.from) >= 1
    && Number(step.from) <= 25
    && Number.isInteger(Number(step?.to))
    && Number(step.to) >= 0
    && Number(step.to) <= 24
    && Number(step.from) > Number(step.to)
  ));
}

function validWildbgPosition(position) {
  return position && typeof position.length === 'number' && position.length === 26
    && Array.from(position).every(value => Number.isInteger(Number(value))
      && Number(value) >= -15 && Number(value) <= 15);
}

function sameWildbgPlay(left, right) {
  return left.length === right.length && left.every((step, index) => (
    Number(step.from) === Number(right[index]?.from)
    && Number(step.to) === Number(right[index]?.to)
  ));
}

function sameWildbgPosition(left, right) {
  return left && right && left.length === right.length
    && Array.from(left).every((value, index) => Number(value) === Number(right[index]));
}

export function matchShortWildbgAnalysis(game, state, analysis, color = state?.turn, adapter = null) {
  return matchShortWildbgCandidates(game, state, analysis, color, adapter)[0] || null;
}

export function matchShortWildbgCandidates(game, state, analysis, color = state?.turn, adapter = null) {
  const best = analysis?.moves?.[0];
  if (!game || !state || state.variant !== 'short' || !color || !validWildbgPlay(best?.play)) {
    return [];
  }
  const rules = adapter || createShortNarduGameAdapter(game);
  const candidates = rules.legalSequences(state, color, { limit: 0 }).map(sequence => ({
    sequence,
    ...shortWildbgPlayForSequence(game, rules, state, color, sequence),
  }));
  const playIndex = new Map(candidates.map(candidate => [JSON.stringify(candidate.play), candidate]));
  const positionIndex = new Map(candidates.map(candidate => [Array.from(candidate.position).join(','), candidate]));
  function matchMove(move, wildbgRank) {
    if (!validWildbgPlay(move?.play)) return null;
    const hasPosition = Object.prototype.hasOwnProperty.call(move, 'position');
    if (hasPosition && !validWildbgPosition(move.position)) return null;
    const exact = playIndex.get(JSON.stringify(move.play));
    if (exact) {
      if (hasPosition && !sameWildbgPosition(exact.position, move.position)) return null;
      return {
        ...exact,
        match: 'play',
        analysis: move,
        phase: analysis.phase || null,
        wildbgRank,
      };
    }
    if (!hasPosition) return null;
    const byPosition = positionIndex.get(Array.from(move.position).join(','));
    return byPosition ? {
      ...byPosition,
      match: 'position',
      analysis: move,
      phase: analysis.phase || null,
      wildbgRank,
    } : null;
  }
  const first = matchMove(best, 0);
  if (!first) return [];
  const matched = [first];
  (analysis.moves || []).slice(1).forEach((move, index) => {
    const item = matchMove(move, index + 1);
    if (item) matched.push(item);
  });
  return matched;
}

export function createBrowserShortBotEngine(game, options = {}) {
  const adapter = createShortNarduGameAdapter(game);
  const engine = createShortBotEngine(adapter, options);
  let lastDecision = null;
  let experienceRevision = 0;
  let verifiedLessons = new Map();
  const patternSources = new Map();

  function analyzer() {
    return options.getWildbgAnalyzer?.() || options.wildbgAnalyzer || null;
  }

  function wildbgValue(matched) {
    if (Number.isFinite(Number(matched?.analysis?.equity))) {
      return Number(matched.analysis.equity);
    }
    return Number.isFinite(Number(matched?.analysis?.score))
      ? Number(matched.analysis.score)
      : null;
  }

  function severeLossProbability(matched) {
    const probabilities = matched?.analysis?.probabilities;
    if (!probabilities) return null;
    const gammon = Number(probabilities.lose_gammon);
    // WildBG's gammon probability already includes backgammons.
    return Number.isFinite(gammon) ? Math.max(0, gammon) : null;
  }

  function assessWildbgCandidates(state, color, analysis) {
    return matchShortWildbgCandidates(game, state, analysis, color, adapter).map(matched => {
      const described = engine.describeSequence(state, matched.sequence, color);
      return {
        matched,
        described,
        equity: wildbgValue(matched),
        severeLossProbability: severeLossProbability(matched),
        after: adapter.applySequence(state, matched.sequence, color),
      };
    });
  }

  function chooseBearoffProgress(candidates, selected, phase) {
    if (phase !== 'bearoff' || !Number.isFinite(selected.equity)) return null;
    // Neural race estimates can prefer a home shuffle to an extra checker off
    // by a few thousandths. In a contact-free bearoff, preserve pip progress
    // and prefer more checkers off within the existing near-equity margin.
    const progress = candidates.filter(candidate => (
      Number.isFinite(candidate.equity)
      && selected.equity - candidate.equity <= SHORT_WILDBG_NEAR_EQUITY_MARGIN
      && candidate.described.features.offGain > selected.described.features.offGain
      && candidate.described.features.pipsGain >= selected.described.features.pipsGain
    ));
    if (progress.length) {
      return progress.sort((left, right) => (
        right.described.features.offGain - left.described.features.offGain
        || right.equity - left.equity
        || left.matched.wildbgRank - right.matched.wildbgRank
      ))[0];
    }
    const tied = candidates.filter(candidate => (
      Number.isFinite(candidate.equity)
      && selected.equity - candidate.equity <= SHORT_WILDBG_EQUITY_EPSILON
    ));
    return tied.sort((left, right) => (
      Number(right.described.features.offGain) - Number(left.described.features.offGain)
      || Number(left.described.features.homeShuffleMoves) - Number(right.described.features.homeShuffleMoves)
      || Number(right.described.features.backmostGain) - Number(left.described.features.backmostGain)
      || right.equity - left.equity
      || left.matched.wildbgRank - right.matched.wildbgRank
    ))[0] || null;
  }

  function verifiedExperienceChoice(state, candidates, original) {
    const request = prepareShortWildbgRequest(game, state);
    const lesson = request && verifiedLessons.get(shortVerifiedPositionKey(request.board, state.dice));
    if (!lesson || !sameWildbgPosition(original.matched.position, lesson.baselinePosition)) return null;
    const chosen = candidates.find(candidate => sameWildbgPosition(candidate.matched.position, lesson.chosenPosition));
    if (!chosen || original.equity - chosen.equity > 0.1 + SHORT_WILDBG_EQUITY_EPSILON) return null;
    return { chosen, lesson };
  }

  function selectWildbgCandidate(state, color, analysis) {
    const candidates = assessWildbgCandidates(state, color, analysis);
    if (!candidates.length) return null;
    const original = candidates[0];
    let chosen = original;
    let reason = 'wildbg-top';
    const phase = shortPhase(state, color);
    const bearoff = chooseBearoffProgress(candidates, chosen, phase);
    if (bearoff && bearoff !== chosen) {
      chosen = bearoff;
      reason = Math.abs(original.equity - chosen.equity) <= SHORT_WILDBG_EQUITY_EPSILON
        ? 'equal-equity-bearoff'
        : 'near-equity-bearoff';
    }
    const experienced = verifiedExperienceChoice(state, candidates, original);
    if (experienced) {
      chosen = experienced.chosen;
      reason = chosen === original ? reason : 'verified-reply-experience';
    }
    return { candidates, original, chosen, reason, phase, lesson: experienced?.lesson || null };
  }

  function recordWildbgDecision(state, color, selection) {
    const ordered = [
      selection.chosen,
      ...selection.candidates.filter(candidate => candidate !== selection.chosen),
    ];
    const described = ordered.slice(0, 4).map(candidate => ({
      ...candidate.described,
      wildbgRank: candidate.matched.wildbgRank,
      wildbgEquity: candidate.equity,
      wildbgProbabilities: candidate.matched.analysis?.probabilities || null,
    }));
    const decision = shortDecisionRecord(
      state,
      color,
      described,
      engine.experienceSize(),
      selection.candidates.length,
    );
    if (!decision) return null;
    const matched = selection.chosen.matched;
    decision.engine = {
      name: 'wildbg',
      provenance: 'wildbg-wasm',
      match: matched.match,
      phase: matched.phase,
      equity: Number.isFinite(Number(matched.analysis?.equity))
        ? Number(matched.analysis.equity)
        : null,
      score: Number.isFinite(Number(matched.analysis?.score))
        ? Number(matched.analysis.score)
        : null,
      originalRank: selection.original.matched.wildbgRank,
      originalEquity: selection.original.equity,
      selectedRank: matched.wildbgRank,
      candidateCount: selection.candidates.length,
      choiceReason: selection.reason,
      policyPhase: selection.phase,
      verifiedExperienceSize: verifiedLessons.size,
      experienceApplied: selection.reason === 'verified-reply-experience',
      ...(selection.lesson ? { replyEvidence: {
        lessonId: selection.lesson.id,
        positionKey: selection.lesson.positionKey,
        modelSha256: selection.lesson.modelSha256,
        diceOutcomes: 21, diceWeight: 36,
        baselineEquity: selection.lesson.baselineReplyEquity,
        chosenEquity: selection.lesson.chosenReplyEquity,
        gain: selection.lesson.chosenReplyEquity - selection.lesson.baselineReplyEquity,
        sourceSamples: selection.lesson.sourceSamples,
        baselinePosition: selection.lesson.baselinePosition,
        chosenPosition: selection.lesson.chosenPosition,
      } } : {}),
    };
    return decision;
  }

  function planFromWildbgAnalysis(state, analysis) {
    const color = state?.turn;
    const selection = selectWildbgCandidate(state, color, analysis);
    if (!selection) return null;
    lastDecision = recordWildbgDecision(state, color, selection);
    return selection.chosen.matched.sequence.map(move => ({ from: move.from, die: move.die }));
  }

  function analyticPlan(state, runtimeOptions, wildbgFailure = '') {
    const color = state.turn;
    const ranked = engine.rank(state, color, runtimeOptions);
    lastDecision = shortDecisionRecord(state, color, ranked, engine.experienceSize());
    if (lastDecision) {
      lastDecision.engine = {
        name: 'short-analytic',
        provenance: wildbgFailure ? 'builtin-fallback' : 'builtin',
        wildbgFailure: wildbgFailure || null,
      };
    }
    return (ranked[0]?.sequence || []).map(move => ({ from: move.from, die: move.die }));
  }

  return {
    plan(state, runtimeOptions = {}) {
      const color = state?.turn;
      if (!state || state.variant !== 'short' || !color) return [];
      const request = prepareShortWildbgRequest(game, state, color);
      const wildbg = analyzer();
      if (request && typeof wildbg?.analyze === 'function') {
        try {
          const analysis = wildbg.analyze(
            request.board,
            request.die1,
            request.die2,
            request.isOnePointer,
          );
          if (!analysis || typeof analysis.then === 'function') {
            return analyticPlan(state, runtimeOptions, 'async-or-empty-analysis');
          }
          const plan = planFromWildbgAnalysis(state, analysis);
          if (plan) return plan;
          return analyticPlan(state, runtimeOptions, 'illegal-or-unmatched-analysis');
        } catch (error) {
          return analyticPlan(state, runtimeOptions, `analysis-error:${error?.message || error}`);
        }
      }
      return analyticPlan(state, runtimeOptions);
    },
    prepareWildbgRequest(state) {
      return prepareShortWildbgRequest(game, state, state?.turn);
    },
    planFromWildbgAnalysis,
    rank(state, runtimeOptions = {}) {
      if (!state || state.variant !== 'short' || !state.turn) return [];
      return engine.rank(state, state.turn, runtimeOptions);
    },
    describeSequence(state, sequence, runtimeOptions = {}) {
      const color = runtimeOptions.color || state?.turn;
      return state && color && sequence?.length
        ? engine.describeSequence(state, sequence, color)
        : null;
    },
    evaluateState: engine.evaluateState,
    setExperience(patterns, source = 'runtime') {
      patternSources.set(source, Array.isArray(patterns) ? patterns : []);
      experienceRevision += 1;
      return engine.setExperience(patterns, source);
    },
    setVerifiedLessons(lessons) {
      verifiedLessons = new Map((Array.isArray(lessons) ? lessons : [])
        .filter(validShortVerifiedLesson).map(lesson => [lesson.positionKey, JSON.parse(JSON.stringify(lesson))]));
      experienceRevision += 1;
      return verifiedLessons.size;
    },
    experienceSnapshot() {
      return { revision: experienceRevision, patterns: [...patternSources.values()].flat(), lessons: [...verifiedLessons.values()] };
    },
    acceptWorkerDecision(decision) { lastDecision = decision; },
    compactState: cloneShortState,
    positionKey: shortVerifiedPositionKey,
    validVerifiedLesson: validShortVerifiedLesson,
    modelSha256: SHORT_WILDBG_MODEL_SHA256,
    experienceSize: engine.experienceSize,
    consumeLastDecision() {
      const decision = lastDecision;
      lastDecision = null;
      return decision;
    },
    version: SHORT_ENGINE_VERSION,
  };
}

function shortDecisionRecord(state, color, ranked, experienceSize, choiceCount = null) {
  const candidates = ranked.slice(0, 4).map(candidate => ({
    score: Math.round(candidate.score),
    moves: candidate.sequence.map(move => ({
      from: move.from,
      to: move.bearOff ? 0 : move.to,
      die: move.die,
    })),
    features: { ...candidate.features },
    tactical: candidate.tactical ? { ...candidate.tactical } : null,
    experience: { ...candidate.experience },
    experienceAdjustment: Math.round(candidate.experienceAdjustment || 0),
    wildbgRank: Number.isInteger(candidate.wildbgRank) ? candidate.wildbgRank : null,
    wildbgEquity: Number.isFinite(candidate.wildbgEquity) ? candidate.wildbgEquity : null,
    wildbgProbabilities: candidate.wildbgProbabilities
      ? { ...candidate.wildbgProbabilities }
      : null,
  }));
  if (!candidates.length) return null;
  const source = `${color}|${(state.dice || []).join(',')}|${JSON.stringify(state.points)}|${JSON.stringify(state.bar)}|${JSON.stringify(state.off)}`;
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return {
    id: `sb1-${(hash >>> 0).toString(16).padStart(8, '0')}`,
    at: new Date().toISOString(),
    engineVersion: SHORT_ENGINE_VERSION,
    experienceSize,
    choiceCount: Number.isInteger(choiceCount) && choiceCount > 0 ? choiceCount : candidates.length,
    color,
    dice: [...(state.dice || [])],
    position: {
      points: JSON.parse(JSON.stringify(state.points || {})),
      bar: { white: Number(state.bar?.white) || 0, dark: Number(state.bar?.dark) || 0 },
      off: { white: Number(state.off?.white) || 0, dark: Number(state.off?.dark) || 0 },
    },
    selected: candidates[0],
    alternatives: candidates.slice(1),
    experience: candidates[0].experience,
  };
}

export function installBrowserShortBotEngine(root = globalThis) {
  if (!root?.NarduGame) return null;
  const api = createBrowserShortBotEngine(root.NarduGame, {
    getWildbgAnalyzer: () => root.NarduWildbgAnalyzer,
  });
  root.NarduShortBotEngine = api;
  return api;
}

if (typeof window !== 'undefined') installBrowserShortBotEngine(window);
