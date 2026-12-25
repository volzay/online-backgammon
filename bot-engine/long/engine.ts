import { evaluateState, mergeWeights, scoreSequence, sequenceStats } from './evaluator.ts';
import {
  MAX_TACTICAL_CANDIDATES,
  analyzeOpponentReplies,
  adaptiveReplyUtility,
  assessLongBotSituation,
  createAnalysisBudget,
  experienceAdjustment,
  experienceDescriptor,
  fenceLanes,
  normalizeExperiencePatterns,
} from './analysis.ts';
import {
  withPlanningMetricCache,
  blockingPrimeRun,
  blockingPrimeTargetFraction,
  checkersInTrackRange,
  blockingPrimeScore,
  colorAt,
  contactDefenseProfile,
  defensiveLearningContext,
  developmentPressure,
  escapeGatewayRisk,
  headCheckers,
  headPoint,
  homeEntryMoveCount,
  homeReady,
  homeShuffleMoveCount,
  immediateHeadFenceRun,
  lateEntryPressure,
  offCount,
  openingSupportProfile,
  opponentFenceRun,
  opponentOf,
  opponentMoveBlockScore,
  opponentHeadFreedomMoveDelta,
  opponentTrapRisk,
  outsideHomeCount,
  pathFor,
  pathPos,
  pipsFor,
  koksRescuePressure,
  latentFenceExposure,
  prospectiveFenceExtensionRisk,
  primeCrunchRisk,
  primeSustainability,
  startZoneCount,
  startZoneExitMoveCount,
} from './metrics.ts';

const DEFAULT_MAX_CANDIDATES = 64;
// Generating every legal move order for doubles can grow explosively before
// the analytical node budget is even created.  Keep the initial frontier
// bounded as well; sampledMoveSequences still returns only maximum-use legal
// turns and deduplicates equivalent resulting positions.
const DEFAULT_INITIAL_SEQUENCE_LIMIT = 0;
const DEFAULT_ANALYSIS_NODE_BUDGET = 1150;
const LATENT_REAR_ESCAPE_SCORE_TOLERANCE = 420000000;
const IMMINENT_HEAD_FENCE_SCORE_TOLERANCE = 8000000;
const CONTESTED_HEAD_EXIT_SCORE_TOLERANCE = 60000000;

export function createLongBotEngine(adapter, options = {}) {
  const defaultWeights = mergeWeights(options.weights);
  const defaultMaxCandidates = Number(options.maxCandidates) || DEFAULT_MAX_CANDIDATES;
  const defaultInitialSequenceLimit = Math.max(
    0,
    Number(options.initialSequenceLimit) || DEFAULT_INITIAL_SEQUENCE_LIMIT,
  );
  const defaultAnalysisNodeBudget = normalizeAnalysisNodeBudget(
    options.analysisNodeBudget,
    DEFAULT_ANALYSIS_NODE_BUDGET,
  );
  const experienceSources = new Map();
  let selectedExperiencePatterns = [];
  let experience = new Map();

  function rank(state, color = state.turn, runtimeOptions = {}) {
    return options.cachePlanningMetrics === true
      ? withPlanningMetricCache(() => rankWithMetrics(state, color, runtimeOptions))
      : rankWithMetrics(state, color, runtimeOptions);
  }

  function rankWithMetrics(state, color, runtimeOptions) {
    if (!color) return [];
    const weights = mergeWeights({ ...defaultWeights, ...(runtimeOptions.weights || {}) });
    const maxCandidates = Number(runtimeOptions.maxCandidates) || defaultMaxCandidates;
    const initialSequenceLimit = Math.max(
      0,
      Number(runtimeOptions.initialSequenceLimit) || defaultInitialSequenceLimit,
    );
    const analysisNodeBudget = normalizeAnalysisNodeBudget(
      runtimeOptions.analysisNodeBudget,
      defaultAnalysisNodeBudget,
    );
    const budget = createAnalysisBudget(analysisNodeBudget);
    const strategyProfile = String(runtimeOptions.strategyProfile || 'v19').toLowerCase();
    const advancedStrategy = strategyProfile !== 'v19';
    const situation = strategyProfile === 'v26' ? assessLongBotSituation(state, color) : null;
    const useExperience = advancedStrategy
      || !Object.prototype.hasOwnProperty.call(runtimeOptions, 'strategyProfile');
    const sequences = adapter.legalSequences(state, color, {
      limit: situation && hasLateRouteProgressContext(state, color) && initialSequenceLimit > 0
        ? Math.max(initialSequenceLimit, 64) : initialSequenceLimit,
      // Late contact also needs a broader root sample before reserving safe home
      // progress; tactical width and reply budgets remain bounded.
      // A 16-wide static sampler discarded the strongest late-race routes in
      // three JSYS-DECV doubles before evaluation began. Enumerate complete
      // outcomes only after the start zone has been cleared; doing this in an
      // earlier contact phase regresses the live VYS5 turn latency without
      // improving the home-entry decision that this path is meant to protect.
      exhaustiveLongDoubles: advancedStrategy
        && Array.isArray(state.dice)
        && state.dice.length >= 3
        && new Set(state.dice.map(Number)).size === 1
        && startZoneCount(state, color) === 0,
    }).filter(sequence => sequence?.length);
    if (!sequences.length) return [];

    const candidates = prefilterSequences(adapter, state, color, sequences, maxCandidates);
    const ranked = [];
    const advancedBeforeMetrics = advancedStrategy
      ? advancedStateMetrics(state, color)
      : null;
    for (const sequence of candidates) {
      if (!budget.consume()) break;
      const after = adapter.applySequence(state, sequence, color);
      const features = sequenceStats(state, after, color, sequence);
      if (advancedStrategy) {
        Object.assign(features, advancedSequenceStats(
          advancedBeforeMetrics,
          after,
          color,
        ));
        if (advancedBeforeMetrics.openingSupport.active) {
          features.openingSupportAdjustment = openingSupportAdjustment(features);
        }
      }
      ranked.push({
        sequence,
        after,
        score: scoreSequence(state, after, color, sequence, weights, strategyProfile === 'v26'),
        features,
      });
    }

    const choiceCount = uniqueCandidatePositions(ranked).length;
    ranked.forEach((candidate) => {
      candidate.features.choiceCount = choiceCount;
    });

    const maxKoksRescue = Math.max(...ranked.map(
      candidate => Number(candidate.features.startZoneReduction) || 0,
    ));
    ranked.forEach((candidate) => {
      candidate.features.koksRescueOpportunity = maxKoksRescue;
      candidate.features.missedKoksRescue = Math.max(
        0,
        maxKoksRescue - (Number(candidate.features.startZoneReduction) || 0),
      );
      candidate.baseScore = candidate.score;
      candidate.score += strategicSafetyAdjustment(state, color, candidate.features);
      if (advancedStrategy) {
        candidate.features.advancedStrategyAdjustment = advancedStrategyAdjustment(
          state,
          color,
          candidate.features,
          candidate.after,
          strategyProfile === 'v26',
        );
        candidate.score += candidate.features.advancedStrategyAdjustment;
      }
      candidate.features.strategyProfile = strategyProfile;
      if (situation) {
        candidate.features.decisionMode = situation.mode;
        candidate.features.positionEquityBefore = situation.equity;
        candidate.features.deficitTurnsBefore = situation.deficitTurns;
        candidate.features.comebackPressure = situation.comebackPressure;
        candidate.features.positionEquityAfter = assessLongBotSituation(
          candidate.after, color, opponentOf(color),
        ).equity;
      }
    });
    annotateAvoidableHomeShuffles(ranked, state, color);
    ranked.forEach((candidate) => {
      candidate.experience = experienceDescriptor(state, color, candidate.features);
      // Learned outcomes must not decide which moves receive tactical analysis.
      // Keep the descriptor for telemetry, then apply experience only after the
      // cold strategy and reply search establish a safety baseline.
      candidate.experienceAdjustment = 0;
    });

    let strategicallyRanked = prioritizeProvenClearFinalRace(
      state,
      color,
      prioritizeForcedRacePlay(state, color, ranked),
    )
      .sort((left, right) => right.score - left.score);
    const opponentOffBeforeMove = offCount(state, opponentOf(color));
    if (
      opponentOffBeforeMove >= 3
      && offCount(state, color) === 0
      && startZoneCount(state, color) > 0
    ) {
      const bestResultSafety = Math.max(...strategicallyRanked.map(
        candidate => Number(candidate.features.resultSafetyAfter) || 0,
      ));
      const safest = strategicallyRanked.filter(
        candidate => Number(candidate.features.resultSafetyAfter) === bestResultSafety,
      );
      const maxStartExit = Math.max(...safest.map(
        candidate => Number(candidate.features.startZoneReduction) || 0,
      ));
      if (maxStartExit > 0) {
        strategicallyRanked = safest.filter(
          candidate => Number(candidate.features.startZoneReduction) === maxStartExit,
        );
      }
    }
    strategicallyRanked = reserveStructuralIntegrityForTacticalAnalysis(
      state,
      color,
      strategicallyRanked,
    );
    strategicallyRanked = reserveHomeEntryForTacticalAnalysis(
      state,
      color,
      strategicallyRanked,
    );
    strategicallyRanked = reserveRouteContinuityForTacticalAnalysis(
      state,
      color,
      strategicallyRanked,
    );
    strategicallyRanked = reserveDevelopingFenceEscapeForTacticalAnalysis(
      state,
      color,
      strategicallyRanked,
    );
    strategicallyRanked = reservePrimeSustainabilityForTacticalAnalysis(
      state,
      color,
      strategicallyRanked,
    );
    strategicallyRanked = reserveThreatenedStartZoneEscapeForTacticalAnalysis(
      state,
      color,
      strategicallyRanked,
      runtimeOptions.maxTacticalCandidates,
    );
    const outside = outsideHomeCount(state, color);
    const trapPressure = opponentTrapRisk(state, color);
    const maxEntry = Math.max(...strategicallyRanked.map(
      candidate => Number(candidate.features.outsideReduction) || 0,
    ));
    const fenceRun = Math.max(...strategicallyRanked.map(
      candidate => Number(candidate.features.opponentFenceRunBefore) || 0,
    ));
    const nonSevereTowerCandidates = fenceRun >= 5
      ? strategicallyRanked.filter(candidate => Number(candidate.features.maxRouteTowerAfter) < 7)
      : [];
    const hasSevereTowerCandidate = strategicallyRanked.some(
      candidate => Number(candidate.features.maxRouteTowerAfter) >= 7,
    );
    let strategicallyEligible = hasSevereTowerCandidate && nonSevereTowerCandidates.length
      ? nonSevereTowerCandidates
      : trapPressure > 850 && outside <= 8 && maxEntry > 0 && fenceRun < 4
        ? strategicallyRanked.filter(
          candidate => Number(candidate.features.outsideReduction) === maxEntry,
        )
        : strategicallyRanked;
    // Keep a way to challenge the head rule, without reviving a discarded
    // forced race or an unsafe tower. Evidence is compared after search.
    const fencePlans = situation
      ? findFencePlans(state, color, strategicallyEligible) : [];
    const headRemaining = headCheckers(state, color);
    const maxHeadRelease = Math.max(...strategicallyEligible.map(
      candidate => Number(candidate.features.headGain) || 0,
    ));
    const opponentOff = offCount(state, opponentOf(color));
    const headReleaseIsCritical = maxHeadRelease > 0
      && (strategyProfile !== 'v26' || headReleasePreservesDefense(state, color, strategicallyEligible)) && (
      headRemaining <= 2
      || headRemaining >= 7
      || trapPressure >= 600
      || fenceRun >= 4
      || opponentOff > 0
    );
    if (headReleaseIsCritical) {
      strategicallyEligible = strategicallyEligible.filter(
        candidate => Number(candidate.features.headGain || 0) === maxHeadRelease
          || Number(candidate.features.structuralIntegrityTacticalReservation || 0) > 0,
      );
    }
    if (fenceRun >= 5) {
      const gateways = criticalFenceGatewayPoints(state, color);
      if (gateways.length) {
        const preserving = strategicallyEligible.filter(candidate => gateways.every(
          point => colorAt(candidate.after, point) === color,
        ));
        if (preserving.length) strategicallyEligible = preserving;
      }
      const maxSafeEntry = Math.max(...strategicallyEligible.map(
        candidate => Number(candidate.features.outsideReduction) || 0,
      ));
      if (maxSafeEntry > 0) {
        strategicallyEligible = strategicallyEligible.filter(
          candidate => Number(candidate.features.outsideReduction) === maxSafeEntry,
        );
      }
    }
    // Tactical work is intentionally delayed until every structural policy has
    // selected its shortlist. Otherwise the budget can be spent on candidates
    // which are later discarded, leaving the actual move without dice analysis.
    let tacticalPool = tacticalCoveragePool(strategicallyEligible, strategicallyRanked);
    const contactDefense = advancedStrategy
      ? reserveContactFenceDefense(
        state, strategicallyEligible, strategicallyRanked, runtimeOptions.maxTacticalCandidates,
      )
      : null;
    if (contactDefense) {
      tacticalPool = [
        tacticalPool[0],
        contactDefense,
        ...tacticalPool.slice(1).filter(candidate => candidate !== contactDefense),
      ];
    }
    if (situation) {
      tacticalPool = reserveAdaptiveCounterplay(
        state, color, tacticalPool, strategicallyRanked, situation,
        runtimeOptions.maxTacticalCandidates,
      );
    }
    if (situation) {
      tacticalPool = reserveNeutralHomeProgress(state, color, tacticalPool, strategicallyEligible,
        runtimeOptions.maxTacticalCandidates);
      if (fencePlans.length) {
        tacticalPool[0].features.fencePlanReservation = 1;
        tacticalPool = uniqueCandidatePositions([tacticalPool[0], ...fencePlans, ...tacticalPool]);
      }
    }
    const advancedTacticallyAdjusted = new Set();
    const applyAdvancedTacticalAdjustment = (candidate) => {
      if (!advancedStrategy || advancedTacticallyAdjusted.has(candidate)) return;
      const adjustment = advancedTacticalAdjustment(state, color, candidate);
      candidate.features.advancedTacticalAdjustment = adjustment;
      candidate.score += adjustment;
      advancedTacticallyAdjusted.add(candidate);
    };
    const tacticallyRanked = analyzeOpponentReplies(
      adapter,
      color,
      tacticalPool,
      weights,
      budget,
      {
        expandDoubles: advancedStrategy,
        situation,
        maxTacticalCandidates: runtimeOptions.maxTacticalCandidates,
        beforeDeepCandidate: advancedStrategy
          ? applyAdvancedTacticalAdjustment
          : null,
        beforeDeepSelection: advancedStrategy
          ? (primaryCandidates) => {
            let reprioritized = [...primaryCandidates]
              .sort((left, right) => right.score - left.score);
            reprioritized = reserveStructuralIntegrityForTacticalAnalysis(
              state,
              color,
              reprioritized,
            );
            reprioritized = reserveHomeEntryForTacticalAnalysis(
              state,
              color,
              reprioritized,
            );
            reprioritized = reserveRouteContinuityForTacticalAnalysis(
              state,
              color,
              reprioritized,
            );
            reprioritized = reserveDevelopingFenceEscapeForTacticalAnalysis(
              state,
              color,
              reprioritized,
            );
            return reservePrimeSustainabilityForTacticalAnalysis(
              state,
              color,
              reprioritized,
            );
          }
          : null,
      },
    );
    if (advancedStrategy) {
      tacticallyRanked.forEach(applyAdvancedTacticalAdjustment);
      tacticallyRanked.sort((left, right) => right.score - left.score);
    }
    const deeplyAnalyzedCandidates = strategicallyEligible.filter(
      candidate => Number(candidate.tactical?.plies || 0) >= 4,
    );
    const analyzedCandidates = strategicallyEligible.filter(candidate => candidate.tactical);
    // Never promote an unchecked move merely because analyzed candidates
    // received realistic reply penalties. Prefer the adaptive four-ply beam;
    // fall back to complete primary analysis only when the deep budget ran out.
    let finalCandidates = deeplyAnalyzedCandidates.length
      ? deeplyAnalyzedCandidates
      : analyzedCandidates.length
        ? analyzedCandidates
      : strategicallyEligible;
    finalCandidates = prioritizeSevereReplySafety(
      state,
      color,
      finalCandidates.sort((left, right) => right.score - left.score),
    );
    finalCandidates = prioritizeTacticallyDominantHomeProgress(
      state,
      color,
      finalCandidates.sort((left, right) => right.score - left.score),
    );
    finalCandidates = prioritizeContestedOpponentHeadExit(
      state,
      color,
      finalCandidates.sort((left, right) => right.score - left.score),
    );
    finalCandidates = prioritizeImminentHeadFenceAnchor(
      state,
      color,
      finalCandidates.sort((left, right) => right.score - left.score),
    );
    finalCandidates = prioritizeDevelopingFenceEscape(
      state,
      color,
      finalCandidates.sort((left, right) => right.score - left.score),
    );
    const sortedCandidates = prioritizeLatentTrapDistribution(
      state,
      color,
      finalCandidates.sort((left, right) => right.score - left.score),
    );
    const developedCandidates = prioritizePreHomeDevelopment(
      state,
      color,
      prioritizeSafeEarlyDevelopment(state, color, sortedCandidates),
    );
    const distributedCandidates = prioritizeRouteDistribution(
      state,
      color,
      developedCandidates,
    );
    let coldRanked = prioritizeCriticalClearedHeadLaggardEscape(
      state,
      color,
      prioritizeSevereReplySafety(
        state,
        color,
        prioritizeRouteContinuity(
          state,
          color,
          prioritizeTransitionBearOff(
            state,
            color,
            prioritizeAvailableHomeEntry(state, color, distributedCandidates),
          ),
        ),
      ),
    );
    coldRanked = prioritizeProspectiveFenceInterruption(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeProspectiveFenceAnchorSafety(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeProbabilisticFenceDenial(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeVerifiedDeepSafety(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeTacticallyEquivalentStructure(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeAvailableHomeEntry(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeAvoidableHomeShuffle(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeStructuralIntegrity(
      state,
      color,
      coldRanked,
    );
    coldRanked = prioritizeFirstEntryFenceDefense(state, color, coldRanked, weights);
    coldRanked = prioritizeContactFenceDefense(color, coldRanked, contactDefense, weights);
    if (situation) {
      coldRanked = prioritizeAdaptiveCounterplay(state, color, coldRanked, tacticalPool, situation);
    }
    if (situation) coldRanked = prioritizeNeutralHomeProgress(state, color, coldRanked);
    if (situation && !opponentOff && !homeReady(state, color)) {
      coldRanked = prioritizeFencePlans(state, color, coldRanked, fencePlans);
    }
    annotateAvoidableProspectiveFenceInterruptions(state, color, coldRanked);
    annotateAvoidableProspectiveFenceAnchorMisses(state, color, coldRanked);
    const coldSelected = coldRanked[0];
    coldRanked.forEach((candidate) => {
      candidate.experience = experienceDescriptor(
        state,
        color,
        candidate.features,
        candidate.tactical,
      );
      candidate.experienceAdjustment = useExperience
        ? policyAwareExperienceAdjustment(
          candidate.experience,
          experience,
          candidate.score,
        )
        : 0;
      candidate.score += candidate.experienceAdjustment;
    });
    const finalRanked = prioritizeExperienceWithinSafetyEnvelope(
      coldRanked,
      coldSelected,
    );
    if (strategyProfile === 'v26') {
      const exactLesson = applyBoardModelLesson(state, color, finalRanked, ranked,
        coldSelected, selectedExperiencePatterns, adapter, weights, situation);
      if (!exactLesson) applyTransferredBoardModelLesson(state, color, finalRanked, ranked,
        coldSelected, selectedExperiencePatterns, adapter, weights, situation);
      finalRanked[0].features.experienceChangedDecision = Number(
        candidatePositionKey(finalRanked[0]) !== candidatePositionKey(coldSelected),
      );
    }
    finalRanked.forEach((candidate) => {
      candidate.features.analysisNodesUsed = budget.used;
      candidate.features.analysisNodeBudget = budget.limit;
    });
    return finalRanked;
  }

  function plan(state, color = state.turn, runtimeOptions = {}) {
    const ranked = rank(state, color, runtimeOptions);
    return (ranked[0]?.sequence || []).map(move => ({ from: move.from, die: move.die }));
  }

  function describeSequence(state, sequence, color = state.turn, runtimeOptions = {}) {
    if (!state || !color || !Array.isArray(sequence) || !sequence.length) return null;
    const after = adapter.applySequence(state, sequence, color);
    const features = sequenceStats(state, after, color, sequence);
    const strategyProfile = String(runtimeOptions.strategyProfile || 'v20').toLowerCase();
    if (strategyProfile !== 'v19') {
      Object.assign(features, advancedSequenceStats(
        advancedStateMetrics(state, color),
        after,
        color,
      ));
    }
    return {
      features,
      experience: experienceDescriptor(state, color, features),
    };
  }

  return {
    plan,
    rank,
    describeSequence,
    evaluateState(state, color, weights = defaultWeights) {
      return evaluateState(state, color, mergeWeights(weights));
    },
    scoreSequence(state, sequence, color = state.turn, weights = defaultWeights) {
      const after = adapter.applySequence(state, sequence, color);
      return scoreSequence(state, after, color, sequence, mergeWeights(weights));
    },
    setExperience(patterns = [], source = 'runtime') {
      experienceSources.set(String(source || 'runtime'), Array.isArray(patterns) ? patterns : []);
      selectedExperiencePatterns = selectExperiencePatterns(experienceSources);
      experience = normalizeExperiencePatterns(selectedExperiencePatterns);
      return experience.size + selectedExperiencePatterns.filter(p => p.creditVersion === 10).length;
    },
    experienceSize() {
      return experience.size + selectedExperiencePatterns.filter(p => p.creditVersion === 10).length;
    },
    experienceSnapshotEntries() {
      return Array.from(experience.entries())
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, pattern]) => [
          key,
          Number(pattern.samples) || 0,
          Number(pattern.losses) || 0,
          Number(pattern.wins) || 0,
          Number(pattern.lossWeight) || 0,
          Number(pattern.severeLosses) || 0,
          Number(pattern.signalWeight) || 0,
          Number(pattern.winWeight) || 0,
        ]).concat(selectedExperiencePatterns.filter(p => p.creditVersion === 10)
          .map(p => [`board:${p.positionKey}`, p.aggregateId, p.actionKey, p.preferredActionKey])
          .sort(([a], [b]) => a.localeCompare(b)));
    },
    experienceSnapshotPatterns() {
      return selectedExperiencePatterns.map(pattern => ({ ...pattern }));
    },
  };
}

// A model-reviewed lesson is local advice, not a terminal win-probability
// certificate. Match the complete board/rules state and the current cold
// action, so a lesson from a predecessor cannot override an already fixed move.
export function boardLessonPositionKey(state, color = state.turn) {
  const pair = value => [Number(value?.white) || 0, Number(value?.dark) || 0];
  return JSON.stringify([
    'long-board-lesson-position-v1', color,
    Object.entries(state.points || {}).filter(([, p]) => p?.count > 0)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([p, s]) => [Number(p), s.color, s.count]),
    pair(state.bar), pair(state.off), [...(state.dice || [])], [...(state.rolled || [])],
    [!!state.firstMoveDone?.white, !!state.firstMoveDone?.dark],
    [!!state.headPlayedThisTurn?.white, !!state.headPlayedThisTurn?.dark],
    (state.turnMoves || []).map(m => [m.color, m.from, m.to, m.die]),
  ]);
}

export function validBoardModelLesson(p) {
  return p?.creditVersion === 10 && p.evidenceSchema === 'long-server-board-model-pattern-v1'
    && (p.defensiveContext === undefined || typeof p.defensiveContext === 'string'
      && /^cd1:r[0-3]s[0-3]b[0-2]a[01]e[0-2]d[0-3]$/.test(p.defensiveContext))
    && p.trustDomain === 'nardu/server-long-bot-board-model/v1'
    && p.reviewerVersion === 'long-board-model-review-v1'
    && p.scoreSemantics === 'heuristic-turn-equity-v1'
    && p.outcomeUsed === false && p.terminalOutcomeConfirmed === false
    && p.samples === 1 && p.losses === 0 && p.wins === 0
    && /^[0-9a-f]{64}$/.test(p.runtimeDigest || '')
    && /^[0-9a-f]{64}$/.test(p.aggregateId || '')
    && typeof p.positionKey === 'string' && p.positionKey.length > 0 && p.positionKey.length <= 4096
    && typeof p.contextKey === 'string' && typeof p.actionKey === 'string'
    && typeof p.preferredActionKey === 'string' && p.preferredActionKey !== p.actionKey
    && Number.isFinite(p.utilityGain) && p.utilityGain >= 0.025 && p.utilityGain <= 2
    && Number.isFinite(p.equityGain) && p.equityGain >= 0.025 && p.equityGain <= 2
    && [p.baseline, p.recommended].every(m => m && ['utility', 'expectedEquity',
      'lowerTailEquity', 'selfEvaluation', 'opponentEvaluation'].every(k => Number.isFinite(m[k])))
    && Math.abs(p.recommended.utility - p.baseline.utility - p.utilityGain) < 1e-9
    && Math.abs(p.recommended.expectedEquity - p.baseline.expectedEquity - p.equityGain) < 1e-9
    && p.recommended.lowerTailEquity >= p.baseline.lowerTailEquity - 0.060000001
    && p.diceOutcomes === 21 && p.diceWeight === 36
    && Array.isArray(p.preferredMoves) && p.preferredMoves.length >= 1 && p.preferredMoves.length <= 4
    && p.preferredMoves.every(m => Number.isInteger(m.from) && m.from >= 1 && m.from <= 24
      && Number.isInteger(m.to) && m.to >= 0 && m.to <= 24
      && Number.isInteger(m.die) && m.die >= 1 && m.die <= 6);
}

// Advice must not replace a four-ply production choice using only its first
// opponent reply. Compare both plans afresh with the same bounded recovery
// and continuation model, including the adverse tail that a blockade creates.
const MODEL_LESSON_PAIR_NODE_BUDGET = 168;
function compareBoardModelPair(adapter, color, baseline, preferred, weights, situation) {
  const compared = [baseline, preferred].map(candidate => ({
    ...candidate, score:0, tactical:null, features:{ ...candidate.features },
  }));
  const budget = createAnalysisBudget(MODEL_LESSON_PAIR_NODE_BUDGET);
  analyzeOpponentReplies(adapter, color, compared, weights, budget,
    { expandDoubles:true, situation, maxTacticalCandidates:2 });
  return {
    control:compared.find(candidate => candidate.sequence === baseline.sequence),
    evaluated:compared.find(candidate => candidate.sequence === preferred.sequence),
    nodesUsed:budget.used,
  };
}

export function preservesBoardModelDeepSafety(candidate, baseline) {
  if (!hasBoundedFourPlyTactical(candidate) || !hasBoundedFourPlyTactical(baseline)) return false;
  if (candidate.tactical.fenceClosureWeight > baseline.tactical.fenceClosureWeight) return false;
  // Match the established route-continuity safety envelope. A short-term
  // equity improvement cannot buy a materially worse recovery or deep tail.
  return [
    ['recoveryExpected', 2000000], ['recoveryWorst', 15000000],
    ['recoveryTailRisk', 5000000], ['continuationExpected', 2000000],
    ['continuationWorst', 15000000], ['continuationTailRisk', 5000000],
  ].every(([key, tolerance]) => Number.isFinite(candidate.tactical[key])
    && Number.isFinite(baseline.tactical[key])
    && candidate.tactical[key] >= baseline.tactical[key] - tolerance);
}

// missedKoksRescue measures all unused exits, including ordinary development.
// Only veto an exit trade during a real rescue or for the last rear checkers.
// Exact and transferred advice still pass the independent safety comparisons.
export function preservesBoardModelKoksRescue(state, color, candidate, baseline) {
  if (Number(candidate.features.missedKoksRescue || 0) <= Number(baseline.features.missedKoksRescue || 0)) return true;
  return startZoneCount(state, color) > 2 && koksRescuePressure(state, color) === 0;
}

function applyBoardModelLesson(state, color, ranked, eligible, baseline, patterns, adapter, weights, situation) {
  // Independently confirmed terminal corrections take precedence over a
  // model teacher. A weaker model must not reverse their selected action.
  if (!baseline || !ranked.length || !patterns.length) return;
  const positionKey = boardLessonPositionKey(state, color);
  const exact = patterns.filter(p => p.positionKey === positionKey && validBoardModelLesson(p));
  if (!exact.length) return;
  const reject = reason => {
    ranked[0].features.boardModelLessonRejection = reason;
    return false;
  };
  if (ranked[0] !== baseline) return reject('evidence-conflict');
  const lesson = exact.find(p => p.contextKey === baseline.experience?.contextKey
    && p.actionKey === baseline.experience?.actionKey);
  if (!lesson) return reject('context-mismatch');
  if (patterns.some(p => p.creditVersion === 9 && p.contextKey === lesson.contextKey
    && p.actionKey === lesson.preferredActionKey)) return reject('evidence-conflict');
  const proposed = adapter.applySequence(state, lesson.preferredMoves, color);
  const key = after => JSON.stringify([Object.entries(after.points || {})
    .filter(([, p]) => p?.count > 0).sort(([a], [b]) => Number(a) - Number(b)),
    after.off?.white || 0, after.off?.dark || 0]);
  const preferred = proposed && eligible.find(c => key(c.after) === key(proposed));
  if (!preferred) return reject('not-shortlisted');
  if (preferred === baseline) return reject('same-board');
  if (!preservesBoardModelKoksRescue(state, color, preferred, baseline)) return reject('koks-risk');
  if (!isAdaptiveStructuralAlternative(state, color, preferred, baseline)) return reject('structure');
  if (Number(preferred.experienceAdjustment || 0) < 0) return reject('negative-experience');
  if (Number(preferred.features.resultSafetyAfter || 0) < Number(baseline.features.resultSafetyAfter || 0)) {
    return reject('result-safety');
  }
  if (!preservesBoardModelHeadEscape(state, color, preferred, baseline)) {
    baseline.features.boardModelHeadEscapeVetoes = Number(baseline.features.boardModelHeadEscapeVetoes || 0) + 1;
    return reject('head-escape');
  }
  if (!preservesContactDefense(state, color, preferred, baseline)) {
    baseline.features.boardModelContactDefenseVetoes = Number(baseline.features.boardModelContactDefenseVetoes || 0) + 1;
    return reject('contact-defense');
  }
  // Re-evaluate even an exact historical recommendation under today's
  // evaluator and opponent replies. Its stored heuristic score is provenance,
  // not authority to change a move after the policy has changed.
  const comparison = compareBoardModelPair(adapter, color, baseline, preferred, weights, situation);
  const { control, evaluated } = comparison;
  if (!preservesBoardModelDeepSafety(evaluated, control)) {
    baseline.features.boardModelDeepSafetyVetoes = Number(baseline.features.boardModelDeepSafetyVetoes || 0) + 1;
    return reject('deep-safety');
  }
  const utility = c => adaptiveReplyUtility(c.tactical, situation);
  if (evaluated.tactical.expectedEquity < control.tactical.expectedEquity + 0.025) return reject('equity-gain');
  if (utility(evaluated) < utility(control) + 0.025) return reject('utility-gain');
  if (evaluated.tactical.lowerTailEquity < control.tactical.lowerTailEquity - 0.06 * situation.comebackPressure) {
    return reject('tail-risk');
  }
  preferred.tactical = { ...evaluated.tactical, evaluationSource:'live-learned-exact-comparison-v1' };
  preferred.experience = experienceDescriptor(state, color, preferred.features, preferred.tactical);
  preferred.features.boardModelLessonApplied = 1;
  preferred.features.boardModelLessonUtilityGain = utility(evaluated) - utility(control);
  preferred.features.boardModelLessonAnalysisNodesUsed = comparison.nodesUsed;
  preferred.features.boardModelLessonAnalysisNodeBudget = MODEL_LESSON_PAIR_NODE_BUDGET;
  preferred.boardModelLesson = { aggregateId: lesson.aggregateId, sourceRoom: lesson.sourceRoom,
    sourceArchiveId: lesson.sourceArchiveId, scoreSemantics: lesson.scoreSemantics,
    terminalOutcomeConfirmed: false, evaluation: {
      expectedEquity:evaluated.tactical.expectedEquity, utility:utility(evaluated),
      lowerTailEquity:evaluated.tactical.lowerTailEquity,
      selfEvaluation:evaluated.tactical.expectedSelfEvaluation,
      opponentEvaluation:evaluated.tactical.expectedOpponentEvaluation },
    historicalEvaluation: { ...lesson.recommended },
    controlEvaluation: { expectedEquity:control.tactical.expectedEquity, utility:utility(control),
      lowerTailEquity:control.tactical.lowerTailEquity,
      selfEvaluation:control.tactical.expectedSelfEvaluation,
      opponentEvaluation:control.tactical.expectedOpponentEvaluation },
    evaluationSource:'live-learned-exact-comparison-v1', comparisonPlies:4,
    deepSafetyGuard:'bounded-recovery-continuation-v1',
    diceOutcomes: lesson.diceOutcomes, diceWeight: lesson.diceWeight };
  const index = ranked.indexOf(preferred);
  if (index >= 0) ranked.splice(index, 1);
  ranked.unshift(preferred);
  return true;
}

function boardModelContextDistance(left, right) {
  const a = String(left || '').split('|quarters:')[0].split('|');
  const b = String(right || '').split('|quarters:')[0].split('|');
  if (a.length !== 7 || b.length !== 7 || a[0] !== b[0] || a[3] !== b[3]) return Infinity;
  let distance = 0;
  for (const i of [1, 2, 4, 5, 6]) {
    const av = Number(a[i].replace(/^[a-z]+/, '')), bv = Number(b[i].replace(/^[a-z]+/, ''));
    if (!Number.isFinite(av) || !Number.isFinite(bv) || Math.abs(av - bv) > 1) return Infinity;
    distance += Math.abs(av - bv);
  }
  return distance <= 3 ? distance : Infinity;
}

function boardModelActionFields(key) {
  const allowed = new Set(['head', 'entry', 'trap', 'prospective-fence', 'freedom',
    'distribution', 'support', 'home', 'off', 'tower', 'prime', 'block', 'koks']);
  return new Map(String(key || '').split('|').map(part => part.split(':'))
    .filter(([name, value]) => allowed.has(name) && value !== undefined));
}

// Memory proposes search candidates. Only a NEW, complete comparison on the
// actual current board can authorize a transferred choice. Neither historical
// model scores nor a loose pattern match become an executable move by itself.
const defensiveLessonContexts = new Map();
function hasCompleteModelTransferScreen(p) {
  const s = p.screening;
  return s?.schema === 'long-native-terminal-regression-screen-v1'
    && s.complete === true && s.accepted === true && s.comparison === 1
    && s.sameFutureDice !== false
    && s.sampleCount === 1 && s.terminalOutcomeConfirmed === false
    && s.policyImplementationId === p.policyImplementationId
    && s.runtimeDigest === p.runtimeDigest && s.sourceFingerprint === p.sourceFingerprint;
}
export function boardModelDefensiveContext(lesson) {
  const key = lesson?.positionKey;
  if (typeof key !== 'string' || key.length > 8192) return null;
  let context = defensiveLessonContexts.get(key);
  if (context === undefined) {
    context = null;
    try {
      const a = JSON.parse(key);
      if (!Array.isArray(a) || a.length !== 10 || a[0] !== 'long-board-lesson-position-v1'
        || !['white','dark'].includes(a[1]) || !Array.isArray(a[2]) || a[2].length > 24
        || !Array.isArray(a[3]) || a[3].length !== 2 || a[3].some(n => n !== 0)
        || !Array.isArray(a[4]) || a[4].length !== 2
        || a[4].some(n => !Number.isInteger(n) || n < 0 || n > 15)) throw Error('Invalid model board');
      const points = {}, totals = { white:a[4][0], dark:a[4][1] };
      for (const p of a[2]) {
        if (!Array.isArray(p) || p.length !== 3 || !Number.isInteger(p[0]) || p[0] < 1 || p[0] > 24
          || points[p[0]] || !['white','dark'].includes(p[1]) || !Number.isInteger(p[2]) || p[2] < 1 || p[2] > 15) throw Error('Invalid model checkers');
        points[p[0]] = { color:p[1], count:p[2] }; totals[p[1]] += p[2];
      }
      if (totals.white !== 15 || totals.dark !== 15) throw Error('Invalid model totals');
      context = defensiveLearningContext({ variant:'long',points,off:{ white:a[4][0],dark:a[4][1] } }, a[1]);
    } catch { /* Unrecoverable legacy context cannot authorize transfer. */ }
    defensiveLessonContexts.set(key, context);
    if (defensiveLessonContexts.size > 2048) defensiveLessonContexts.delete(defensiveLessonContexts.keys().next().value);
  }
  return lesson.defensiveContext === undefined || lesson.defensiveContext === context ? context : null;
}

// Learn what the two plans change relative to one another. Point numbers
// and the colour that played the example are deliberately not targets.
function transferProfile(after, color) {
  const enemy = opponentOf(color);
  return {
    run: blockingPrimeRun(after, color),
    pressure: blockingPrimeScore(after, color),
    blocked: opponentMoveBlockScore(after, color),
    gates: headCheckers(after, enemy) ? pathFor(enemy).slice(1, 7)
      .filter(p => colorAt(after, p) === color).length : 0,
    start: startZoneCount(after, color),
    gateway: escapeGatewayRisk(after, color),
  };
}

export function transferGoals(base, proposed) {
  const goals = [];
  if (proposed.run >= 2 && proposed.pressure > base.pressure) {
    if (proposed.run > base.run) goals.push('extend-prime');
    if (proposed.blocked > base.blocked) goals.push('restrict-replies');
  }
  if (proposed.gates > base.gates && proposed.blocked > base.blocked) goals.push('close-exit');
  if (proposed.start < base.start && proposed.gateway < base.gateway) goals.push('escape-rear');
  return goals;
}

// Reconstruct the *source* before comparing a screened example with another
// position. A changed action label alone is insufficient to learn a goal.
export function screenedPlanGoals(lesson, adapter, phase) {
  const screen = lesson.screening;
  if (screen?.sameFutureDice !== true || !Array.isArray(lesson.baselineMoves)
    || lesson.baselineMoves.length !== lesson.preferredMoves.length
    || !lesson.sourceFingerprint || !['head-development', 'route'].includes(phase)) return [];
  try {
    const [, color, stacks, , off, dice, rolled, first, head, moves] = JSON.parse(lesson.positionKey);
    if (color !== screen.color || off.some(Boolean) || !Array.isArray(moves) || moves.length
      || !Array.isArray(head) || head.length !== 2 || head.some(Boolean)
      || !Array.isArray(first) || first.length !== 2 || !first.every(v => v === true)
      || !Array.isArray(dice) || !Array.isArray(rolled) || dice.length !== rolled.length
      || dice.length !== lesson.baselineMoves.length
      || (dice.length === 2 ? dice[0] === dice[1] : dice.length !== 4 || !dice.every(d => d === dice[0]))
      || dice.some((d, i) => !Number.isInteger(d) || d < 1 || d > 6 || d !== rolled[i])) return [];
    const source = { variant:'long', phase:'move', turn:color, dice, rolled,
      points:Object.fromEntries(stacks.map(([p, side, count]) => [p, { color:side, count }])),
      firstMoveDone:{ white:true, dark:true }, headPlayedThisTurn:{ white:false, dark:false },
      turnMoves:[], off:{ white:0, dark:0 }, bar:{ white:0, dark:0 } };
    if ((phase === 'head-development') !== (headCheckers(source, color) > 0)
      || outsideHomeCount(source, color) <= 4 || homeReady(source, opponentOf(color))) return [];
    const profile = sequence => transferProfile(adapter.applySequence(source, sequence, color), color);
    return transferGoals(profile(lesson.baselineMoves), profile(lesson.preferredMoves));
  } catch {
    return [];
  }
}

// Keep the last-head anchor invariant. A nearby defence can contribute a
// search idea only with independent corroboration, never an executable move.
export function transferDistance(context, source) {
  const parts = value => value?.match(/^cd1:r(\d)s(\d)b(\d)a(\d)e(\d)d(\d)$/)?.slice(1).map(Number);
  const a = parts(context), b = parts(source);
  if (!a || !b || a[3] !== b[3]) return Infinity;
  const delta = a.map((v, i) => Math.abs(v - b[i]));
  const distance = delta.reduce((sum, d) => sum + d, 0);
  return Math.max(...delta) <= 1 && distance <= 2 ? distance : Infinity;
}

function transferExamples(patterns, descriptor, context, adapter, contact) {
  const phase = descriptor.contextKey.split('|')[0];
  const examples = [];
  for (const lesson of patterns) {
    if (!validBoardModelLesson(lesson) || !hasCompleteModelTransferScreen(lesson)
      || lesson.contextKey.split('|')[0] !== phase) continue;
    const source = boardModelDefensiveContext(lesson);
    const distance = transferDistance(context, source);
    if (!Number.isFinite(distance)) continue;
    const near = boardModelContextDistance(descriptor.contextKey, lesson.contextKey);
    const scoped = source === context || (lesson.defensiveContext === undefined
      && source.includes('a0') && source.replace(/e[0-2]/, 'e') === context.replace(/e[0-2]/, 'e'));
    const from = boardModelActionFields(lesson.actionKey), to = boardModelActionFields(lesson.preferredActionKey);
    const contrasts = scoped && Number.isFinite(near)
      ? [...from].filter(([name, value]) => to.has(name) && to.get(name) !== value)
        .map(([name, value]) => [name, value, to.get(name)]) : [];
    const goals = contact ? screenedPlanGoals(lesson, adapter, phase) : [];
    if (!contrasts.length && !goals.length) continue;
    examples.push({ lesson, contrasts, goals, distance, near });
  }
  return examples;
}

export function transferSupport(examples, goals, baseFields, fields) {
  const support = [];
  const voters = new Map();
  for (const item of examples) {
    const matches = item.contrasts.filter(([name, from, to]) =>
      baseFields.get(name) === from && fields.get(name) === to).length;
    const shared = item.goals.filter(goal => goals.includes(goal));
    for (const goal of shared) {
      if (!voters.has(goal)) voters.set(goal, new Set());
      voters.get(goal).add(item.lesson.sourceFingerprint);
    }
    if (matches || shared.length) support.push({ ...item, matches, shared });
  }
  // Two policies can review the same turn. They get just one vote. Only
  // count support for the same goal, not unrelated aspects of a compound play.
  const backed = support.map(s => ({ ...s, shared:s.shared.filter(goal =>
    s.distance === 0 || voters.get(goal).size >= 2) })).filter(s => s.matches || s.shared.length);
  backed.sort((a,b) => b.shared.length - a.shared.length || a.distance - b.distance
    || b.matches - a.matches || a.near - b.near
    || a.lesson.aggregateId.localeCompare(b.lesson.aggregateId));
  const sources = new Set();
  return backed.filter(item => {
    const key = item.lesson.sourceFingerprint || item.lesson.positionKey;
    if (sources.has(key)) return false;
    sources.add(key);
    return true;
  });
}

export function preservesTransferredPlan(state, color, candidate, baseline, support) {
  // The full move pool also contains plans discarded before tactical search.
  // A lesson must not reopen an essential gate or delay an available entry.
  if (opponentFenceRun(state, color) >= 5) {
    if (candidate.features.outsideReduction < baseline.features.outsideReduction) return false;
    if (criticalFenceGatewayPoints(state, color).some(point =>
      colorAt(baseline.after, point) === color && colorAt(candidate.after, point) !== color)) return false;
  }
  // Two adjacent points may raise the heuristic without trapping anyone
  // behind a meaningful blockade. For a generalised attack require a live
  // target, using the same three-point threshold as the base evaluator.
  return support.some(s => s.matches || s.shared.includes('close-exit') || s.shared.includes('escape-rear'))
    || blockingPrimeTargetFraction(candidate.after, color) > 0;
}

function applyTransferredBoardModelLesson(state, color, ranked, eligible, baseline, patterns, adapter, weights, situation) {
  if (!baseline || ranked[0] !== baseline || !situation || !patterns.length) return;
  const baseDescriptor = baseline.experience;
  if (patterns.some(p => p.creditVersion === 9 && p.contextKey === baseDescriptor?.contextKey)) return;
  const contact = !state.turnMoves?.length && !state.headPlayedThisTurn?.[color]
    && !homeReady(state, opponentOf(color)) && !offCount(state, color)
    && !offCount(state, opponentOf(color)) && state.firstMoveDone?.[color] && state.firstMoveDone?.[opponentOf(color)];
  const examples = transferExamples(patterns, baseDescriptor, defensiveLearningContext(state, color), adapter, contact);
  if (!examples.length) return;
  const baseFields = boardModelActionFields(baseDescriptor.actionKey);
  const profile = examples.some(s => s.goals.length) ? transferProfile(baseline.after, color) : null;
  const proposals = [];
  for (const candidate of uniqueCandidatePositions([baseline, ...eligible]).slice(1)) {
    const f = candidate.features, base = baseline.features;
    if (!isAdaptiveStructuralAlternative(state, color, candidate, baseline)
      || f.resultSafetyAfter < base.resultSafetyAfter || !preservesBoardModelKoksRescue(state, color, candidate, baseline)
      || f.offGain < base.offGain || f.avoidableHomeShuffleMoves > base.avoidableHomeShuffleMoves
      || candidate.experienceAdjustment < 0) continue;
    const descriptor = experienceDescriptor(state, color, f, candidate.tactical);
    if (patterns.some(p => p.creditVersion === 9 && p.contextKey === descriptor.contextKey
      && p.actionKey === descriptor.actionKey)) continue;
    const goals = profile ? transferGoals(profile, transferProfile(candidate.after, color)) : [];
    const support = transferSupport(examples, goals, baseFields, boardModelActionFields(descriptor.actionKey));
    if (!support.length || !preservesTransferredPlan(state, color, candidate, baseline, support)) continue;
    if (!preservesBoardModelHeadEscape(state, color, candidate, baseline)) {
      baseline.features.boardModelHeadEscapeVetoes = Number(baseline.features.boardModelHeadEscapeVetoes || 0) + 1;
      continue;
    }
    if (!preservesContactDefense(state, color, candidate, baseline)) {
      baseline.features.boardModelContactDefenseVetoes = Number(baseline.features.boardModelContactDefenseVetoes || 0) + 1;
      continue;
    }
    // Prefer promising evidence on this board, including a candidate that
    // narrowly missed the original deep search. Keep the two-pair ceiling.
    const tactical = candidate.tactical;
    const gain = hasAdaptiveReplyEvidence(candidate) && hasAdaptiveReplyEvidence(baseline)
      ? tactical.adaptiveUtility - baseline.tactical.adaptiveUtility
      : f.positionEquityAfter - base.positionEquityAfter;
    const direct = support.some(s => s.matches > 0);
    if (!direct && gain < 0.025) continue;
    proposals.push({ candidate, support, gain });
  }
  proposals.sort((a, b) => b.gain - a.gain || b.support.length - a.support.length
    || b.support[0].matches - a.support[0].matches || b.candidate.score - a.candidate.score);
  const selected = proposals.slice(0, 2);
  if (!selected.length) return;
  const utility = c => adaptiveReplyUtility(c.tactical, situation);
  const tailAllowance = 0.06 * situation.comebackPressure;
  let nodesUsed = 0;
  const improvements = selected.map(item => {
    const comparison = compareBoardModelPair(adapter, color, baseline, item.candidate, weights, situation);
    nodesUsed += comparison.nodesUsed;
    return { ...item, ...comparison };
  })
    .filter(item => {
      if (preservesBoardModelDeepSafety(item.evaluated, item.control)) return true;
      baseline.features.boardModelDeepSafetyVetoes = Number(baseline.features.boardModelDeepSafetyVetoes || 0) + 1;
      return false;
    })
    .filter(item => item.evaluated.tactical.expectedEquity >= item.control.tactical.expectedEquity + 0.025
      && utility(item.evaluated) >= utility(item.control) + 0.025
      && item.evaluated.tactical.lowerTailEquity >= item.control.tactical.lowerTailEquity - tailAllowance)
    .sort((a,b) => utility(b.evaluated)-utility(a.evaluated));
  const best = improvements[0];
  const diagnostics = (best?.candidate ?? baseline).features;
  diagnostics.boardModelTransferProposals = proposals.length;
  diagnostics.boardModelTransferCompared = selected.length;
  diagnostics.boardModelLessonAnalysisNodesUsed = nodesUsed;
  diagnostics.boardModelLessonAnalysisNodeBudget = selected.length * MODEL_LESSON_PAIR_NODE_BUDGET;
  if (!best) return;
  const preferred = best.candidate, source = best.support[0].lesson, tactic = best.evaluated.tactical;
  const control = best.control;
  preferred.tactical = { ...tactic, evaluationSource:'live-learned-transfer-comparison-v1' };
  preferred.experience = experienceDescriptor(state, color, preferred.features, preferred.tactical);
  preferred.features.boardModelLessonApplied = 1;
  preferred.features.boardModelLessonTransferred = 1;
  preferred.features.boardModelLessonUtilityGain = utility(best.evaluated)-utility(control);
  preferred.boardModelLesson = { aggregateId:source.aggregateId, sourceRoom:source.sourceRoom,
    sourcePolicyImplementationId:source.policyImplementationId,
    supportingAggregateIds:best.support.slice(0,8).map(s => s.lesson.aggregateId),
    supportingSourceRooms:[...new Set(best.support.slice(0,8).map(s => s.lesson.sourceRoom))],
    transferred:true, contextDistance:Number.isFinite(best.support[0].near) ? best.support[0].near : null,
    defensiveDistance:best.support[0].distance,
    transferGoals:[...new Set(best.support.flatMap(s => s.shared))],
    independentSources:best.support.length,
    evaluationSource:'live-learned-transfer-comparison-v1', comparisonPlies:4,
    deepSafetyGuard:'bounded-recovery-continuation-v1',
    scoreSemantics:'heuristic-turn-equity-v1', terminalOutcomeConfirmed:false,
    evaluation:{ expectedEquity:tactic.expectedEquity, utility:utility(best.evaluated),
      lowerTailEquity:tactic.lowerTailEquity, selfEvaluation:tactic.expectedSelfEvaluation,
      opponentEvaluation:tactic.expectedOpponentEvaluation },
    controlEvaluation:{ expectedEquity:control.tactical.expectedEquity, utility:utility(control),
      lowerTailEquity:control.tactical.lowerTailEquity,
      selfEvaluation:control.tactical.expectedSelfEvaluation,
      opponentEvaluation:control.tactical.expectedOpponentEvaluation },
    analysisNodesUsed:nodesUsed, analysisNodeBudget:selected.length * MODEL_LESSON_PAIR_NODE_BUDGET,
    diceOutcomes:21, diceWeight:36 };
  const index = ranked.indexOf(preferred);
  if (index >= 0) ranked.splice(index,1);
  ranked.unshift(preferred);
}

function selectExperiencePatterns(sources) {
  const selected = new Map();
  sources.forEach((patterns, rawSource) => {
    const source = String(rawSource || 'runtime');
    const priority = experienceSourcePriority(source);
    (Array.isArray(patterns) ? patterns : []).forEach((pattern) => {
      const contextKey = String(pattern?.contextKey || pattern?.context_key || '');
      const actionKey = String(pattern?.actionKey || pattern?.action_key || '');
      if (!contextKey || !actionKey) return;
      const key = `${contextKey}::${actionKey}`;
      const current = selected.get(key);
      if (
        shouldReplaceExperiencePattern(current, { pattern, priority, source })
      ) {
        selected.set(key, { priority, source, patterns: [pattern] });
        return;
      }
      if (source === current.source) current.patterns.push(pattern);
    });
  });
  return Array.from(selected.values()).flatMap(entry => entry.patterns);
}

function shouldReplaceExperiencePattern(current, candidate) {
  if (!current) return true;
  const serverAndLocal = new Set([current.source, candidate.source]);
  if (
    serverAndLocal.size === 2
    && serverAndLocal.has('local')
    && (serverAndLocal.has('server') || serverAndLocal.has('server-cache'))
  ) {
    const currentTimestamp = Math.max(
      0,
      ...current.patterns.map(experiencePatternTimestamp),
    );
    const candidateTimestamp = experiencePatternTimestamp(candidate.pattern);
    if (currentTimestamp !== candidateTimestamp && (currentTimestamp || candidateTimestamp)) {
      return candidateTimestamp > currentTimestamp;
    }
  }
  return candidate.priority > current.priority
    || (candidate.priority === current.priority && candidate.source < current.source);
}

function experiencePatternTimestamp(pattern) {
  const timestamp = Date.parse(String(pattern?.updatedAt || pattern?.updated_at || ''));
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function experienceSourcePriority(source) {
  if (source === 'frozen-session') return 50;
  if (source === 'server') return 40;
  if (source === 'server-cache') return 30;
  if (source === 'local') return 20;
  return 10;
}

function tacticalCoveragePool(eligible, ranked) {
  const pool = [];
  const included = new Set();
  eligible.forEach((candidate) => {
    if (!candidate || included.has(candidate)) return;
    included.add(candidate);
    pool.push(candidate);
  });
  // A policy singleton may still receive a reference candidate, but references
  // must never displace eligible moves from the tactical/deep beam.
  ranked.forEach((candidate) => {
    if (pool.length >= 2 || !candidate || included.has(candidate)) return;
    included.add(candidate);
    pool.push(candidate);
  });
  return pool;
}

export function reserveAdaptiveCounterplay(state, color, pool, ranked, situation, limit) {
  if (situation.mode !== 'counterplay' || homeReady(state, color) || pool.length === 0) return pool;
  const baseline = pool[0];
  const alternatives = uniqueCandidatePositions(ranked).filter(candidate => (
    candidate !== baseline
    && candidate.features.positionEquityAfter > baseline.features.positionEquityAfter + 0.005
    && Number(candidate.features.resultSafetyAfter) >= Number(baseline.features.resultSafetyAfter)
    && Number(candidate.features.missedKoksRescue) <= Number(baseline.features.missedKoksRescue)
    && isAdaptiveStructuralAlternative(state, color, candidate, baseline)
  )).sort((left, right) => (
    right.features.positionEquityAfter - left.features.positionEquityAfter
    || right.score - left.score
  ));
  const creative = alternatives[0];
  if (!creative) return pool;
  creative.features.counterplayTacticalReservation = 1;
  const width = Math.max(2, Math.min(MAX_TACTICAL_CANDIDATES, Number(limit) || MAX_TACTICAL_CANDIDATES));
  // Keep the established leader and defensive reservations. A different plan
  // gets one bounded slot, then has to survive the same reply calculation.
  const result = pool.filter(candidate => candidate !== creative);
  result.splice(Math.min(width - 1, result.length), 0, creative);
  return result;
}

// Model advice has no terminal outcome certificate. A short reply comparison
// may favour its blockade while overlooking that our head is being sealed.
// Keep a currently available head release when the proposal also makes our
// exit gateway worse. Other blocking/counterplay trades remain admissible.
export function preservesBoardModelHeadEscape(state, color, candidate, baseline) {
  if (!state || !candidate?.after || !baseline?.after) return false;
  const before = headCheckers(state, color);
  const controlHead = headCheckers(baseline.after, color);
  if (controlHead >= before || headCheckers(candidate.after, color) <= controlHead) return true;
  return escapeGatewayRisk(candidate.after, color) <= escapeGatewayRisk(baseline.after, color)
    || contactDefenseProfile(candidate.after, color).headAnchorValue
      > contactDefenseProfile(baseline.after, color).headAnchorValue;
}

export function preservesContactDefense(state, color, candidate, baseline) {
  if (!state || !candidate?.after || !baseline?.after) return false;
  const proposed = contactDefenseProfile(candidate.after, color);
  const control = contactDefenseProfile(baseline.after, color);
  return !isNeutralHomeProgress(state, color, baseline, candidate)
    && proposed.unsupportedHomeDebt <= control.unsupportedHomeDebt + 0.000001
    && proposed.headAnchorValue >= control.headAnchorValue - 0.000001;
}

function headReleasePreservesDefense(state, color, candidates) {
  const maximum = Math.max(...candidates.map(c => Number(c.features.headGain) || 0));
  const release = candidates.filter(c => Number(c.features.headGain) === maximum);
  const alternatives = candidates.filter(c => Number(c.features.headGain) < maximum);
  if (!alternatives.length || !release.length) return true;
  const bestAnchor = Math.max(...alternatives.map(c => contactDefenseProfile(c.after, color).headAnchorValue));
  if (bestAnchor > Math.max(...release.map(c => contactDefenseProfile(c.after, color).headAnchorValue))) return false;
  if (startZoneCount(state, color) < 10 || opponentFenceRun(state, color) < 5) return true;
  // Moving inside the same sealed start zone is not an escape. Retain
  // maximum-use alternatives that offer a better exit gateway.
  const bestGateway = Math.min(...alternatives.map(c => escapeGatewayRisk(c.after, color)));
  return release.some(c => Number(c.features.startZoneReduction) > 0
    || escapeGatewayRisk(c.after, color) <= bestGateway + 6);
}

function isAdaptiveStructuralAlternative(state, color, candidate, baseline) {
  const features = candidate.features;
  const base = baseline.features;
  // A speculative plan must not bury the last head checker or turn a large
  // route stack into an immobile tower. Ordinary development can still be
  // traded for a blocking/escape plan after the reply comparison.
  return (Number(features.homeEntryMoves || 0) <= Number(base.homeEntryMoves || 0)
      || Number(features.unsupportedHomeDebtAfter || 0) <= Number(base.unsupportedHomeDebtAfter || 0))
    && Number(features.maxRouteTowerAfter || 0) <= Math.max(5, Number(base.maxRouteTowerAfter || 0))
    && (headCheckers(state, color) > 2
      || Number(features.headGain || 0) >= Number(base.headGain || 0)
      || contactDefenseProfile(candidate.after, color).headAnchorValue
        > contactDefenseProfile(baseline.after, color).headAnchorValue)
    && (startZoneCount(state, color) > 2
      || Number(features.startZoneReduction || 0) >= Number(base.startZoneReduction || 0));
}

function hasAdaptiveReplyEvidence(candidate) {
  const tactical = candidate?.tactical;
  return tactical?.decisionModel === 'heuristic-turn-equity-v1'
    && tactical.distributionComplete === true
    && tactical.rolls === 21 && tactical.distributionWeight === 36
    && tactical.doublesExpanded === true
    && ['adaptiveUtility', 'expectedEquity', 'lowerTailEquity', 'upperTailEquity', 'worstEquity']
      .every(key => Number.isFinite(tactical[key]));
}

export function prioritizeAdaptiveCounterplay(state, color, ranked, pool, situation) {
  const baseline = ranked[0];
  if (situation.mode !== 'counterplay'
    || !hasAdaptiveReplyEvidence(baseline) || homeReady(state, color)
    || isUncontestedLateRaceState(state, color, baseline.features)) return ranked;
  const alternatives = uniqueCandidatePositions(pool).filter(candidate => (
    candidate !== baseline && hasAdaptiveReplyEvidence(candidate)
    && candidate.tactical.plies === baseline.tactical.plies
    && Number(candidate.features.resultSafetyAfter) >= Number(baseline.features.resultSafetyAfter)
    && Number(candidate.features.missedKoksRescue) <= Number(baseline.features.missedKoksRescue)
    && isAdaptiveStructuralAlternative(state, color, candidate, baseline)
    // A better optimistic tail cannot buy a substantially worse mean.
    && candidate.tactical.expectedEquity >= baseline.tactical.expectedEquity - 0.015
    && (situation.mode === 'counterplay'
      || candidate.tactical.lowerTailEquity >= baseline.tactical.lowerTailEquity - 0.02)
    && candidate.tactical.adaptiveUtility > baseline.tactical.adaptiveUtility + 0.015
    && !isDeepFenceSafetyRegression(candidate, baseline)
  )).sort((left, right) => right.tactical.adaptiveUtility - left.tactical.adaptiveUtility);
  const selected = alternatives[0];
  if (!selected) return ranked;
  baseline.features.adaptiveDecisionBaseline = 1;
  const result = ranked.includes(selected) ? ranked : [...ranked, selected];
  return promoteCandidate(result, selected, 'adaptiveDecisionAdjustment');
}

function normalizeAnalysisNodeBudget(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return Math.max(1, Math.floor(fallback));
  return Math.max(1, Math.floor(number));
}

// A four-point lock is not a safe-race move merely because its checkers move
// forward. Conversely, keeping it must not suppress a verified static escape
// from our own rear exposure or a timing crunch. This grants score eligibility
// only; the ordinary bounded reply/deep safety checks still decide the move.
function isFourPrimeSelfEscape(features) {
  const required = [
    'primeRunBefore', 'primeRunAfter', 'outsidePipGain', 'homeShuffleMoves',
    'trapDelta', 'fenceClosureDelta', 'escapeGatewayDelta',
    'latentFenceExposureBefore', 'latentFenceExposureDelta',
    'prospectiveFenceExtensionBefore', 'prospectiveFenceExtensionDelta',
    'headLandingBreak', 'routeTowerDelta', 'startZoneReduction',
    'resultSafetyBefore', 'resultSafetyAfter', 'primeSustainabilityBefore',
    'primeSustainabilityDelta', 'primeCrunchRiskBefore', 'primeCrunchRiskDelta',
    'laggardDebtDelta',
  ];
  if (!features || !required.every(key => Number.isFinite(features[key]))) return false;
  if (
    features.primeRunBefore !== 4
    || !Number.isInteger(features.primeRunAfter)
    || features.primeRunAfter < 2
    || features.primeRunAfter > 4
    || features.outsidePipGain <= 0
    || features.homeShuffleMoves !== 0
    || features.trapDelta < 0
    || features.fenceClosureDelta < 0
    || features.escapeGatewayDelta < 0
    || features.latentFenceExposureDelta < 0
    || features.prospectiveFenceExtensionDelta < 0
    || features.headLandingBreak !== 0
    || features.routeTowerDelta < 0
    || features.resultSafetyAfter < features.resultSafetyBefore
  ) return false;

  const clearsExposedRear = features.primeRunAfter >= 3
    && features.latentFenceExposureBefore >= 24
    && features.latentFenceExposureDelta > 0
    && features.startZoneReduction > 0
    && features.resultSafetyAfter > features.resultSafetyBefore;
  // These timing thresholds are shared with prime-sustainability coverage,
  // rather than treating every lost blocker as an excuse to abandon a lock.
  const relievesSelfCrunch = features.primeSustainabilityBefore < 0.38
    && features.primeCrunchRiskBefore >= 0.45
    && features.primeSustainabilityDelta >= 0.06
    && features.primeCrunchRiskDelta >= 0.2
    && features.prospectiveFenceExtensionBefore >= 40
    && features.prospectiveFenceExtensionDelta >= 40
    && features.laggardDebtDelta > 0;
  return clearsExposedRear || relievesSelfCrunch;
}

function advancedStrategyAdjustment(state, color, features, after = null, adaptive = false) {
  const opponent = opponentOf(color);
  const raceDebt = pipsFor(state, color) - pipsFor(state, opponent);
  const opponentHead = headCheckers(state, opponent);
  const ownHead = headCheckers(state, color);
  const attackPressure = Math.min(3.4, 1
    + Math.max(-0.2, Math.min(1.2, raceDebt / 70))
    + Math.max(0, opponentHead - 3) / 8
    + Math.max(0, ownHead - 5) / 14);
  const tailAttackScale = adaptive && after && raceDebt > 0
    && checkersInTrackRange(state, opponent, 0, 5) === 0
    ? blockingPrimeTargetFraction(after, color) : 1;
  const primeGain = Number(features.primeScoreGain) || 0;
  const blockGain = Number(features.opponentMoveBlockGain) || 0;
  const primeRunBefore = Number(features.primeRunBefore) || 0;
  const primeRunAfter = Number(features.primeRunAfter) || 0;
  const effectivePrimeRunBefore = Math.min(6, primeRunBefore);
  const effectivePrimeRunAfter = Math.min(6, primeRunAfter);
  const runPowerGain = Math.pow(effectivePrimeRunAfter, 4)
    - Math.pow(effectivePrimeRunBefore, 4);
  const trapBefore = Math.max(0, Number(features.trapBefore) || 0);
  const opponentFenceRun = Math.max(0, Number(features.opponentFenceRunBefore) || 0);
  const maxRouteTowerAfter = Math.max(0, Number(features.maxRouteTowerAfter) || 0);
  const routeTowerDelta = Number(features.routeTowerDelta) || 0;
  const laggardDebtDelta = Math.max(0, Number(features.laggardDebtDelta) || 0);
  const outside = outsideHomeCount(state, color);
  const outsidePipGain = Math.max(0, Number(features.outsidePipGain) || 0);
  const homeShuffleMoves = Math.max(0, Number(features.homeShuffleMoves) || 0);
  const primeScoreBefore = Math.max(0, Number(features.primeScoreBefore) || 0);
  const primeScoreAfter = Math.max(0, Number(features.primeScoreAfter) || 0);
  const lateRouteRace = ownHead === 0
    && opponentHead === 0
    && outside > 0
    && outside <= 6
    && (
      effectivePrimeRunBefore >= 4
      || (
        effectivePrimeRunBefore === 3
        && trapBefore === 0
        && opponentFenceRun >= 2
      )
    );
  const activeLockBreak = effectivePrimeRunBefore >= 4
    && primeScoreBefore > 0
    && (
      effectivePrimeRunAfter < effectivePrimeRunBefore
      || primeScoreAfter < primeScoreBefore
      || blockGain < 0
    )
    && !(effectivePrimeRunBefore === 4 && isFourPrimeSelfEscape(features));
  const safeLateRouteAdvance = lateRouteRace
    && outsidePipGain > 0
    && !activeLockBreak;
  const clearedHeadLaggardEscape = (ownHead === 0
    && opponentHead === 0
    && effectivePrimeRunBefore >= 5
    && trapBefore >= 240
    && laggardDebtDelta >= 120)
    || safeLateRouteAdvance;
  const primePreservationScale = clearedHeadLaggardEscape ? 0.04 : 1;
  const safetyCompatible = trapBefore < 240 || (
    Number(features.trapDelta || 0) >= 0
    && Number(features.fenceClosureDelta || 0) >= 0
    && Number(features.escapeGatewayDelta || 0) >= 0
  );
  const establishedPrime = primeRunAfter >= 4 || primeRunBefore >= 4;
  const primeSustainabilityAfter = Math.max(
    0,
    Math.min(1, Number(features.primeSustainabilityAfter) || 0),
  );
  const primeCrunchRiskAfter = Math.max(0, Number(features.primeCrunchRiskAfter) || 0);
  const sustainabilityScale = primeRunAfter >= 4
    ? 0.16 + primeSustainabilityAfter * 0.84
    : 1;
  // Give a developing block credit while it still has real targets.
  const earlyPressure = adaptive && ownHead > 0 && opponentHead > 0
    ? (primeRunAfter === 3 ? 0.8 : primeRunAfter === 2 ? 0.5 : 0.18) : 0.18;
  const constructivePressure = attackPressure
    * (establishedPrime ? 1 : earlyPressure)
    * (safetyCompatible ? 1 : 0.12)
    * sustainabilityScale;
  const preservationPressure = attackPressure
    * Math.max(0.55, 1 / (1 + trapBefore / 1800));
  let score = 0;

  score += Number(features.openingSupportAdjustment) || 0;

  score += primeGain * (primeGain >= 0
    ? 42000 * constructivePressure
    : 90000 * preservationPressure * primePreservationScale);
  score += blockGain * (blockGain >= 0
    ? 360000 * constructivePressure
    : 620000 * preservationPressure * primePreservationScale);
  score += runPowerGain * 260000
    * (runPowerGain >= 0
      ? constructivePressure * tailAttackScale
      : preservationPressure * primePreservationScale);
  if (
    effectivePrimeRunBefore >= 4
    && effectivePrimeRunAfter < effectivePrimeRunBefore
  ) {
    score -= (effectivePrimeRunBefore - effectivePrimeRunAfter)
      * (24000000 + opponentHead * 2600000)
      * preservationPressure
      * primePreservationScale;
  }
  if (
    safetyCompatible
    && effectivePrimeRunBefore < 6
    && effectivePrimeRunAfter >= 6
    && Number(features.primeScoreAfter || 0) > 0
  ) {
    score += 180000000 * constructivePressure;
  } else if (
    effectivePrimeRunAfter === 5
    && effectivePrimeRunAfter > effectivePrimeRunBefore
  ) {
    score += 52000000 * constructivePressure * tailAttackScale;
  }
  if (
    opponentHead >= 5
    && Number(features.homeEntryMoves || 0) > 0
    && (
      effectivePrimeRunAfter < 4
      || (primeGain <= 0 && blockGain <= 0)
    )
  ) {
    score -= Number(features.homeEntryMoves)
      * (9000000 + opponentHead * 1800000);
  }
  if (
    maxRouteTowerAfter >= 6
    && routeTowerDelta < 0
    && primeGain <= 0
  ) {
    score -= Math.pow(maxRouteTowerAfter - 5, 2) * 18000000;
  }
  if (
    maxRouteTowerAfter >= 5
    && routeTowerDelta < 0
    && ownHead > 0
    && opponentFenceRun >= 2
    && primeGain <= 0
  ) {
    const latentTrapPressure = 18000000
      + ownHead * 2000000
      + opponentFenceRun * 10000000
      + Math.min(20000000, trapBefore * 12000);
    score -= Math.pow(maxRouteTowerAfter - 4, 2) * latentTrapPressure;
  }
  if (lateRouteRace && !activeLockBreak) {
    score += outsidePipGain * 4000000;
    score -= homeShuffleMoves * 8000000;
  }
  if (establishedPrime) {
    score += Number(features.primeSustainabilityDelta || 0) * 28000000;
    score += Number(features.primeCrunchRiskDelta || 0) * 18000000;
    score -= primeCrunchRiskAfter * 12000000;
  }
  return score;
}

function advancedStateMetrics(state, color) {
  return {
    openingSupport: openingSupportProfile(state, color),
    primeScore: blockingPrimeScore(state, color),
    primeRun: blockingPrimeRun(state, color),
    opponentMoveBlock: opponentMoveBlockScore(state, color),
    latentFenceExposure: latentFenceExposure(state, color),
    prospectiveFenceExtension: prospectiveFenceExtensionRisk(state, color),
    primeSustainability: primeSustainability(state, color),
    primeCrunchRisk: primeCrunchRisk(state, color),
  };
}

function advancedSequenceStats(beforeMetrics, after, color) {
  const primeScoreAfter = blockingPrimeScore(after, color);
  const opponentMoveBlockAfter = opponentMoveBlockScore(after, color);
  const latentFenceExposureAfter = latentFenceExposure(after, color);
  const prospectiveFenceExtensionAfter = prospectiveFenceExtensionRisk(after, color);
  const primeSustainabilityAfter = primeSustainability(after, color);
  const primeCrunchRiskAfter = primeCrunchRisk(after, color);
  // Keep the phase decision at the start of the move. Taking the seventh
  // checker off the head must not abruptly erase all support in this turn.
  const support = beforeMetrics.openingSupport.active
    ? openingSupportProfile(after, color) : null;
  return {
    ...(support ? {
      openingSupportMaskBefore: beforeMetrics.openingSupport.mask,
      openingSupportMaskAfter: support.mask,
      openingSupportFacesBefore: beforeMetrics.openingSupport.faceCount,
      openingSupportFacesAfter: support.faceCount,
      openingSupportFaceDelta: support.faceCount - beforeMetrics.openingSupport.faceCount,
      openingSupportAnchorsAfter: support.anchorCount,
      openingSupportEfficientBefore: beforeMetrics.openingSupport.efficient,
      openingSupportEfficientAfter: support.efficient,
    } : {}),
    primeScoreBefore: beforeMetrics.primeScore,
    primeScoreAfter,
    primeScoreGain: primeScoreAfter - beforeMetrics.primeScore,
    primeRunBefore: beforeMetrics.primeRun,
    primeRunAfter: blockingPrimeRun(after, color),
    opponentMoveBlockBefore: beforeMetrics.opponentMoveBlock,
    opponentMoveBlockAfter,
    opponentMoveBlockGain: opponentMoveBlockAfter - beforeMetrics.opponentMoveBlock,
    latentFenceExposureBefore: beforeMetrics.latentFenceExposure,
    latentFenceExposureAfter,
    latentFenceExposureDelta: beforeMetrics.latentFenceExposure - latentFenceExposureAfter,
    prospectiveFenceExtensionBefore: beforeMetrics.prospectiveFenceExtension,
    prospectiveFenceExtensionAfter,
    prospectiveFenceExtensionDelta: beforeMetrics.prospectiveFenceExtension
      - prospectiveFenceExtensionAfter,
    primeSustainabilityBefore: beforeMetrics.primeSustainability,
    primeSustainabilityAfter,
    primeSustainabilityDelta: primeSustainabilityAfter - beforeMetrics.primeSustainability,
    primeCrunchRiskBefore: beforeMetrics.primeCrunchRisk,
    primeCrunchRiskAfter,
    primeCrunchRiskDelta: beforeMetrics.primeCrunchRisk - primeCrunchRiskAfter,
  };
}

function openingSupportAdjustment(features) {
  // A small cold-policy preference only in an unthreatened opening. It
  // cannot buy support by worsening an escape route or dismantling a lock.
  if (Number(features.trapBefore) >= 120
    || Number(features.fenceClosureBefore) !== 0
    || Number(features.latentFenceExposureBefore) >= 24
    || Number(features.prospectiveFenceExtensionBefore) >= 60
    || Number(features.opponentFenceRunBefore) >= 3) return 0;
  const score = features.openingSupportFaceDelta * 120000
    + (features.openingSupportEfficientAfter - features.openingSupportEfficientBefore) * 240000;
  if (score > 0 && (
    ['trapDelta', 'fenceClosureDelta', 'escapeGatewayDelta', 'latentFenceExposureDelta',
      'prospectiveFenceExtensionDelta'].some(key => !Number.isFinite(features[key]) || features[key] < 0)
    || Number(features.headLandingBreak) !== 0
    || Number(features.primeRunAfter) < Number(features.primeRunBefore)
    || Number(features.opponentMoveBlockGain) < 0
  )) return 0;
  return score;
}

function advancedTacticalAdjustment(state, color, candidate) {
  const tactical = candidate.tactical;
  if (!tactical) return 0;
  const opponent = opponentOf(color);
  const opponentHead = headCheckers(state, opponent);
  const opponentOutside = outsideHomeCount(state, opponent);
  const raceDebt = pipsFor(state, color) - pipsFor(state, opponent);
  const pressure = Math.min(3, 1
    + Math.max(0, raceDebt) / 90
    + Math.max(0, opponentHead - 3) / 10);
  const primeRunAfter = Math.max(0, Number(candidate.features?.primeRunAfter) || 0);
  const primeSustainabilityAfter = Math.max(
    0,
    Math.min(1, Number(candidate.features?.primeSustainabilityAfter) || 0),
  );
  const primeCrunchRiskAfter = Math.max(
    0,
    Number(candidate.features?.primeCrunchRiskAfter) || 0,
  );
  const blockingValueScale = primeRunAfter >= 4
    ? 0.14 + primeSustainabilityAfter * 0.86
    : 1;
  let score = 0;
  score += (Number(tactical.blockedProbability) || 0)
    * 95000000
    * pressure
    * blockingValueScale;
  score -= (Number(tactical.expectedOpponentPipGain) || 0) * 520000 * pressure;
  score -= (Number(tactical.expectedOpponentHeadRelease) || 0)
    * (16000000 + opponentHead * 2400000)
    * pressure;
  score -= (Number(tactical.expectedOpponentOutsideReduction) || 0)
    * (7000000 + Math.max(0, 8 - opponentOutside) * 1800000);
  score -= Math.log1p(Number(tactical.expectedReplySequences) || 0) * 1800000 * pressure;
  if (primeRunAfter >= 4) score -= primeCrunchRiskAfter * 22000000 * pressure;
  return score;
}

function prioritizeSevereReplySafety(state, color, ranked) {
  const selected = ranked[0];
  if (!selected?.tactical || ranked.length < 2 || homeReady(state, color)) return ranked;
  const selectedDescriptor = experienceDescriptor(
    state,
    color,
    selected.features,
    selected.tactical,
  );

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && candidate.tactical
    && Number(candidate.features.headGain || 0) >= Number(selected.features.headGain || 0)
    && Number(candidate.features.outsideReduction || 0)
      >= Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + 1
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0)
    && Number(candidate.features.escapeGatewayDelta || 0)
      >= Number(selected.features.escapeGatewayDelta || 0)
    && Number(candidate.features.latentFenceExposureDelta || 0)
      >= Number(selected.features.latentFenceExposureDelta || 0)
    && Number(candidate.features.resultSafetyAfter || 0)
      >= Number(selected.features.resultSafetyAfter || 0)
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && Number(experienceDescriptor(
      state,
      color,
      candidate.features,
      candidate.tactical,
    ).riskSignal || 0) <= Number(selectedDescriptor.riskSignal || 0) - 2
    && Number(experienceDescriptor(
      state,
      color,
      candidate.features,
      candidate.tactical,
    ).mistakeSeverity || 0) <= Number(selectedDescriptor.mistakeSeverity || 0) - 1.5
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0) - 5000000
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0) + 30000000
    && (
      Number(candidate.tactical.continuationWorst || 0)
        >= Number(selected.tactical.continuationWorst || 0) - 15000000
      || (
        Math.min(
          Number(candidate.tactical.worstImpact || 0),
          Number(candidate.tactical.recoveryWorst || 0),
          Number(candidate.tactical.continuationWorst || 0),
        ) >= Math.min(
          Number(selected.tactical.worstImpact || 0),
          Number(selected.tactical.recoveryWorst || 0),
          Number(selected.tactical.continuationWorst || 0),
        ) + 30000000
        && Number(candidate.tactical.continuationTailRisk || 0)
          >= Number(selected.tactical.continuationTailRisk || 0) - 30000000
      )
    )
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(right.tactical.worstImpact || 0) - Number(left.tactical.worstImpact || 0)
    || Number(right.tactical.expectedImpact || 0) - Number(left.tactical.expectedImpact || 0)
    || Number(experienceDescriptor(
      state,
      color,
      left.features,
      left.tactical,
    ).riskSignal || 0) - Number(experienceDescriptor(
      state,
      color,
      right.features,
      right.tactical,
    ).riskSignal || 0)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(ranked, alternatives[0], 'severeReplySafetyAdjustment');
}

function prioritizeCriticalClearedHeadLaggardEscape(state, color, ranked) {
  const selected = ranked[0];
  if (
    !selected?.tactical
    || homeReady(state, color)
    || headCheckers(state, color) > 0
    || headCheckers(state, opponentOf(color)) > 0
    || Number(selected.features.trapBefore || 0) < 240
    || Number(selected.features.primeRunBefore || 0) < 5
  ) {
    return ranked;
  }

  const selectedDebt = Number(selected.features.laggardDebtDelta || 0);
  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && candidate.tactical
    && Number(candidate.tactical.plies || 0) >= 4
    && Number(candidate.features.laggardDebtDelta || 0) >= Math.max(120, selectedDebt + 120)
    && Number(candidate.features.startZoneReduction || 0)
      > Number(selected.features.startZoneReduction || 0)
    && Number(candidate.features.outsidePipGain || 0)
      > Number(selected.features.outsidePipGain || 0)
    && Number(candidate.features.homeEntryMoves || 0)
      <= Number(selected.features.homeEntryMoves || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0)
    && Number(candidate.features.primeRunAfter || 0) >= 3
    && scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 12000000
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0) - 2000000
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0) + 8000000
    && Number(candidate.tactical.continuationTailRisk || 0)
      >= Number(selected.tactical.continuationTailRisk || 0)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(right.features.laggardDebtDelta || 0)
      - Number(left.features.laggardDebtDelta || 0)
    || Number(right.features.outsidePipGain || 0)
      - Number(left.features.outsidePipGain || 0)
    || Number(right.tactical.worstImpact || 0)
      - Number(left.tactical.worstImpact || 0)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(
    ranked,
    alternatives[0],
    'criticalLaggardEscapeAdjustment',
  );
}

function prioritizeTacticallyDominantHomeProgress(state, color, ranked) {
  const selected = ranked[0];
  if (
    !selected?.tactical
    || homeReady(state, color)
    || headCheckers(state, color) > 0
    || Number(selected.features.homeShuffleMoves || 0) <= 0
  ) {
    return ranked;
  }

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && candidate.tactical
    && Number(candidate.features.outsideReduction || 0)
      > Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.homeShuffleMoves || 0)
      < Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0)
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0)
    // Entering a checker can reduce the generic gateway metric even when all
    // analyzed reply branches improve, so tactical dominance is the gate here.
    && Number(candidate.features.latentFenceExposureDelta || 0)
      >= Number(selected.features.latentFenceExposureDelta || 0)
    && Number(candidate.features.resultSafetyAfter || 0)
      >= Number(selected.features.resultSafetyAfter || 0)
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0)
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0)
    && Number(candidate.tactical.continuationTailRisk || 0)
      >= Number(selected.tactical.continuationTailRisk || 0)
    && Number(candidate.tactical.continuationWorst || 0)
      >= Number(selected.tactical.continuationWorst || 0)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(right.features.outsideReduction || 0)
      - Number(left.features.outsideReduction || 0)
    || Number(right.features.outsidePipGain || 0)
      - Number(left.features.outsidePipGain || 0)
    || Number(right.tactical.continuationWorst || 0)
      - Number(left.tactical.continuationWorst || 0)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(ranked, alternatives[0], 'tacticalHomeProgressAdjustment');
}

function prioritizeTransitionBearOff(state, color, ranked) {
  if (homeReady(state, color) || outsideHomeCount(state, color) !== 1) return ranked;
  const maxEntry = Math.max(...ranked.map(
    candidate => Number(candidate.features.outsideReduction) || 0,
  ));
  if (maxEntry <= 0) return ranked;
  const entering = ranked.filter(
    candidate => Number(candidate.features.outsideReduction || 0) === maxEntry,
  );
  const maxOff = Math.max(...entering.map(candidate => Number(candidate.features.offGain) || 0));
  if (maxOff <= 0) return ranked;
  const finishing = entering.filter(candidate => (
    Number(candidate.features.offGain || 0) === maxOff
    && Number(candidate.features.homeShuffleMoves || 0) === 0
    && isSafeTransitionBearOffAlternative(state, color, candidate, ranked[0])
  ));
  if (!finishing.length) return ranked;
  finishing.sort((left, right) => Number(right.score) - Number(left.score));
  return promoteCandidate(ranked, finishing[0], 'transitionBearOffAdjustment');
}

function isSafeTransitionBearOffAlternative(state, color, candidate, selected) {
  if (candidate === selected) return true;
  if (!candidate?.tactical || !selected?.tactical) return false;
  const uncontested = isUncontestedLateRaceState(state, color, selected.features);
  const structuralTolerance = uncontested ? 0 : 2;
  const gatewayTolerance = uncontested ? 0 : 3;
  const preservesStructure = Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0) - structuralTolerance
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0) - structuralTolerance
    && Number(candidate.features.escapeGatewayDelta || 0)
      >= Number(selected.features.escapeGatewayDelta || 0) - gatewayTolerance
    && Number(candidate.features.latentFenceExposureDelta || 0)
      >= Number(selected.features.latentFenceExposureDelta || 0) - structuralTolerance
    && Number(candidate.features.prospectiveFenceExtensionDelta || 0)
      >= Number(selected.features.prospectiveFenceExtensionDelta || 0)
    && (
      !uncontested
      || Number(candidate.features.prospectiveFenceInterruptionBreak || 0)
        <= Number(selected.features.prospectiveFenceInterruptionBreak || 0)
    )
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0)
    && Number(candidate.features.primeScoreAfter || 0)
      >= Number(selected.features.primeScoreAfter || 0)
    && Number(candidate.features.opponentMoveBlockAfter || 0)
      >= Number(selected.features.opponentMoveBlockAfter || 0)
    && Number(candidate.features.routeTowerAfter || 0)
      <= Number(selected.features.routeTowerAfter || 0)
    && Number(candidate.features.resultSafetyAfter || 0)
      >= Number(selected.features.resultSafetyAfter || 0);
  if (!preservesStructure) return false;

  const continuationIsComparable = uncontested
    || Number(candidate.tactical.continuationWorst || 0)
      >= Number(selected.tactical.continuationWorst || 0) - 8000000;
  return scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 8000000
    && Number(candidate.experienceAdjustment || 0)
      >= Number(selected.experienceAdjustment || 0) - 500000
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0) - 8000000
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0) - 15000000
    && continuationIsComparable;
}

// Reserve an attack against live opponents and a way to interrupt a
// developing prime. A six with two holes is dangerous even before either
// hole has been filled. Retaining a point inside it is a defensive move.
function findFencePlans(state, color, candidates) {
  const opponent = opponentOf(color);
  if (candidates.length < 2 || homeReady(state, color)
    || offCount(state, opponent) || homeReady(state, opponent)) return [];
  const lanes = fenceLanes(state, color);
  const opening = headCheckers(state, color) && headCheckers(state, opponent);
  if (!opening && !lanes.some(lane => lane.occupied >= 4)) return [];
  const best = candidates[0];
  let attack, defense, attackValue = 0, defenseValue = 0;
  for (const candidate of candidates) {
    const f = candidate.features;
    if (f.resultSafetyAfter < best.features.resultSafetyAfter
      || f.maxRouteTowerAfter >= 7 || f.homeShuffleMoves > 0) continue;
    const run = f.primeRunAfter;
    if (opening && run >= 2 && (run > f.primeRunBefore || (run === 3 && f.primeRunBefore === 3))) {
      const value = run * run + Math.min(1, Math.max(0, f.opponentMoveBlockGain) / 100);
      if (value > attackValue) { attackValue = value; attack = candidate; }
    }
    let safety = 0;
    for (const lane of lanes) {
      if (lane.points.some(point => colorAt(candidate.after, point) === color)) {
        safety += (lane.occupied === 5 ? 16 : lane.occupied === 4 ? 4 : 1)
          * Math.min(6, lane.rear);
      }
    }
    f.fencePlanCoverage = safety;
    if (safety > defenseValue) { defenseValue = safety; defense = candidate; }
  }
  if (defense && candidates.every(c => (c.features.fencePlanCoverage ?? defenseValue) === defenseValue)) defense = null;
  if (attack) attack.features.fencePlanAttack = 1;
  if (defense) defense.features.fencePlanDefense = 1;
  const plans = [...new Set([defense, attack].filter(Boolean))];
  plans.forEach(c => { c.features.fencePlanReservation = 1; });
  return plans;
}

function prioritizeFencePlans(state, color, ranked, plans) {
  const selected = ranked[0], base = selected?.tactical;
  if (!base?.distributionComplete || selected.after.winner) return ranked;
  // Once a head is clear, the length of a weak row alone must not
  // override advancing a straggler. Concrete threats still count.
  const opening = headCheckers(state, color) > 0 && headCheckers(state, opponentOf(color)) > 0;
  // Prefer a concrete reduction in legal closures. Look one further opponent
  // turn ahead only with comparable recovery evidence and a sound lower tail.
  const safe = [...new Set([...ranked, ...plans])].filter(c => {
    const t = c.tactical;
    return c !== selected && t?.distributionComplete && t.plies === base.plies
      && (ranked.includes(c) || isAdaptiveStructuralAlternative(state, color, c, selected)
        || t.fenceClosureWeight < base.fenceClosureWeight)
      && c.features.resultSafetyAfter >= selected.features.resultSafetyAfter
      && c.features.missedKoksRescue <= selected.features.missedKoksRescue
      && t.expectedEquity >= base.expectedEquity - 0.015
      && t.lowerTailEquity >= base.lowerTailEquity - 0.025
      && t.fenceClosureWeight <= base.fenceClosureWeight;
  });
  const value = c => {
    const t = c.tactical;
    const prevented = base.fenceClosureWeight - t.fenceClosureWeight;
    const future = (base.continuationFenceWeight || 0) - (t.continuationFenceWeight || 0);
    const built = base.fenceBuildWeight - t.fenceBuildWeight;
    const run = c.features.primeRunAfter - selected.features.primeRunAfter;
    const gain = t.expectedEquity - base.expectedEquity;
    // A one-outcome difference alone is too small to overrule the escape
    // policy. Require both adverse tails and the mean to favour the block.
    if (prevented > 0 && gain >= 0.025 && future >= 0 && built >= 0
      && t.lowerTailEquity >= base.lowerTailEquity
      && t.recoveryTailRisk >= base.recoveryTailRisk
      && t.continuationTailRisk >= base.continuationTailRisk) return 1 + prevented / 36 + gain;
    if (prevented >= 2 && !isDeepFenceSafetyRegression(c, selected)) return 1 + prevented / 36;
    if (gain < 0.025 || future < -2 || built < -2 || isDeepFenceSafetyRegression(c, selected)) return 0;
    if (prevented > 0 || future >= 4 || built >= 4 || (opening && run > 0 && c.features.primeRunAfter >= 3)
      || (c.features.fencePlanCoverage > selected.features.fencePlanCoverage)) return gain;
    return 0;
  };
  const alternative = safe.sort((a, b) => value(b) - value(a))[0];
  return alternative && value(alternative) > 0
    ? promoteCandidate(ranked, alternative, 'fencePlanPriorityAdjustment') : ranked;
}

function criticalFenceGatewayPoints(state, color) {
  const path = pathFor(color);
  const opponent = opponentOf(color);
  const gateways = new Set();
  for (let start = 1; start <= path.length - 6; start += 1) {
    if (!path.slice(0, start).some(point => colorAt(state, point) === color)) continue;
    const window = path.slice(start, start + 6);
    const ownPoints = window.filter(point => colorAt(state, point) === color);
    const opponentPoints = window.filter(point => colorAt(state, point) === opponent);
    if (ownPoints.length === 1 && opponentPoints.length === 5) gateways.add(ownPoints[0]);
  }
  return [...gateways];
}

function prioritizeAvailableHomeEntry(state, color, ranked) {
  const selected = ranked[0];
  if (!hasHomeEntryPriorityContext(state, color, selected)) return ranked;

  const selectedEntry = Number(selected.features.outsideReduction) || 0;
  const entering = ranked.filter(candidate => (
    Number(candidate.features.outsideReduction) > selectedEntry
    && isSafeHomeEntryAlternative(state, color, candidate, selected)
  ));
  if (!entering.length) return ranked;

  // With a clear head and no severe trap, shuffling inside the home board only
  // delays home readiness when the same roll can bring another checker home.
  const maxEntry = Math.max(...entering.map(
    candidate => Number(candidate.features.outsideReduction) || 0,
  ));
  const promoted = entering.filter(
    candidate => Number(candidate.features.outsideReduction) === maxEntry,
  );
  const promotedSet = new Set(promoted);
  promoted.forEach((candidate) => {
    const adjustment = Math.max(0, Number(selected.score) - Number(candidate.score) + 1);
    candidate.features.homeEntryPriorityAdjustment = adjustment;
    candidate.features.policyPromotionAdjustment = (
      Number(candidate.features.policyPromotionAdjustment || 0) + adjustment
    );
    candidate.score += adjustment;
  });
  return [...promoted, ...ranked.filter(candidate => !promotedSet.has(candidate))];
}

function prioritizeRouteContinuity(state, color, ranked) {
  const selected = ranked[0];
  if (!hasRouteContinuityPriorityContext(state, color, selected)) return ranked;

  const selectedEntry = Number(selected.features.outsideReduction) || 0;
  const selectedProgress = Number(selected.features.outsidePipGain) || 0;
  const selectedDebt = Number(selected.features.laggardDebtDelta) || 0;
  const continuing = ranked.filter(candidate => (
    candidate !== selected
    && Number(candidate.features.homeShuffleMoves || 0)
      < Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.outsideReduction || 0) >= selectedEntry
    && Number(candidate.features.outsidePipGain || 0) > selectedProgress
    && (
      Number(candidate.features.laggardDebtDelta || 0) >= selectedDebt
      || Number(candidate.features.startZoneReduction || 0)
        > Number(selected.features.startZoneReduction || 0)
    )
    && isSafeRouteContinuityAlternative(candidate, selected)
  ));
  if (!continuing.length) return ranked;

  continuing.sort((left, right) => (
    Number(right.features.outsideReduction || 0) - Number(left.features.outsideReduction || 0)
    || Number(right.features.outsidePipGain || 0) - Number(left.features.outsidePipGain || 0)
    || Number(right.features.laggardDebtDelta || 0) - Number(left.features.laggardDebtDelta || 0)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(ranked, continuing[0], 'routeContinuityAdjustment');
}

function prioritizeSafeEarlyDevelopment(state, color, ranked) {
  const selected = ranked[0];
  const headRemaining = headCheckers(state, color);
  if (
    !selected
    || homeReady(state, color)
    || headRemaining < 4
    || opponentTrapRisk(state, color) >= 120
    || Number(selected.features.homeEntryMoves || 0) <= 0
  ) {
    return ranked;
  }

  const selectedHeadGain = Number(selected.features.headGain) || 0;
  const selectedProgress = Number(selected.features.outsidePipGain) || 0;
  const selectedEntry = Number(selected.features.homeEntryMoves) || 0;
  const selectedTower = Number(selected.features.maxRouteTowerAfter) || 0;
  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && Number(candidate.features.headGain || 0) >= selectedHeadGain
    && Number(candidate.features.homeEntryMoves || 0) < selectedEntry
    && Number(candidate.features.outsidePipGain || 0) >= selectedProgress
    && Number(candidate.features.maxRouteTowerAfter || 0) < selectedTower
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && isSaferEarlyAlternative(candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(left.features.homeEntryMoves || 0) - Number(right.features.homeEntryMoves || 0)
    || Number(left.features.maxRouteTowerAfter || 0) - Number(right.features.maxRouteTowerAfter || 0)
    || Number(right.tactical.worstImpact) - Number(left.tactical.worstImpact)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(ranked, alternatives[0], 'earlyDevelopmentAdjustment');
}

function isSaferEarlyAlternative(candidate, selected) {
  if (!candidate.tactical || !selected.tactical) return false;
  const completeTacticalDominance = Number(candidate.tactical.plies || 0) >= 4
    && Number(candidate.tactical.plies || 0) === Number(selected.tactical.plies || 0)
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0)
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0)
    && Number(candidate.tactical.recoveryTailRisk || 0)
      + Number(candidate.tactical.continuationTailRisk || 0)
      >= Number(selected.tactical.recoveryTailRisk || 0)
        + Number(selected.tactical.continuationTailRisk || 0)
    && Number(candidate.tactical.recoveryWorst || 0)
      + Number(candidate.tactical.continuationWorst || 0)
      >= Number(selected.tactical.recoveryWorst || 0)
        + Number(selected.tactical.continuationWorst || 0);
  return (
    scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 25000000
    || completeTacticalDominance
  )
    && Number(candidate.experienceAdjustment || 0) >= (
      Number(selected.experienceAdjustment || 0) - 500000
    )
    && Number(candidate.features.trapDelta || 0) >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0) >= Number(selected.features.fenceClosureDelta || 0)
    && Number(candidate.features.escapeGatewayDelta || 0) >= Number(selected.features.escapeGatewayDelta || 0)
    && Number(candidate.tactical.expectedImpact) >= Number(selected.tactical.expectedImpact)
    && Number(candidate.tactical.worstImpact) >= Number(selected.tactical.worstImpact);
}

function prioritizePreHomeDevelopment(state, color, ranked) {
  const selected = ranked[0];
  if (
    !selected
    || homeReady(state, color)
    || headCheckers(state, color) <= 0
    || opponentTrapRisk(state, color) >= 120
    || Number(selected.features.homeShuffleMoves || 0) <= 0
  ) {
    return ranked;
  }

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && Number(candidate.features.homeShuffleMoves || 0)
      < Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.headGain || 0) >= Number(selected.features.headGain || 0)
    && Number(candidate.features.outsideReduction || 0)
      >= Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.outsidePipGain || 0)
      > Number(selected.features.outsidePipGain || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0)
    && isComparablePreHomeAlternative(candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(left.features.homeShuffleMoves || 0) - Number(right.features.homeShuffleMoves || 0)
    || Number(right.features.outsidePipGain || 0) - Number(left.features.outsidePipGain || 0)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(ranked, alternatives[0], 'preHomeDevelopmentAdjustment');
}

function isComparablePreHomeAlternative(candidate, selected) {
  if (!candidate.tactical || !selected.tactical) return false;
  return scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 12000000
    && Number(candidate.experienceAdjustment || 0) >= (
      Number(selected.experienceAdjustment || 0) - 500000
    )
    && Number(candidate.features.trapDelta || 0) >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0) >= Number(selected.features.fenceClosureDelta || 0)
    && Number(candidate.features.escapeGatewayDelta || 0) >= (
      Number(selected.features.escapeGatewayDelta || 0) - 3
    )
    && Number(candidate.tactical.expectedImpact) >= (
      Number(selected.tactical.expectedImpact) - 3000000
    )
    && Number(candidate.tactical.worstImpact) >= (
      Number(selected.tactical.worstImpact) - 7000000
    );
}

function prioritizeRouteDistribution(state, color, ranked) {
  const selected = ranked[0];
  if (
    !selected
    || homeReady(state, color)
    || headCheckers(state, color) > 0
    || outsideHomeCount(state, color) > 9
    || opponentTrapRisk(state, color) >= 120
  ) {
    return ranked;
  }

  const selectedTower = Number(selected.features.maxRouteTowerAfter) || 0;
  if (selectedTower < 6) return ranked;
  const selectedEntry = Number(selected.features.outsideReduction) || 0;
  const selectedProgress = Number(selected.features.outsidePipGain) || 0;
  const alternatives = ranked.filter(candidate => {
    if (candidate === selected) return false;
    const candidateEntry = Number(candidate.features.outsideReduction) || 0;
    const candidateProgress = Number(candidate.features.outsidePipGain) || 0;
    const keepsRouteTempo = selectedTower >= 7
      ? candidateEntry >= selectedEntry - 1 && candidateProgress >= selectedProgress
      : candidateEntry >= selectedEntry && candidateProgress >= selectedProgress;
    return keepsRouteTempo
      && Number(candidate.features.maxRouteTowerAfter || 0) < selectedTower
      && isSafeRouteAlternative(candidate, selected, 4000000, 750000, 250000);
  });
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(left.features.maxRouteTowerAfter || 0) - Number(right.features.maxRouteTowerAfter || 0)
    || Number(right.features.outsideReduction || 0) - Number(left.features.outsideReduction || 0)
    || Number(right.features.outsidePipGain || 0) - Number(left.features.outsidePipGain || 0)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(ranked, alternatives[0], 'routeDistributionAdjustment');
}

export function prioritizeLatentTrapDistribution(state, color, ranked) {
  const selected = ranked[0];
  if (
    !selected
    || homeReady(state, color)
    || headCheckers(state, color) < 4
    || Number(selected.features.opponentFenceRunBefore || 0) < 3
    || Number(selected.features.trapBefore || 0) < 120
    || Number(selected.features.maxRouteTowerAfter || 0) < 5
    || Number(selected.features.primeScoreGain || 0) > 0
    || Number(selected.features.opponentMoveBlockGain || 0) > 0
  ) {
    return ranked;
  }

  const selectedTower = Number(selected.features.maxRouteTowerAfter) || 0;
  const selectedDistribution = Number(selected.features.distributionDelta) || 0;
  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && candidate.tactical
    && selected.tactical
    && scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 240000000
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0) - 30000000
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0) - 65000000
    && Number(candidate.features.maxRouteTowerAfter || 0) < selectedTower
    && Number(candidate.features.distributionDelta || 0) > selectedDistribution
    && Number(candidate.features.headGain || 0) >= Number(selected.features.headGain || 0)
    && Number(candidate.features.outsideReduction || 0)
      >= Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.outsidePipGain || 0)
      >= Number(selected.features.outsidePipGain || 0)
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.outsideDevelopmentMoves || 0)
      >= Number(selected.features.outsideDevelopmentMoves || 0)
    && Number(candidate.features.headLandingBreak || 0)
      <= Number(selected.features.headLandingBreak || 0) + 24
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0) - 10
    && Number(candidate.features.escapeGatewayDelta || 0)
      >= Number(selected.features.escapeGatewayDelta || 0) - 40
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(left.features.maxRouteTowerAfter || 0)
      - Number(right.features.maxRouteTowerAfter || 0)
    || Number(right.features.distributionDelta || 0)
      - Number(left.features.distributionDelta || 0)
    || Number(right.tactical?.worstImpact || 0)
      - Number(left.tactical?.worstImpact || 0)
    || Number(right.score) - Number(left.score)
  ));
  return promoteCandidate(ranked, alternatives[0], 'latentTrapDistributionAdjustment');
}

function isSafeRouteAlternative(
  candidate,
  selected,
  scoreTolerance,
  expectedReplyTolerance,
  worstReplyTolerance,
) {
  if (!candidate.tactical || !selected.tactical) return false;
  return scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - scoreTolerance
    && Number(candidate.experienceAdjustment || 0) >= (
      Number(selected.experienceAdjustment || 0) - 500000
    )
    && Number(candidate.features.trapDelta || 0) >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0) >= Number(selected.features.fenceClosureDelta || 0)
    && Number(candidate.features.escapeGatewayDelta || 0) >= Number(selected.features.escapeGatewayDelta || 0)
    && Number(candidate.tactical.expectedImpact) >= (
      Number(selected.tactical.expectedImpact) - expectedReplyTolerance
    )
    && Number(candidate.tactical.worstImpact) >= (
      Number(selected.tactical.worstImpact) - worstReplyTolerance
    );
}

function promoteCandidate(ranked, promoted, adjustmentKey) {
  const selected = ranked[0];
  const adjustment = Math.max(0, Number(selected.score) - Number(promoted.score) + 1);
  promoted.features[adjustmentKey] = adjustment;
  promoted.features.policyPromotionAdjustment = (
    Number(promoted.features.policyPromotionAdjustment || 0) + adjustment
  );
  promoted.score += adjustment;
  return [promoted, ...ranked.filter(candidate => candidate !== promoted)];
}

function isSafeHomeEntryAlternative(state, color, candidate, selected) {
  if (
    !isPlausibleHomeEntryAlternative(state, color, candidate, selected)
    || !candidate.tactical
    || !selected.tactical
  ) {
    return false;
  }
  const opponentHomeReadyRace = isOpponentHomeReadyRaceState(state, color);
  const replyTolerance = (
    opponentHomeReadyRace
    || isForcedLateHomeEntryContext(state, color, selected)
    || isDirectLateHomeEntryReplacement(state, color, candidate, selected)
  )
    ? opponentHomeReadyRace ? 12000000 : 8000000
    : 250000;
  const replyEnvelope = Number(candidate.tactical.expectedImpact) >= (
    Number(selected.tactical.expectedImpact) - replyTolerance
  )
    && Number(candidate.tactical.worstImpact) >= (
      Number(selected.tactical.worstImpact) - replyTolerance
    );
  if (!replyEnvelope) return false;

  const needsLateRaceProof = opponentHomeReadyRace
    || isUncontestedPreHomeStaging(state, color, selected)
    || isUncontestedLateRaceState(state, color, selected.features);
  if (!needsLateRaceProof) return true;
  if (!hasBoundedFourPlyTactical(candidate) || !hasBoundedFourPlyTactical(selected)) {
    return false;
  }

  if (opponentHomeReadyRace) {
    // A single recovery-tail proxy may dislike the temporary stack at the
    // home entrance. Require the complete recovery expectation/worst case and
    // every continuation measure to corroborate the entry instead of letting
    // that one proxy preserve obsolete defensive structure.
    return Number(candidate.tactical.recoveryExpected || 0)
        >= Number(selected.tactical.recoveryExpected || 0)
      && Number(candidate.tactical.recoveryWorst || 0)
        >= Number(selected.tactical.recoveryWorst || 0) - 2000000
      && Number(candidate.tactical.recoveryTailRisk || 0)
        >= Number(selected.tactical.recoveryTailRisk || 0) - 15000000
      && Number(candidate.tactical.continuationExpected || 0)
        >= Number(selected.tactical.continuationExpected || 0) - 4000000
      && Number(candidate.tactical.continuationWorst || 0)
        >= Number(selected.tactical.continuationWorst || 0) - 4000000
      && Number(candidate.tactical.continuationTailRisk || 0)
        >= Number(selected.tactical.continuationTailRisk || 0) - 4000000;
  }

  // Entering a checker may make the immediate recovery estimate slightly
  // worse, but a clear-race override must remain corroborated by every deep
  // distribution.
  return Number(candidate.tactical.recoveryExpected || 0)
      >= Number(selected.tactical.recoveryExpected || 0) - 10000000
    && Number(candidate.tactical.recoveryWorst || 0)
      >= Number(selected.tactical.recoveryWorst || 0) - 8000000
    && Number(candidate.tactical.recoveryTailRisk || 0)
      >= Number(selected.tactical.recoveryTailRisk || 0) - 10000000
    && Number(candidate.tactical.continuationExpected || 0)
      >= Number(selected.tactical.continuationExpected || 0) - 2000000
    && Number(candidate.tactical.continuationWorst || 0)
      >= Number(selected.tactical.continuationWorst || 0) - 2000000
    && Number(candidate.tactical.continuationTailRisk || 0)
      >= Number(selected.tactical.continuationTailRisk || 0) - 2000000;
}

function structuralIntegrityDeltas(candidate, selected) {
  const features = candidate?.features || {};
  const baseline = selected?.features || {};
  return {
    latentRelief: Number(features.latentFenceExposureDelta || 0)
      - Number(baseline.latentFenceExposureDelta || 0),
    prospectiveRelief: Number(features.prospectiveFenceExtensionDelta || 0)
      - Number(baseline.prospectiveFenceExtensionDelta || 0),
    interruptionRelief: Number(baseline.prospectiveFenceInterruptionBreak || 0)
      - Number(features.prospectiveFenceInterruptionBreak || 0),
    trapRelief: Number(features.trapDelta || 0) - Number(baseline.trapDelta || 0),
    fenceRelief: Number(features.fenceClosureDelta || 0)
      - Number(baseline.fenceClosureDelta || 0),
    gatewayRelief: Number(features.escapeGatewayDelta || 0)
      - Number(baseline.escapeGatewayDelta || 0),
    primeRunRelief: Number(features.primeRunAfter || 0)
      - Number(baseline.primeRunAfter || 0),
    primeScoreRelief: Number(features.primeScoreAfter || 0)
      - Number(baseline.primeScoreAfter || 0),
    blockRelief: Number(features.opponentMoveBlockAfter || 0)
      - Number(baseline.opponentMoveBlockAfter || 0),
  };
}

function structuralIntegrityProofType(candidate, selected) {
  if (!candidate || !selected || candidate === selected) return null;
  const features = candidate.features || {};
  const baseline = selected.features || {};
  const delta = structuralIntegrityDeltas(candidate, selected);
  const latentBefore = Number(baseline.latentFenceExposureBefore || 0);
  const selectedLatentAfter = Number(baseline.latentFenceExposureAfter || 0);
  const candidateLatentAfter = Number(features.latentFenceExposureAfter || 0);
  const selectedBreak = Number(baseline.prospectiveFenceInterruptionBreak || 0);
  const candidateBreak = Number(features.prospectiveFenceInterruptionBreak || 0);
  const selectedProspectiveAfter = Number(baseline.prospectiveFenceExtensionAfter || 0);
  const prospectiveBefore = Number(baseline.prospectiveFenceExtensionBefore || 0);
  const candidateProspectiveAfter = Number(features.prospectiveFenceExtensionAfter || 0);
  const opponentFenceRun = Number(baseline.opponentFenceRunBefore || 0);
  const primeRunBefore = Number(baseline.primeRunBefore || 0);
  const selectedRunAfter = Number(baseline.primeRunAfter || 0);
  const candidateRunAfter = Number(features.primeRunAfter || 0);

  const preventsNewLatentFence = opponentFenceRun >= 4
    && latentBefore >= 24
    && selectedLatentAfter >= latentBefore + 80
    && candidateLatentAfter <= latentBefore + 5
    && delta.latentRelief >= 80
    && delta.trapRelief >= 0
    && delta.gatewayRelief >= 0
    && delta.blockRelief >= 40
    && Number(features.resultSafetyAfter || 0)
      >= Number(baseline.resultSafetyAfter || 0);
  if (preventsNewLatentFence) return 'prevents-new-latent-fence';

  const escapesLatentFence = opponentFenceRun >= 4
    && latentBefore >= 24
    && selectedLatentAfter >= 24
    && candidateLatentAfter <= Math.max(5, selectedLatentAfter * 0.35)
    && delta.latentRelief >= 20
    && delta.trapRelief >= 0
    && delta.gatewayRelief >= -2;
  if (escapesLatentFence) return 'latent-fence-escape';

  const preservesFenceInterruption = opponentFenceRun >= 4
    && selectedBreak >= 60
    && candidateBreak <= Math.max(5, selectedBreak - 60)
    && candidateProspectiveAfter <= selectedProspectiveAfter - 40
    && delta.gatewayRelief >= 0;
  if (preservesFenceInterruption) return 'fence-interruption';

  const preservesActivePrime = primeRunBefore >= 5
    && selectedRunAfter <= primeRunBefore - 2
    && candidateRunAfter >= Math.max(4, primeRunBefore - 1)
    && prospectiveBefore >= 40
    && delta.blockRelief >= 40;
  if (preservesActivePrime) return 'active-prime';
  return null;
}

function structuralIntegrityUtility(candidate, selected) {
  const delta = structuralIntegrityDeltas(candidate, selected);
  return delta.latentRelief * 10
    + delta.prospectiveRelief * 5
    + delta.interruptionRelief * 8
    + delta.trapRelief * 6
    + delta.fenceRelief * 2
    + delta.gatewayRelief * 8
    + delta.primeRunRelief * 180
    + delta.primeScoreRelief * 0.7
    + delta.blockRelief * 2;
}

function structuralIntegrityReservationBaseline(state, color, ranked) {
  const outside = outsideHomeCount(state, color);
  const trapPressure = opponentTrapRisk(state, color);
  const maxEntry = Math.max(...ranked.map(
    candidate => Number(candidate.features.outsideReduction) || 0,
  ));
  const fenceRun = Math.max(...ranked.map(
    candidate => Number(candidate.features.opponentFenceRunBefore) || 0,
  ));
  const nonSevereTowerCandidates = fenceRun >= 5
    ? ranked.filter(candidate => Number(candidate.features.maxRouteTowerAfter) < 7)
    : [];
  const hasSevereTowerCandidate = ranked.some(
    candidate => Number(candidate.features.maxRouteTowerAfter) >= 7,
  );
  let eligible = hasSevereTowerCandidate && nonSevereTowerCandidates.length
    ? nonSevereTowerCandidates
    : trapPressure > 850 && outside <= 8 && maxEntry > 0 && fenceRun < 4
      ? ranked.filter(candidate => Number(candidate.features.outsideReduction) === maxEntry)
      : ranked;

  const maxHeadRelease = Math.max(...eligible.map(
    candidate => Number(candidate.features.headGain) || 0,
  ));
  const headReleaseIsCritical = maxHeadRelease > 0 && (
    headCheckers(state, color) <= 2
    || headCheckers(state, color) >= 7
    || trapPressure >= 600
    || fenceRun >= 4
    || offCount(state, opponentOf(color)) > 0
  );
  if (headReleaseIsCritical) {
    eligible = eligible.filter(
      candidate => Number(candidate.features.headGain || 0) === maxHeadRelease,
    );
  }
  if (fenceRun >= 5) {
    const gateways = criticalFenceGatewayPoints(state, color);
    if (gateways.length) {
      const preserving = eligible.filter(candidate => gateways.every(
        point => colorAt(candidate.after, point) === color,
      ));
      if (preserving.length) eligible = preserving;
    }
    const maxSafeEntry = Math.max(...eligible.map(
      candidate => Number(candidate.features.outsideReduction) || 0,
    ));
    if (maxSafeEntry > 0) {
      eligible = eligible.filter(
        candidate => Number(candidate.features.outsideReduction) === maxSafeEntry,
      );
    }
  }
  return eligible[0] || ranked[0];
}

function isPlausibleOrdinaryLastHeadPrimeDefense(state, color, candidate, selected) {
  const headRemaining = headCheckers(state, color);
  const features = candidate?.features;
  const baseline = selected?.features;
  if (
    !features
    || !baseline
    || headRemaining < 1
    || headRemaining > 2
    || offCount(state, opponentOf(color)) > 0
    || opponentTrapRisk(state, color) >= 600
  ) {
    return false;
  }
  const nativeMetrics = [
    'trapBefore', 'opponentFenceRunBefore', 'headGain', 'primeRunBefore',
    'primeRunAfter', 'opponentMoveBlockAfter', 'resultSafetyAfter',
    'maxRouteTowerAfter', 'headLandingBreak', 'prospectiveFenceInterruptionBreak',
    'trapDelta', 'fenceClosureDelta', 'escapeGatewayDelta', 'outsideReduction',
    'homeEntryMoves', 'outsidePipGain', 'startZoneReduction', 'homeShuffleMoves',
  ];
  if (!nativeMetrics.every(key => (
    Number.isFinite(features[key]) && Number.isFinite(baseline[key])
  ))) {
    return false;
  }
  // A normal final head checker is a development priority, not proof that a
  // real five-point blockade should be discarded without analyzing a defender.
  // These limits only buy one search slot. Emergency head/trap gates and every
  // final promotion / dynamic safety envelope are deliberately unchanged.
  return Math.max(features.trapBefore, baseline.trapBefore) < 600
    && Math.max(features.opponentFenceRunBefore, baseline.opponentFenceRunBefore) < 4
    && baseline.headGain > 0
    && features.headGain === baseline.headGain - 1
    && baseline.primeRunBefore >= 5
    && baseline.primeRunAfter <= baseline.primeRunBefore - 2
    && features.primeRunAfter >= baseline.primeRunBefore
    && features.opponentMoveBlockAfter >= baseline.opponentMoveBlockAfter + 40
    && features.resultSafetyAfter >= baseline.resultSafetyAfter
    && features.maxRouteTowerAfter <= baseline.maxRouteTowerAfter
    && features.headLandingBreak <= baseline.headLandingBreak
    && features.prospectiveFenceInterruptionBreak <= baseline.prospectiveFenceInterruptionBreak
    && features.trapDelta >= baseline.trapDelta
    && features.fenceClosureDelta >= baseline.fenceClosureDelta
    && features.escapeGatewayDelta >= baseline.escapeGatewayDelta - 1
    && features.outsideReduction >= baseline.outsideReduction
    && features.homeEntryMoves >= baseline.homeEntryMoves
    && features.outsidePipGain >= baseline.outsidePipGain
    && features.startZoneReduction >= baseline.startZoneReduction
    && features.homeShuffleMoves <= baseline.homeShuffleMoves;
}

export function reserveStructuralIntegrityForTacticalAnalysis(
  state,
  color,
  ranked,
  limit = MAX_TACTICAL_CANDIDATES,
) {
  // This function is called both before and during tactical selection. A
  // reservation from the first pass must not survive when the second pass has
  // a different leader or a reduced candidate set.
  ranked.forEach((candidate) => {
    if (candidate?.features) {
      delete candidate.features.structuralIntegrityTacticalReservation;
    }
  });
  const selected = structuralIntegrityReservationBaseline(state, color, ranked);
  if (!selected || homeReady(state, color) || ranked.length < 2) return ranked;
  const alternatives = ranked.filter((candidate) => {
    const proofType = structuralIntegrityProofType(candidate, selected);
    return proofType
      && (
        structuralProgressIsBounded(candidate, selected, proofType)
        || (
          proofType === 'active-prime'
          && isPlausibleOrdinaryLastHeadPrimeDefense(state, color, candidate, selected)
        )
      );
  });
  if (!alternatives.length) return ranked;
  alternatives.sort((left, right) => (
    structuralIntegrityUtility(right, selected)
      - structuralIntegrityUtility(left, selected)
    || scoreWithoutExperience(right) - scoreWithoutExperience(left)
    || (
      candidatePositionKey(left) < candidatePositionKey(right) ? -1
        : candidatePositionKey(left) > candidatePositionKey(right) ? 1 : 0
    )
  ));
  alternatives[0].features.structuralIntegrityTacticalReservation = 1;
  return reorderTacticalReservations(
    ranked,
    Math.max(2, Number(limit) || MAX_TACTICAL_CANDIDATES),
  );
}

export function reserveHomeEntryForTacticalAnalysis(
  state,
  color,
  ranked,
  limit = MAX_TACTICAL_CANDIDATES,
) {
  const selected = ranked[0];
  const slotCount = Math.max(2, Number(limit) || MAX_TACTICAL_CANDIDATES);
  if (
    !hasHomeEntryPriorityContext(state, color, selected)
  ) {
    return ranked;
  }

  const selectedEntry = Number(selected.features.outsideReduction) || 0;
  const entering = ranked.filter(candidate => (
    Number(candidate.features.outsideReduction) > selectedEntry
    && isPlausibleHomeEntryAlternative(state, color, candidate, selected)
  ));
  if (!entering.length) return ranked;

  const maxEntry = Math.max(...entering.map(
    candidate => Number(candidate.features.outsideReduction) || 0,
  ));
  const reserved = entering.find(
    candidate => Number(candidate.features.outsideReduction) === maxEntry,
  );
  reserved.features.homeEntryTacticalReservation = 1;
  const reservedIndex = ranked.indexOf(reserved);
  if (reservedIndex < slotCount) return ranked;

  const leading = ranked.slice(0, slotCount - 1);
  const leadingSet = new Set(leading);
  return [
    ...leading,
    reserved,
    ...ranked.filter(candidate => candidate !== reserved && !leadingSet.has(candidate)),
  ];
}

export function reserveRouteContinuityForTacticalAnalysis(
  state,
  color,
  ranked,
  limit = MAX_TACTICAL_CANDIDATES,
) {
  const selected = ranked[0];
  const slotCount = Math.max(2, Number(limit) || MAX_TACTICAL_CANDIDATES);
  if (
    !hasRouteContinuityPriorityContext(state, color, selected)
  ) {
    return ranked;
  }

  const selectedEntry = Number(selected.features.outsideReduction) || 0;
  const selectedProgress = Number(selected.features.outsidePipGain) || 0;
  const selectedDebt = Number(selected.features.laggardDebtDelta) || 0;
  const continuing = ranked.filter(candidate => (
    candidate !== selected
    && Number(candidate.features.homeShuffleMoves || 0)
      < Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.outsideReduction || 0) >= selectedEntry
    && Number(candidate.features.outsidePipGain || 0) > selectedProgress
    && (
      Number(candidate.features.laggardDebtDelta || 0) >= selectedDebt
      || Number(candidate.features.startZoneReduction || 0)
        > Number(selected.features.startZoneReduction || 0)
    )
    && isPlausibleRouteContinuityAlternative(candidate, selected)
  ));
  if (!continuing.length) return ranked;

  continuing.sort((left, right) => (
    Number(right.score) - Number(left.score)
    || Number(right.features.startZoneReduction || 0)
      - Number(left.features.startZoneReduction || 0)
    || Number(right.features.outsideReduction || 0)
      - Number(left.features.outsideReduction || 0)
    || Number(right.features.outsidePipGain || 0)
      - Number(left.features.outsidePipGain || 0)
  ));
  continuing[0].features.routeContinuityTacticalReservation = 1;
  // A score-best partial improvement can still contain a home shuffle. Keep
  // it as the policy reference, but also cover one distinct plausible board
  // with minimum shuffling / maximum outside progress before ordinary beam
  // slots. This reserves analysis only; neither score nor safety is changed.
  const scoreBest = continuing[0];
  const progressReference = [...continuing].sort((left, right) => (
    Number(left.features.homeShuffleMoves || 0)
      - Number(right.features.homeShuffleMoves || 0)
    || Number(right.features.outsidePipGain || 0)
      - Number(left.features.outsidePipGain || 0)
    || scoreWithoutExperience(right) - scoreWithoutExperience(left)
  ))[0];
  if (
    progressReference
    && candidatePositionKey(progressReference) !== candidatePositionKey(scoreBest)
    && (
      Number(progressReference.features.homeShuffleMoves || 0)
        < Number(scoreBest.features.homeShuffleMoves || 0)
      || Number(progressReference.features.outsidePipGain || 0)
        > Number(scoreBest.features.outsidePipGain || 0)
    )
  ) {
    progressReference.features.routeContinuityTacticalReservation = 1;
  }
  return reorderTacticalReservations(ranked, slotCount);
}

export function reserveDevelopingFenceEscapeForTacticalAnalysis(
  state,
  color,
  ranked,
  limit = MAX_TACTICAL_CANDIDATES,
) {
  const selected = ranked[0];
  const slotCount = Math.max(2, Number(limit) || MAX_TACTICAL_CANDIDATES);
  const fenceRun = Number(selected?.features.opponentFenceRunBefore) || 0;
  const hasLatentRearEscape = Boolean(selected) && ranked.some(candidate => (
    candidate !== selected
    && Number(candidate.features.startZoneReduction || 0)
      > Number(selected.features.startZoneReduction || 0)
    && Number(candidate.features.latentFenceExposureDelta || 0)
      > Number(selected.features.latentFenceExposureDelta || 0)
  ));
  const hasContestedHeadExit = Boolean(selected) && ranked.some(candidate => (
    candidate !== selected
    && isPlausibleContestedOpponentHeadExit(state, color, candidate, selected)
  ));
  if (
    !selected
    || homeReady(state, color)
    || (fenceRun < 2 && !hasLatentRearEscape && !hasContestedHeadExit)
  ) {
    return ranked;
  }

  const selectedUtility = fenceEscapeUtility(selected);
  const frontier = Array.from(new Set([
    ...safetyFenceCandidatePool(ranked, selected),
    ...ranked.filter(candidate => isPlausibleContestedOpponentHeadExit(
      state,
      color,
      candidate,
      selected,
    )),
    ...ranked.filter(candidate => isPlausibleImminentHeadFenceAnchor(
      state,
      color,
      candidate,
      selected,
    )),
  ])).filter((candidate) => {
    const contestedHeadExit = isPlausibleContestedOpponentHeadExit(
      state,
      color,
      candidate,
      selected,
    );
    return candidate !== selected
      && (contestedHeadExit || fenceEscapeUtility(candidate) > selectedUtility + 1)
      && Number(candidate.features.maxRouteTowerAfter || 0)
        <= Number(selected.features.maxRouteTowerAfter || 0) + 1
      && Number(candidate.features.homeShuffleMoves || 0)
        <= Number(selected.features.homeShuffleMoves || 0)
      && (
        contestedHeadExit
        || (
          scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 260000000
          && Number(candidate.features.primeRunAfter || 0)
            >= Number(selected.features.primeRunAfter || 0)
        )
        || isPlausibleCriticalHeadFenceEscape(state, color, candidate, selected)
        || isPlausibleLatentRearFenceEscape(candidate, selected)
      );
  });
  if (!frontier.length) return ranked;

  frontier.sort((left, right) => (
    Number(isPlausibleContestedOpponentHeadExit(state, color, right, selected))
      - Number(isPlausibleContestedOpponentHeadExit(state, color, left, selected))
    || Number(isPlausibleImminentHeadFenceAnchor(state, color, right, selected))
      - Number(isPlausibleImminentHeadFenceAnchor(state, color, left, selected))
    || Number(isPlausibleLatentRearFenceEscape(right, selected))
      - Number(isPlausibleLatentRearFenceEscape(left, selected))
    || fenceEscapeUtility(right) - fenceEscapeUtility(left)
    || Number(right.features.fenceClosureDelta || 0)
      - Number(left.features.fenceClosureDelta || 0)
    || Number(right.score) - Number(left.score)
  ));
  frontier[0].features.fenceEscapeTacticalReservation = 1;
  if (isPlausibleContestedOpponentHeadExit(state, color, frontier[0], selected)) {
    frontier[0].features.contestedHeadExitTacticalReservation = 1;
  }
  if (ranked.length <= slotCount) return ranked;
  return reorderTacticalReservations(ranked, slotCount);
}

function reserveThreatenedStartZoneEscapeForTacticalAnalysis(
  state,
  color,
  ranked,
  limit = MAX_TACTICAL_CANDIDATES,
) {
  const selected = ranked[0];
  if (
    !selected
    || ranked.length < 2
    || offCount(state, color) > 0
    || startZoneCount(state, color) === 0
    || homeReady(state, color)
    || Number(selected.features.opponentFenceRunBefore || 0) < 3
    || Number(selected.features.latentFenceExposureBefore || 0) < 100
  ) return ranked;

  // During D3FM-HS3D the live beam contained legal rear exits, but the
  // static fence score removed every one before even a two-ply reply check.
  // Reserve one plausible exit for analysis, not for automatic promotion:
  // vacating an anchor can be worse than keeping it, and a later Koks result
  // alone cannot establish which earlier move was correct.
  const selectedExit = Number(selected.features.startZoneReduction || 0);
  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && Number(candidate.features.startZoneReduction || 0) > selectedExit
    && Number(candidate.features.headGain || 0)
      >= Number(selected.features.headGain || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + 1
    && scoreWithoutExperience(candidate)
      >= scoreWithoutExperience(selected) - 1000000000
  ));
  if (!alternatives.length) return ranked;
  alternatives.sort((left, right) => (
    Number(right.features.startZoneReduction || 0)
      - Number(left.features.startZoneReduction || 0)
    || scoreWithoutExperience(right) - scoreWithoutExperience(left)
  ));
  alternatives[0].features.startZoneEscapeTacticalReservation = 1;
  return reorderTacticalReservations(
    ranked,
    Math.max(2, Number(limit) || MAX_TACTICAL_CANDIDATES),
  );
}

export function reservePrimeSustainabilityForTacticalAnalysis(
  state,
  color,
  ranked,
  limit = MAX_TACTICAL_CANDIDATES,
) {
  const selected = ranked[0];
  const slotCount = Math.max(2, Number(limit) || MAX_TACTICAL_CANDIDATES);
  const selectedRun = Number(selected?.features?.primeRunAfter) || 0;
  const selectedRisk = Number(selected?.features?.primeCrunchRiskAfter) || 0;
  const selectedSustainability = Number(selected?.features?.primeSustainabilityAfter) || 0;
  if (
    !selected
    || homeReady(state, color)
    || selectedRun < 4
    || (selectedRisk < 0.45 && selectedSustainability >= 0.38)
  ) {
    return ranked;
  }

  const safer = ranked.filter(candidate => (
    candidate !== selected
    && Number(candidate.features.primeCrunchRiskAfter || 0) <= selectedRisk - 0.2
    && Number(candidate.features.primeSustainabilityAfter || 0)
      >= selectedSustainability + 0.06
    // It is valid to shorten an unsustainable blockade by one point in order
    // to retain the timing needed to escape.  Larger collapses still require
    // stronger tactical proof later in the search.
    && Number(candidate.features.primeRunAfter || 0) >= Math.max(3, selectedRun - 1)
    && Number(candidate.features.resultSafetyAfter || 0)
      >= Number(selected.features.resultSafetyAfter || 0)
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0) - 12
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0) - 4
    && scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 180000000
  ));
  if (!safer.length) return ranked;

  safer.sort((left, right) => (
    Number(left.features.primeCrunchRiskAfter || 0)
      - Number(right.features.primeCrunchRiskAfter || 0)
    || Number(right.features.primeSustainabilityAfter || 0)
      - Number(left.features.primeSustainabilityAfter || 0)
    || Number(right.features.outsidePipGain || 0)
      - Number(left.features.outsidePipGain || 0)
    || Number(right.score) - Number(left.score)
  ));
  safer[0].features.primeSustainabilityTacticalReservation = 1;
  return reorderTacticalReservations(ranked, slotCount);
}

function reorderTacticalReservations(ranked, limit) {
  if (!ranked.length) return ranked;
  const slotCount = Math.max(2, Number(limit) || MAX_TACTICAL_CANDIDATES);
  const selected = ranked[0];
  const reservations = ranked.filter(candidate => (
    candidate !== selected
    && (
      Number(candidate.features.homeEntryTacticalReservation || 0) > 0
      || Number(candidate.features.structuralIntegrityTacticalReservation || 0) > 0
      || Number(candidate.features.routeContinuityTacticalReservation || 0) > 0
      || Number(candidate.features.fenceEscapeTacticalReservation || 0) > 0
      || Number(candidate.features.startZoneEscapeTacticalReservation || 0) > 0
      || Number(candidate.features.primeSustainabilityTacticalReservation || 0) > 0
    )
  ));
  if (!reservations.length) return ranked;

  reservations.sort((left, right) => (
    tacticalReservationPriority(left) - tacticalReservationPriority(right)
    || Number(right.score) - Number(left.score)
  ));
  const reserved = uniqueCandidatePositions(reservations).slice(0, slotCount - 1);
  const reservedSet = new Set(reserved);
  const leading = [selected];
  const leadingPositions = new Set([
    candidatePositionKey(selected),
    ...reserved.map(candidatePositionKey),
  ]);
  for (const candidate of ranked) {
    if (candidate === selected || reservedSet.has(candidate)) continue;
    const position = candidatePositionKey(candidate);
    if (leadingPositions.has(position)) continue;
    if (leading.length >= slotCount - reserved.length) break;
    leading.push(candidate);
    leadingPositions.add(position);
  }
  const prioritized = [...leading, ...reserved];
  const prioritizedSet = new Set(prioritized);
  return [...prioritized, ...ranked.filter(candidate => !prioritizedSet.has(candidate))];
}

function tacticalReservationPriority(candidate) {
  if (Number(candidate.features.structuralIntegrityTacticalReservation || 0) > 0) return 0;
  if (Number(candidate.features.homeEntryTacticalReservation || 0) > 0) return 1;
  if (Number(candidate.features.primeSustainabilityTacticalReservation || 0) > 0) return 1.5;
  if (Number(candidate.features.routeContinuityTacticalReservation || 0) > 0) return 2;
  if (Number(candidate.features.startZoneEscapeTacticalReservation || 0) > 0) return 2.5;
  return 3;
}

function uniqueCandidatePositions(candidates) {
  const seen = new Set();
  return candidates.filter(candidate => {
    const key = candidatePositionKey(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function candidatePositionKey(candidate) {
  if (!candidate?.after) return `candidate:${String(candidate?.id || '')}`;
  const points = Object.entries(candidate.after.points || {})
    .sort((left, right) => Number(left[0]) - Number(right[0]))
    .map(([point, stack]) => `${point}:${stack.color}:${stack.count}`)
    .join('|');
  return `${points}|${Number(candidate.after.off?.white) || 0}:${Number(candidate.after.off?.dark) || 0}`;
}

function hasRouteContinuityPriorityContext(state, color, selected) {
  return Boolean(selected)
    && !homeReady(state, color)
    && headCheckers(state, color) === 0
    && outsideHomeCount(state, color) > 0
    && Number(selected.features.homeShuffleMoves || 0) > 0;
}

function isPlausibleRouteContinuityAlternative(candidate, selected) {
  const progressGain = Math.max(
    0,
    Number(candidate.features.outsidePipGain || 0)
      - Number(selected.features.outsidePipGain || 0),
  );
  const scoreTolerance = Math.min(96000000, 12000000 + progressGain * 12000000);
  const gatewayTolerance = Math.min(4, Math.max(1.25, progressGain * 0.4));
  return scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - scoreTolerance
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0) - 2
    && (
      Number(candidate.features.outsideReduction || 0)
        > Number(selected.features.outsideReduction || 0)
      || Number(candidate.features.escapeGatewayDelta || 0)
        >= Number(selected.features.escapeGatewayDelta || 0) - gatewayTolerance
    )
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + 1;
}

function isSafeRouteContinuityAlternative(candidate, selected) {
  if (
    !hasBoundedFourPlyTactical(candidate)
    || !hasBoundedFourPlyTactical(selected)
    || !isPlausibleRouteContinuityAlternative(candidate, selected)
  ) {
    return false;
  }
  const progressGain = Math.max(
    0,
    Number(candidate.features.outsidePipGain || 0)
      - Number(selected.features.outsidePipGain || 0),
  );
  return Number(candidate.tactical.expectedImpact) >= (
    Number(selected.tactical.expectedImpact) - (1000000 + progressGain * 1000000)
  )
    && Number(candidate.tactical.worstImpact) >= (
      Number(selected.tactical.worstImpact) - (2000000 + progressGain * 4000000)
    )
    // Outside progress is not proof that a real blocker may be released.
    // Require corroboration from the same bounded recovery/continuation model
    // instead of promoting on immediate replies while ignoring a deep tail.
    && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 2000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryWorst', 15000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 5000000)
    && tacticalMetricWithin(candidate, selected, 'continuationExpected', 2000000)
    && tacticalMetricWithin(candidate, selected, 'continuationWorst', 15000000)
    && tacticalMetricWithin(candidate, selected, 'continuationTailRisk', 5000000);
}

function hasLateRouteProgressContext(state, color) {
  return !homeReady(state, color) && headCheckers(state, color) === 0
    && outsideHomeCount(state, color) > 0
    && checkersInTrackRange(state, opponentOf(color), 0, 5) === 0;
}

export function isNeutralHomeProgress(state, color, candidate, baseline) {
  const f = candidate?.features;
  const b = baseline?.features;
  if (!f || !b || !hasLateRouteProgressContext(state, color)
    || !(f.outsideReduction > b.outsideReduction && f.homeEntryMoves > b.homeEntryMoves)) return false;
  const increases = ['headGain', 'startZoneReduction', 'resultSafetyAfter', 'pipGain', 'laggardDebtDelta',
    'primeRunAfter', 'primeScoreAfter', 'opponentMoveBlockAfter', 'trapDelta', 'fenceClosureDelta',
    'escapeGatewayDelta', 'latentFenceExposureDelta', 'prospectiveFenceExtensionDelta', 'headAnchorValueAfter'];
  const decreases = ['homeShuffleMoves', 'unsupportedHomeDebtAfter', 'headLandingBreak', 'maxRouteTowerAfter'];
  return increases.every(k => Number.isFinite(f[k]) && Number.isFinite(b[k]) && f[k] >= b[k] - 1e-8)
    && decreases.every(k => Number.isFinite(f[k]) && Number.isFinite(b[k]) && f[k] <= b[k] + 1e-8);
}

export function reserveNeutralHomeProgress(state, color, pool, eligible, limit = MAX_TACTICAL_CANDIDATES) {
  const baseline = pool[0];
  if (!baseline || !hasLateRouteProgressContext(state, color)) return pool;
  const candidates = uniqueCandidatePositions(eligible).filter(c => isNeutralHomeProgress(state, color, c, baseline));
  candidates.sort((a, b) => b.features.outsideReduction - a.features.outsideReduction || b.score - a.score);
  const preferred = candidates[0];
  if (!preferred) return pool;
  preferred.features.homeEntryTacticalReservation = 1;
  return [baseline, preferred, ...pool.slice(1).filter(c => c !== preferred)]
    .slice(0, Math.max(2, Math.min(MAX_TACTICAL_CANDIDATES, Number(limit) || MAX_TACTICAL_CANDIDATES)));
}

export function prioritizeNeutralHomeProgress(state, color, ranked) {
  const baseline = ranked[0];
  if (!baseline || !hasAdaptiveReplyEvidence(baseline)) return ranked;
  const better = ranked.filter(c => c !== baseline && isNeutralHomeProgress(state, color, c, baseline)
    && hasAdaptiveReplyEvidence(c) && c.tactical.plies === baseline.tactical.plies
    && c.tactical.expectedEquity >= baseline.tactical.expectedEquity - 1e-9
    && c.tactical.lowerTailEquity >= baseline.tactical.lowerTailEquity - 1e-9
    && c.tactical.worstEquity >= baseline.tactical.worstEquity - 1e-9
    && !isDeepFenceSafetyRegression(c, baseline));
  better.sort((a, b) => b.features.outsideReduction - a.features.outsideReduction || b.score - a.score);
  return better.length ? promoteCandidate(ranked, better[0], 'neutralHomeProgressAdjustment') : ranked;
}

function hasHomeEntryPriorityContext(state, color, selected) {
  return Boolean(selected)
    && !homeReady(state, color)
    && headCheckers(state, color) === 0
    && outsideHomeCount(state, color) <= 10
    && opponentTrapRisk(state, color) < 120
    && (
      Number(selected.features.homeShuffleMoves || 0) > 0
      || isUncontestedPreHomeStaging(state, color, selected)
      || (
        Number(selected.features.outsideReduction || 0) === 0
        && isUncontestedLateRaceState(state, color, selected.features)
      )
    );
}

// Once the opponent has brought every checker home, no future move can build
// a fence or otherwise interact with our route. In that phase, defensive
// prime/tower metrics describe obsolete contact structure and must not veto a
// legal move which brings another checker home.
function isOpponentHomeReadyRaceState(state, color) {
  const opponent = opponentOf(color);
  let opponentCheckers = offCount(state, opponent);
  for (let point = 1; point <= 24; point += 1) {
    if (colorAt(state, point) === opponent) {
      opponentCheckers += Number(state.points?.[point]?.count || 0);
    }
  }
  return opponentCheckers === 15
    && !homeReady(state, color)
    && homeReady(state, opponent)
    && headCheckers(state, color) === 0
    && outsideHomeCount(state, color) > 0;
}

// Prove separation from both remaining routes, not from homeReady(opponent).
// In EPUZ-BN9E the opponent still had two checkers outside home, but they had
// already passed our entire remaining route. Requiring homeReady kept paying
// for obsolete defensive/distribution proxies instead of entering + bearing
// off. Occupied points alone are not sufficient: future reachable points must
// be disjoint too. Fail closed on incomplete or invalid boards.
function isProvenClearFinalRace(state, color) {
  const outside = outsideHomeCount(state, color);
  // The routes can separate while seven or eight checkers are still outside.
  if (outside <= 0 || outside > 8) return false;
  const remainingRoutes = [];
  for (const actor of [color, opponentOf(color)]) {
    if (Number(state.bar?.[actor] || 0) !== 0) return false;
    let total = offCount(state, actor);
    let rearmost = 24;
    for (const [point, stack] of Object.entries(state.points || {})) {
      if (stack?.color !== actor) continue;
      const position = pathPos(actor, Number(point));
      const count = Number(stack.count);
      if (position < 0 || !Number.isInteger(count) || count <= 0) return false;
      total += count;
      rearmost = Math.min(rearmost, position);
    }
    if (total !== 15) return false;
    remainingRoutes.push(new Set(pathFor(actor).slice(rearmost)));
  }
  return [...remainingRoutes[0]].every(point => !remainingRoutes[1].has(point));
}

function prioritizeProvenClearFinalRace(state, color, ranked) {
  if (!ranked.length || !isProvenClearFinalRace(state, color)) return ranked;
  const greatest = (items, feature) => Math.max(...items.map(
    candidate => Number(candidate.features[feature]) || 0,
  ));
  const least = (items, feature) => Math.min(...items.map(
    candidate => Number(candidate.features[feature]) || 0,
  ));
  const withGreatest = (items, feature) => {
    const maximum = greatest(items, feature);
    return items.filter(candidate => Number(candidate.features[feature] || 0) === maximum);
  };
  const withLeast = (items, feature) => {
    const minimum = least(items, feature);
    return items.filter(candidate => Number(candidate.features[feature] || 0) === minimum);
  };
  // A complete legal turn is selected before reply search.  An immediate
  // bear-off may follow the last home entry in the same roll, so homeReady
  // before the turn must not be required to receive this priority.
  return withGreatest(
    withLeast(
      withGreatest(
        withGreatest(ranked, 'outsideReduction'),
        'offGain',
      ),
      'homeShuffleMoves',
    ),
    'outsidePipGain',
  );
}

function isUncontestedLateRaceState(state, color, features = {}) {
  const outside = outsideHomeCount(state, color);
  // The deep continuation score is allowed to yield to race progress only when
  // the advanced profile has proved that no present or one-roll fence exists.
  // Missing v19 metrics must fail closed instead of looking like numeric zero.
  const advancedMetricsAvailable = [
    'latentFenceExposureBefore',
    'prospectiveFenceExtensionBefore',
    'primeScoreBefore',
    'opponentMoveBlockBefore',
  ].every(key => Object.prototype.hasOwnProperty.call(features, key));
  return outside > 0
    && outside <= 10
    && advancedMetricsAvailable
    && headCheckers(state, color) === 0
    && headCheckers(state, opponentOf(color)) === 0
    && opponentTrapRisk(state, color) === 0
    && escapeGatewayRisk(state, color) <= 24
    && Number(features.trapBefore || 0) === 0
    && Number(features.fenceClosureBefore || 0) === 0
    && Number(features.opponentFenceRunBefore || 0) < 3
    && Number(features.latentFenceExposureBefore || 0) === 0
    && Number(features.prospectiveFenceExtensionBefore || 0) === 0;
}

function isUncontestedPreHomeStaging(state, color, selected) {
  return Boolean(selected)
    && outsideHomeCount(state, color) <= 6
    && Number(selected.features.homeShuffleMoves || 0) === 0
    && Number(selected.features.outsideDevelopmentMoves || 0) > 0
    && isUncontestedLateRaceState(state, color, selected.features);
}

function isPlausibleHomeEntryAlternative(state, color, candidate, selected) {
  const opponentHomeReadyRace = isOpponentHomeReadyRaceState(state, color);
  if (opponentHomeReadyRace) {
    return Number(candidate.features.homeShuffleMoves || 0)
        < Number(selected.features.homeShuffleMoves || 0)
      && Number(candidate.features.outsideReduction || 0)
        > Number(selected.features.outsideReduction || 0)
      && Number(candidate.features.outsidePipGain || 0)
        > Number(selected.features.outsidePipGain || 0)
      && Number(candidate.features.resultSafetyAfter || 0)
        >= Number(selected.features.resultSafetyAfter || 0)
      && Number(candidate.features.maxRouteTowerAfter || 0) <= 6
      && scoreWithoutExperience(candidate)
        >= scoreWithoutExperience(selected) - 12000000;
  }
  const stagedReplacement = isUncontestedPreHomeStaging(state, color, selected);
  const uncontestedRace = isUncontestedLateRaceState(state, color, selected.features);
  const forcedLateEntry = isForcedLateHomeEntryContext(state, color, selected);
  const directReplacement = isDirectLateHomeEntryReplacement(
    state,
    color,
    candidate,
    selected,
  );
  const totalScoreTolerance = directReplacement
    ? 8000000
    : uncontestedRace
      ? 24000000
      : 2000000;
  const trapFloor = directReplacement
    ? Number(selected.features.trapDelta || 0) - 8
    : forcedLateEntry
      ? Number(selected.features.trapDelta || 0)
      : 0;
  const fenceFloor = directReplacement
    ? Number(selected.features.fenceClosureDelta || 0) - 2
    : forcedLateEntry
      ? Number(selected.features.fenceClosureDelta || 0)
      : 0;
  const gatewayFloor = directReplacement
    ? Number(selected.features.escapeGatewayDelta || 0) - 3
    : forcedLateEntry
      ? Number(selected.features.escapeGatewayDelta || 0)
      : 0;
  // A clear race used to bypass this block whenever it was not classified as
  // "staging". Apply the same structural proof to both late-race paths.
  const stagingStructureIsPreserved = !(stagedReplacement || uncontestedRace) || (
    Number(candidate.features.homeShuffleMoves || 0) === 0
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0)
    && Number(candidate.features.escapeGatewayDelta || 0)
      >= Number(selected.features.escapeGatewayDelta || 0)
    && Number(candidate.features.latentFenceExposureDelta || 0)
      >= Number(selected.features.latentFenceExposureDelta || 0)
    && Number(candidate.features.prospectiveFenceExtensionDelta || 0)
      >= Number(selected.features.prospectiveFenceExtensionDelta || 0)
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0)
    && Number(candidate.features.primeScoreAfter || 0)
      >= Number(selected.features.primeScoreAfter || 0)
    && Number(candidate.features.opponentMoveBlockAfter || 0)
      >= Number(selected.features.opponentMoveBlockAfter || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + (uncontestedRace ? 1 : 0)
    && Number(candidate.features.resultSafetyAfter || 0)
      >= Number(selected.features.resultSafetyAfter || 0)
  );
  return stagingStructureIsPreserved
    && Number(candidate.features.trapDelta || 0) >= trapFloor
    && Number(candidate.features.fenceClosureDelta || 0) >= fenceFloor
    && Number(candidate.features.escapeGatewayDelta || 0) >= gatewayFloor
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Math.min(6, Number(selected.features.maxRouteTowerAfter || 0) + 1)
    && scoreWithoutExperience(candidate)
      >= scoreWithoutExperience(selected) - totalScoreTolerance;
}

function isDirectLateHomeEntryReplacement(state, color, candidate, selected) {
  const outside = outsideHomeCount(state, color);
  const opponentHomeReadyRace = isOpponentHomeReadyRaceState(state, color);
  return Boolean(candidate && selected)
    && headCheckers(state, color) === 0
    && outside > 0
    && outside <= 10
    && opponentTrapRisk(state, color) < 120
    && Number(selected.features.homeShuffleMoves || 0) > 0
    && Number(candidate.features.homeShuffleMoves || 0)
      < Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.outsideReduction || 0)
      > Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.outsidePipGain || 0)
      > Number(selected.features.outsidePipGain || 0)
    && (
      opponentHomeReadyRace
        ? Number(candidate.features.resultSafetyAfter || 0)
            >= Number(selected.features.resultSafetyAfter || 0)
          && Number(candidate.features.maxRouteTowerAfter || 0) <= 6
        : Number(candidate.features.primeRunAfter || 0)
            >= Number(selected.features.primeRunAfter || 0)
          && Number(candidate.features.maxRouteTowerAfter || 0)
            <= Number(selected.features.maxRouteTowerAfter || 0)
          && Number(candidate.features.latentFenceExposureDelta || 0)
            >= Number(selected.features.latentFenceExposureDelta || 0) - 2
    );
}

function isForcedLateHomeEntryContext(state, color, selected) {
  return Boolean(selected)
    && headCheckers(state, color) === 0
    && outsideHomeCount(state, color) <= 6
    && opponentTrapRisk(state, color) < 120
    && Number(selected.features.homeShuffleMoves || 0) > 0;
}

function boundedExperienceAdjustment(rawAdjustment, immediateScore) {
  const raw = Number(rawAdjustment) || 0;
  const budget = Math.min(
    18000000,
    // Experience is applied only after the cold tactical policy and remains
    // inside its safety envelope.  Let repeated or severe evidence correct a
    // close heuristic margin instead of capping it at an ineffectual six per
    // cent of the already noisy composite score.
    Math.max(6000000, Math.abs(Number(immediateScore) || 0) * 0.28),
  );
  return Math.max(-budget, Math.min(Math.min(6000000, budget), raw));
}

function policyAwareExperienceAdjustment(descriptor, experience, immediateScore) {
  const adjustment = boundedExperienceAdjustment(
    experienceAdjustment(descriptor, experience),
    immediateScore,
  );
  const harmSignal = Math.max(
    Number(descriptor?.mistakeSeverity) || 0,
    Number(descriptor?.riskSignal) || 0,
  );
  return adjustment > 0 && harmSignal >= 1.1 ? 0 : adjustment;
}

function prefilterSequences(adapter, state, color, sequences, maxCandidates) {
  const ready = homeReady(state, color);
  const clearFinalRace = isProvenClearFinalRace(state, color);
  const entryPressure = lateEntryPressure(state, color);
  const trapPressure = opponentTrapRisk(state, color);
  const development = developmentPressure(state, color);
  const rescuePressure = koksRescuePressure(state, color);
  const latentFenceBefore = latentFenceExposure(state, color);
  const prospectiveFenceBefore = prospectiveFenceExtensionRisk(state, color);
  const needsStructuralEscapeCandidate = !ready && (
    latentFenceBefore >= 24
    || prospectiveFenceBefore >= 60
    || (
      blockingPrimeRun(state, color) >= 5
      && blockingPrimeScore(state, color) >= 500
    )
  );

  const head = headPoint(color);
  const scored = sequences
    .map(sequence => {
      const offMoves = sequence.reduce((total, move) => total + (move.bearOff || move.to === 0 ? 1 : 0), 0);
      const roughPips = sequence.reduce((total, move) => total + Number(move.die || 0), 0);
      const homeShuffle = ready ? sequence.length - offMoves : 0;
      const homeEntries = homeEntryMoveCount(sequence, color);
      const insideHomeMoves = homeShuffleMoveCount(sequence, color);
      const outsideMoves = sequence.reduce((total, move) => total + (pathPos(color, move.from) < 18 ? 1 : 0), 0);
      const headMoves = sequence.reduce(
        (total, move) => total + (Number(move.from) === Number(head) ? 1 : 0),
        0,
      );
      const opponentHeadControlGain = opponentHeadFreedomMoveDelta(state, color, sequence);
      const startZoneExits = startZoneExitMoveCount(sequence, color);
      let structuralSafety = null;
      if (needsStructuralEscapeCandidate) {
        const after = adapter.applySequence(state, sequence, color);
        const latentFenceAfter = latentFenceExposure(after, color);
        const prospectiveFenceAfter = prospectiveFenceExtensionRisk(after, color);
        const trapAfter = opponentTrapRisk(after, color);
        const primeRunAfter = blockingPrimeRun(after, color);
        const primeScoreAfter = blockingPrimeScore(after, color);
        const opponentMoveBlockAfter = opponentMoveBlockScore(after, color);
        structuralSafety = {
          after,
          latentFenceAfter,
          prospectiveFenceAfter,
          trapAfter,
          primeRunAfter,
          primeScoreAfter,
          opponentMoveBlockAfter,
          utility: (latentFenceBefore - latentFenceAfter) * 9
            + (prospectiveFenceBefore - prospectiveFenceAfter) * 7
            + (trapPressure - trapAfter) * 5
            + primeRunAfter * 90
            + primeScoreAfter * 0.12
            + opponentMoveBlockAfter * 0.8,
        };
      }
      return {
        sequence,
        offMoves,
        homeEntries,
        outsideMoves,
        headMoves,
        homeShuffle: insideHomeMoves,
        startZoneExits,
        structuralSafety,
        priority: (ready ? offMoves * 100000 - homeShuffle * 20000 : 0)
          + homeEntries * 65000 * entryPressure
          - insideHomeMoves * 26000 * Math.max(1, entryPressure) * Math.max(1, development)
          + outsideMoves * Math.min(90000, trapPressure * 320)
          + headMoves * (
            headCheckers(state, color) >= 7
              ? 250000 + headCheckers(state, color) * 30000
              : headCheckers(state, color) <= 2
                ? 180000
                : 95000
          )
          + opponentHeadControlGain * 18000
          + startZoneExits * 3000000 * rescuePressure
          + roughPips * 120
          + offCount(state, color) * 10
          - pipsFor(state, color) * 0.01,
      };
    })
    .sort((a, b) => b.priority - a.priority);

  const selected = [];
  const seenPositions = new Set();
  const add = (item) => {
    if (!item || selected.length >= maxCandidates) return;
    // A legal turn can be emitted in many commuting move orders, especially
    // for doubles. They are one choice once the turn is complete and must not
    // consume separate shortlist slots ahead of genuinely different boards.
    const after = item.structuralSafety?.after
      || adapter.applySequence(state, item.sequence, color);
    const key = candidatePositionKey({ after });
    if (seenPositions.has(key)) return;
    seenPositions.add(key);
    selected.push(item.sequence);
  };
  const bestBy = (predicate, compare) => scored.filter(predicate).sort(compare)[0];

  // Reserve the best full-turn entry/bear-off even with a narrow candidate
  // limit. The later clear-race rule can only choose a move it has seen.
  if (clearFinalRace) {
    add(bestBy(item => item.homeEntries > 0, (a, b) => (
      b.homeEntries - a.homeEntries || b.offMoves - a.offMoves || b.priority - a.priority
    )));
    add(bestBy(item => item.offMoves > 0, (a, b) => (
      b.offMoves - a.offMoves || b.homeEntries - a.homeEntries || b.priority - a.priority
    )));
  }

  add(bestBy(item => item.structuralSafety, (a, b) => (
    b.structuralSafety.utility - a.structuralSafety.utility
    || a.structuralSafety.latentFenceAfter - b.structuralSafety.latentFenceAfter
    || a.structuralSafety.prospectiveFenceAfter - b.structuralSafety.prospectiveFenceAfter
    || a.structuralSafety.trapAfter - b.structuralSafety.trapAfter
    || b.priority - a.priority
  )));
  add(bestBy(item => item.headMoves > 0, (a, b) => b.priority - a.priority));
  add(bestBy(item => item.startZoneExits > 0, (a, b) => (
    b.startZoneExits - a.startZoneExits || b.priority - a.priority
  )));
  add(bestBy(item => item.homeEntries > 0, (a, b) => (
    b.homeEntries - a.homeEntries || b.priority - a.priority
  )));
  add(bestBy(item => item.outsideMoves > 0, (a, b) => (
    b.outsideMoves - a.outsideMoves || b.priority - a.priority
  )));
  add(bestBy(item => item.homeShuffle === 0, (a, b) => b.priority - a.priority));
  add(bestBy(item => item.offMoves > 0, (a, b) => (
    b.offMoves - a.offMoves || b.priority - a.priority
  )));
  scored.forEach(add);
  return selected;
}

function prioritizeForcedRacePlay(state, color, ranked) {
  if (!ranked.length) return ranked;
  if (homeReady(state, color)) {
    const maxOff = Math.max(...ranked.map(candidate => Number(candidate.features.offGain) || 0));
    return ranked.filter(candidate => Number(candidate.features.offGain) === maxOff);
  }

  const opponent = opponentOf(color);
  const outside = outsideHomeCount(state, color);
  const opponentOff = offCount(state, opponent);
  const trapPressure = opponentTrapRisk(state, color);
  const maxEntry = Math.max(...ranked.map(candidate => Number(candidate.features.outsideReduction) || 0));
  const maxHeadRelease = Math.max(...ranked.map(candidate => Number(candidate.features.headGain) || 0));
  const headRemaining = headCheckers(state, color);
  const urgentHeadRelease = headCheckers(state, color) > 0
    && maxHeadRelease > 0
    && (
      headCheckers(state, color) <= 2
      || opponentOff > 0
      || homeReady(state, opponent)
      || trapPressure > 80
    );

  ranked.forEach((candidate) => {
    const features = candidate.features;
    if (headRemaining >= 7 && maxHeadRelease > 0) {
      const release = Number(features.headGain || 0);
      const developmentScale = 52000000 + headRemaining * 5200000;
      candidate.score += release * developmentScale;
      if (release < maxHeadRelease) candidate.score -= developmentScale * 0.72;
      if (release <= 0 && Number(features.outsideReduction || 0) > 0) {
        candidate.score -= 26000000 + headRemaining * 2800000;
      }
    } else if (headRemaining >= 4 && maxHeadRelease > 0) {
      candidate.score += Number(features.headGain || 0) * 18000000;
    }
    if (urgentHeadRelease) {
      candidate.score += Number(features.headGain || 0) * 36000000;
      if (Number(features.headGain || 0) < maxHeadRelease) candidate.score -= 28000000;
    }
    if (outside <= 4 && maxEntry > 0) {
      candidate.score += Number(features.outsideReduction || 0)
        * (14000000 + opponentOff * 3500000);
      if (Number(features.outsideReduction || 0) < maxEntry) {
        candidate.score -= (maxEntry - Number(features.outsideReduction || 0))
          * (9000000 + opponentOff * 2200000);
      }
    }
    const fenceRun = Number(features.opponentFenceRunBefore || 0);
    if (trapPressure > 850 && fenceRun >= 4) {
      candidate.score += Number(features.trapDelta || 0) * 2200000;
      candidate.score += Number(features.escapeGatewayDelta || 0) * 2800000;
      // Laggard progress is already priced by scoreSequence.  The emergency
      // race bonus must not pay for the same progress again when the move
      // dismantles the prime or the only escape gateway protecting it.
      if (routeProgressPreservesDefense(state, color, features)) {
        candidate.score += Math.max(0, Number(features.laggardDebtDelta) || 0) * 340000;
      }
      candidate.score += Number(features.outsideDevelopmentMoves || 0) * 12000000;
      candidate.score -= Number(features.homeEntryMoves || 0) * 18000000;
    } else if (trapPressure > 850 && outside <= 8 && maxEntry > 0) {
      const entry = Number(features.outsideReduction || 0);
      const trapScale = Math.min(72000000, trapPressure * 52000);
      candidate.score += entry * (18000000 + trapScale);
      if (entry < maxEntry) {
        candidate.score -= (maxEntry - entry) * (16000000 + trapScale * 0.82);
      }
      candidate.score -= Number(features.homeShuffleMoves || 0)
        * (12000000 + trapScale * 0.72);
    } else if (trapPressure > 850 && outside > 8) {
      candidate.score += Number(features.trapDelta || 0) * 1800000;
      candidate.score += Number(features.escapeGatewayDelta || 0) * 2400000;
      candidate.score += Number(features.outsideDevelopmentMoves || 0) * 9000000;
      candidate.score += Number(features.distributionDelta || 0) * 180000;
      candidate.score -= Number(features.homeEntryMoves || 0) * 42000000;
    }
    if (trapPressure < 120 && headRemaining >= 7 && maxHeadRelease > 0) {
      candidate.score += Number(features.headGain || 0) * 24000000;
      candidate.score -= Number(features.homeEntryMoves || 0) * 18000000;
    }
    if (opponentOff >= 3 && offCount(state, color) === 0) {
      candidate.score += Number(features.bearOffMoves || 0) * 42000000;
      candidate.score += Number(features.outsideReduction || 0) * 15000000;
      candidate.score += Number(features.headGain || 0) * 12000000;
      candidate.score -= Number(features.homeShuffleMoves || 0) * 14000000;
    }
  });
  return ranked;
}

function routeProgressPreservesDefense(state, color, features = {}) {
  const primeRunBefore = Number(features.primeRunBefore) || 0;
  const primeRunAfter = Number(features.primeRunAfter) || 0;
  const trapBefore = Number(features.trapBefore) || 0;
  // Ordinary route play still needs to trade temporary structure for tempo.
  // The duplicate progress bonus becomes dangerous only under a developed
  // trap, which is exactly where LZE8-Z538 dismantled its own four-prime.
  if (trapBefore < 600) return true;
  const criticalClearedHeadEscape = headCheckers(state, color) === 0
    && headCheckers(state, opponentOf(color)) === 0
    && primeRunBefore >= 5
    && Number(features.laggardDebtDelta || 0) >= 120
    && Number(features.startZoneReduction || 0) > 0;
  if (criticalClearedHeadEscape) return true;
  return !(primeRunBefore >= 3 && primeRunAfter < primeRunBefore)
    && Number(features.primeScoreGain || 0) >= 0
    && Number(features.opponentMoveBlockGain || 0) >= 0
    && Number(features.fenceClosureDelta || 0) >= 0
    && Number(features.escapeGatewayDelta || 0) >= 0;
}

function prioritizeDevelopingFenceEscape(state, color, ranked) {
  if (!ranked.length || homeReady(state, color)) return ranked;
  const selected = ranked[0];
  const fenceRun = Math.max(...ranked.map(
    candidate => Number(candidate.features.opponentFenceRunBefore) || 0,
  ));
  const closureBefore = Math.max(...ranked.map(
    candidate => Number(candidate.features.fenceClosureBefore) || 0,
  ));
  const selectedUtility = fenceEscapeUtility(selected);
  const frontier = safetyFenceCandidatePool(ranked, selected);
  const maxEscapeUtility = Math.max(...frontier.map(fenceEscapeUtility));
  const latentRearEscape = frontier.some(candidate => isLatentRearFenceEscape(
    candidate,
    selected,
  ));
  const developingFenceIsCritical = (fenceRun >= 2 || latentRearEscape)
    && (
      closureBefore >= 12
      || Number(selected.features.fenceClosureDelta || 0) < 0
      || latentRearEscape
    )
    && maxEscapeUtility > selectedUtility + 1;
  if (!developingFenceIsCritical) return ranked;

  const escapeFloor = selectedUtility + Math.max(1, (maxEscapeUtility - selectedUtility) * 0.72);
  const escaping = frontier.filter(candidate => (
    candidate !== selected
    && (Number(candidate.features.homeEntryMoves || 0) <= Number(selected.features.homeEntryMoves || 0)
      || Number(candidate.features.unsupportedHomeDebtAfter || 0)
        <= Number(selected.features.unsupportedHomeDebtAfter || 0))
    && !isDeepFenceSafetyRegression(candidate, selected)
    && (
      (
        fenceEscapeUtility(candidate) >= escapeFloor
        && (
          isComparableFenceEscape(candidate, selected)
          || isCriticalHeadFenceEscape(state, color, candidate, selected)
        )
      )
      || isLatentRearFenceEscape(candidate, selected)
    )
  ));
  if (!escaping.length) return ranked;

  escaping.sort((left, right) => (
    Number(isLatentRearFenceEscape(right, selected))
      - Number(isLatentRearFenceEscape(left, selected))
    || fenceEscapeUtility(right) - fenceEscapeUtility(left)
    || Number(right.features.fenceClosureDelta || 0)
      - Number(left.features.fenceClosureDelta || 0)
    || Number(right.score) - Number(left.score)
  ));
  if (isExperienceOverruledFenceEscape(escaping[0], selected)) {
    escaping[0].features.experienceSafetyOverride = 1;
  }
  return promoteCandidate(
    ranked,
    escaping[0],
    'developingFenceEscapeAdjustment',
  );
}

function prioritizeContestedOpponentHeadExit(state, color, ranked) {
  const selected = ranked[0];
  if (!selected) return ranked;

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && isAnalyzedContestedOpponentHeadExit(state, color, candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(right.tactical.worstImpact || 0)
      - Number(left.tactical.worstImpact || 0)
    || Number(right.tactical.continuationWorst || 0)
      - Number(left.tactical.continuationWorst || 0)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'contestedOpponentHeadExitAdjustment',
  );
  promoted[0].features.contestedOpponentHeadExit = 1;
  return promoted;
}

function prioritizeImminentHeadFenceAnchor(state, color, ranked) {
  const selected = ranked[0];
  if (!selected) return ranked;

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && isAnalyzedImminentHeadFenceAnchor(state, color, candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(right.features.latentFenceExposureDelta || 0)
      - Number(left.features.latentFenceExposureDelta || 0)
    || Number(right.tactical.continuationWorst || 0)
      - Number(left.tactical.continuationWorst || 0)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'imminentHeadFenceEscapeAdjustment',
  );
  promoted[0].features.imminentHeadFenceEscape = 1;
  return promoted;
}

function prioritizeProspectiveFenceInterruption(state, color, ranked) {
  const selected = ranked[0];
  if (!selected || homeReady(state, color) || ranked.length < 2) return ranked;

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && isAnalyzedProspectiveFenceInterruption(state, color, candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(right.tactical.continuationWorst || 0)
      - Number(left.tactical.continuationWorst || 0)
    || Number(right.tactical.continuationTailRisk || 0)
      - Number(left.tactical.continuationTailRisk || 0)
    || Number(right.features.prospectiveFenceExtensionDelta || 0)
      - Number(left.features.prospectiveFenceExtensionDelta || 0)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'prospectiveFenceInterruptionAdjustment',
  );
  promoted[0].features.prospectiveFenceInterruptionPreserved = 1;
  return promoted;
}

function prioritizeProspectiveFenceAnchorSafety(state, color, ranked) {
  const selected = ranked[0];
  if (!selected || homeReady(state, color) || ranked.length < 2) return ranked;

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && isAnalyzedProspectiveFenceAnchorSafety(candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    Number(right.tactical.continuationWorst || 0)
      - Number(left.tactical.continuationWorst || 0)
    || Number(right.tactical.continuationTailRisk || 0)
      - Number(left.tactical.continuationTailRisk || 0)
    || Number(right.tactical.continuationExpected || 0)
      - Number(left.tactical.continuationExpected || 0)
    || Number(left.features.prospectiveFenceExtensionAfter || 0)
      - Number(right.features.prospectiveFenceExtensionAfter || 0)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'prospectiveFenceAnchorSafetyAdjustment',
  );
  promoted[0].features.prospectiveFenceAnchorPreserved = 1;
  return promoted;
}

function prioritizeProbabilisticFenceDenial(state, color, ranked) {
  const selected = ranked[0];
  if (!selected || homeReady(state, color) || ranked.length < 2) return ranked;

  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && isAnalyzedProbabilisticFenceDenial(state, color, candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    probabilisticFenceDenialGain(right, selected)
      - probabilisticFenceDenialGain(left, selected)
    || Number(right.tactical.continuationExpected || 0)
      - Number(left.tactical.continuationExpected || 0)
    || Number(right.tactical.recoveryWorst || 0)
      - Number(left.tactical.recoveryWorst || 0)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'probabilisticFenceDenialAdjustment',
  );
  promoted[0].features.probabilisticFenceDenial = 1;
  return promoted;
}

function probabilisticFenceDenialGain(candidate, selected) {
  return Number(selected.features.prospectiveFenceExtensionAfter || 0)
    - Number(candidate.features.prospectiveFenceExtensionAfter || 0);
}

function preservesVacatedRouteAnchor(state, color, candidate, selected) {
  return Object.entries(state.points || {}).some(([point, stack]) => (
    stack?.color === color
    && Number(stack.count || 0) > 0
    && colorAt(candidate.after, Number(point)) === color
    && colorAt(selected.after, Number(point)) !== color
  ));
}

function isAnalyzedProbabilisticFenceDenial(state, color, candidate, selected) {
  const candidateFeatures = candidate?.features || {};
  const selectedFeatures = selected?.features || {};
  const candidateTactical = candidate?.tactical || {};
  const selectedTactical = selected?.tactical || {};
  const scoreTolerance = Math.min(
    120000000,
    45000000 + Math.max(0, Number(selectedFeatures.trapBefore || 0)) * 80000,
  );
  if (
    !hasBoundedFourPlyTactical(candidate)
    || !hasBoundedFourPlyTactical(selected)
    || Number(selectedFeatures.opponentFenceRunBefore || 0) < 3
    || Number(selectedFeatures.trapBefore || 0) < 600
    || probabilisticFenceDenialGain(candidate, selected) < 60
    || !preservesVacatedRouteAnchor(state, color, candidate, selected)
    || scoreWithoutExperience(candidate) < scoreWithoutExperience(selected) - scoreTolerance
  ) {
    return false;
  }

  const progressIsPreserved = Number(candidateFeatures.headGain || 0)
      >= Number(selectedFeatures.headGain || 0)
    && Number(candidateFeatures.outsideReduction || 0)
      >= Number(selectedFeatures.outsideReduction || 0)
    && Number(candidateFeatures.outsidePipGain || 0)
      >= Number(selectedFeatures.outsidePipGain || 0)
    && Number(candidateFeatures.startZoneReduction || 0)
      >= Number(selectedFeatures.startZoneReduction || 0)
    && Number(candidateFeatures.resultSafetyAfter || 0)
      >= Number(selectedFeatures.resultSafetyAfter || 0)
    && Number(candidateFeatures.missedKoksRescue || 0)
      <= Number(selectedFeatures.missedKoksRescue || 0)
    && Number(candidateFeatures.homeShuffleMoves || 0)
      <= Number(selectedFeatures.homeShuffleMoves || 0)
    && Number(candidateFeatures.maxRouteTowerAfter || 0)
      <= Number(selectedFeatures.maxRouteTowerAfter || 0)
    && Number(candidateFeatures.primeRunAfter || 0)
      >= Number(selectedFeatures.primeRunAfter || 0);
  if (!progressIsPreserved) return false;

  return Number(candidateTactical.expectedImpact || 0)
      >= Number(selectedTactical.expectedImpact || 0)
    && Number(candidateTactical.worstImpact || 0)
      >= Number(selectedTactical.worstImpact || 0) - 2000000
    && Number(candidateTactical.recoveryExpected || 0)
      >= Number(selectedTactical.recoveryExpected || 0) - 5000000
    && Number(candidateTactical.recoveryWorst || 0)
      >= Number(selectedTactical.recoveryWorst || 0) - 10000000
    && Number(candidateTactical.recoveryTailRisk || 0)
      >= Number(selectedTactical.recoveryTailRisk || 0) - 5000000
    && Number(candidateTactical.continuationExpected || 0)
      >= Number(selectedTactical.continuationExpected || 0) + 40000000
    && Number(candidateTactical.continuationWorst || 0)
      >= Number(selectedTactical.continuationWorst || 0) - 2000000
    && Number(candidateTactical.continuationTailRisk || 0)
      >= Number(selectedTactical.continuationTailRisk || 0) - 2000000;
}

function prioritizeVerifiedDeepSafety(state, color, ranked) {
  const selected = ranked[0];
  if (!selected || ranked.length < 2) return ranked;
  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && isVerifiedDeepSafetyAlternative(state, color, candidate, selected)
  ));
  if (!alternatives.length) return ranked;

  alternatives.sort((left, right) => (
    verifiedDeepSafetyGain(right, selected) - verifiedDeepSafetyGain(left, selected)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'verifiedDeepSafetyAdjustment',
  );
  promoted[0].features.verifiedDeepSafety = 1;
  return promoted;
}

function tacticalMetricWithin(candidate, selected, key, tolerance, requiredGain = 0) {
  return Number(candidate.tactical?.[key] || 0) >= (
    Number(selected.tactical?.[key] || 0) + requiredGain - tolerance
  );
}

function structuralProgressIsBounded(candidate, selected, proofType) {
  const features = candidate.features || {};
  const baseline = selected.features || {};
  const common = Number(features.resultSafetyAfter || 0)
      >= Number(baseline.resultSafetyAfter || 0)
    && Number(features.maxRouteTowerAfter || 0)
      <= Number(baseline.maxRouteTowerAfter || 0) + 1;
  if (!common) return false;

  if (proofType === 'latent-fence-escape') {
    return Number(features.headGain || 0) >= Number(baseline.headGain || 0)
      && Number(features.outsideReduction || 0)
        >= Number(baseline.outsideReduction || 0) - 1
      && Number(features.outsidePipGain || 0)
        >= Number(baseline.outsidePipGain || 0)
      && Number(features.startZoneReduction || 0)
        >= Number(baseline.startZoneReduction || 0)
      && Number(features.homeShuffleMoves || 0)
        <= Number(baseline.homeShuffleMoves || 0);
  }
  if (proofType === 'active-prime') {
    return Number(features.headGain || 0) >= Number(baseline.headGain || 0)
      && Number(features.outsideReduction || 0)
        > Number(baseline.outsideReduction || 0)
      && Number(features.homeEntryMoves || 0)
        > Number(baseline.homeEntryMoves || 0)
      && Number(features.homeShuffleMoves || 0)
        <= Number(baseline.homeShuffleMoves || 0);
  }
  if (proofType === 'prevents-new-latent-fence') {
    return Number(features.outsideReduction || 0)
        >= Number(baseline.outsideReduction || 0)
      && Number(features.homeEntryMoves || 0)
        >= Number(baseline.homeEntryMoves || 0)
      && Number(features.outsidePipGain || 0)
        >= Number(baseline.outsidePipGain || 0)
      && Number(features.homeShuffleMoves || 0)
        <= Number(baseline.homeShuffleMoves || 0);
  }
  return Number(features.headGain || 0) >= Number(baseline.headGain || 0)
    && Number(features.outsideReduction || 0)
      >= Number(baseline.outsideReduction || 0)
    && Number(features.outsidePipGain || 0)
      >= Number(baseline.outsidePipGain || 0)
    && Number(features.startZoneReduction || 0)
      >= Number(baseline.startZoneReduction || 0)
    && Number(features.homeShuffleMoves || 0)
      <= Number(baseline.homeShuffleMoves || 0);
}

function hasStructuralIntegrityEnvelope(candidate, selected, proofType) {
  if (
    !proofType
    || !hasBoundedFourPlyTactical(candidate)
    || !hasBoundedFourPlyTactical(selected)
    || !structuralProgressIsBounded(candidate, selected, proofType)
  ) {
    return false;
  }

  const scoreGap = scoreWithoutExperience(selected) - scoreWithoutExperience(candidate);
  if (proofType === 'prevents-new-latent-fence') {
    return scoreGap <= 180000000
      && tacticalMetricWithin(candidate, selected, 'expectedImpact', 0)
      && tacticalMetricWithin(candidate, selected, 'worstImpact', 0)
      && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 10000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryWorst', 10000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 10000000)
      && tacticalMetricWithin(candidate, selected, 'continuationExpected', 5000000)
      && tacticalMetricWithin(candidate, selected, 'continuationWorst', 5000000)
      && tacticalMetricWithin(candidate, selected, 'continuationTailRisk', 5000000);
  }
  if (proofType === 'latent-fence-escape') {
    return scoreGap <= 12000000
      && tacticalMetricWithin(candidate, selected, 'expectedImpact', 2000000)
      && tacticalMetricWithin(candidate, selected, 'worstImpact', 2000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 0, 5000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryWorst', 12000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 2000000)
      && tacticalMetricWithin(candidate, selected, 'continuationExpected', 9000000)
      && tacticalMetricWithin(candidate, selected, 'continuationWorst', 2000000)
      && tacticalMetricWithin(candidate, selected, 'continuationTailRisk', 2000000);
  }
  if (proofType === 'active-prime') {
    const delta = structuralIntegrityDeltas(candidate, selected);
    // Only the single worst continuation sample may consume the larger
    // structural allowance. Expected and lower-tail continuation stay within
    // their tight envelopes below, so a large prime cannot hide broad damage.
    const continuationWorstTolerance = Math.min(
      120000000,
      Math.max(12000000, delta.blockRelief * 700000),
    );
    return scoreGap <= 180000000
      && tacticalMetricWithin(candidate, selected, 'expectedImpact', 5000000)
      && tacticalMetricWithin(candidate, selected, 'worstImpact', 10000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 0, 10000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryWorst', 15000000)
      && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 5000000)
      && tacticalMetricWithin(candidate, selected, 'continuationExpected', 5000000)
      && tacticalMetricWithin(
        candidate,
        selected,
        'continuationWorst',
        continuationWorstTolerance,
      )
      && tacticalMetricWithin(candidate, selected, 'continuationTailRisk', 12000000);
  }
  return scoreGap <= 40000000
    && tacticalMetricWithin(candidate, selected, 'expectedImpact', 5000000)
    && tacticalMetricWithin(candidate, selected, 'worstImpact', 8000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 10000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryWorst', 15000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 15000000)
    && tacticalMetricWithin(candidate, selected, 'continuationExpected', 8000000)
    && tacticalMetricWithin(candidate, selected, 'continuationWorst', 12000000)
    && tacticalMetricWithin(candidate, selected, 'continuationTailRisk', 12000000);
}

function prioritizeStructuralIntegrity(state, color, ranked) {
  const selected = ranked[0];
  if (
    !selected
    || homeReady(state, color)
    || isOpponentHomeReadyRaceState(state, color)
    || ranked.length < 2
  ) return ranked;
  const alternatives = ranked.filter(candidate => {
    if (candidate === selected) return false;
    const proofType = structuralIntegrityProofType(candidate, selected);
    return hasStructuralIntegrityEnvelope(candidate, selected, proofType);
  });
  if (!alternatives.length) return ranked;
  alternatives.sort((left, right) => (
    structuralIntegrityUtility(right, selected)
      - structuralIntegrityUtility(left, selected)
    || Number(right.tactical.worstImpact || 0)
      - Number(left.tactical.worstImpact || 0)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'structuralIntegrityAdjustment',
  );
  promoted[0].features.structuralIntegrityOverride = 1;
  promoted[0].features.structuralIntegrityProofType = structuralIntegrityProofType(
    promoted[0],
    selected,
  );
  return promoted;
}

function tacticallyEquivalentStructureGain(candidate, selected) {
  const delta = structuralIntegrityDeltas(candidate, selected);
  return delta.primeRunRelief * 45
    + delta.primeScoreRelief * 0.7
    + delta.blockRelief * 1.5
    + delta.gatewayRelief * 5
    + delta.fenceRelief * 2
    + delta.latentRelief * 3
    + delta.trapRelief * 3
    + delta.interruptionRelief * 0.5
    + delta.prospectiveRelief * 0.35;
}

function isTacticallyEquivalentBlockRescue(candidate, selected) {
  const delta = structuralIntegrityDeltas(candidate, selected);
  return delta.blockRelief >= 100
    && delta.gatewayRelief >= 0
    && Number(candidate.features.prospectiveFenceInterruptionBreak || 0)
      <= Number(selected.features.prospectiveFenceInterruptionBreak || 0) + 5;
}

export function hasTacticallyEquivalentBlockRescueEnvelope(candidate, selected) {
  if (
    !isTacticallyEquivalentBlockRescue(candidate, selected)
    || !hasBoundedFourPlyTactical(candidate)
    || !hasBoundedFourPlyTactical(selected)
  ) {
    return false;
  }
  const delta = structuralIntegrityDeltas(candidate, selected);
  const recoveryWorstTolerance = Math.min(
    45000000,
    Math.max(0, delta.blockRelief) * 400000,
  );
  // A verified block gain can offset one rare worst-frontier branch, but the
  // cap is proportional to the gain and never relaxes expected/tail evidence.
  const continuationWorstTolerance = Math.min(
    90000000,
    Math.max(10000000, delta.blockRelief * 800000),
  );
  return tacticalMetricWithin(candidate, selected, 'expectedImpact', 3000000)
    && tacticalMetricWithin(candidate, selected, 'worstImpact', 3000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 5000000)
    && tacticalMetricWithin(
      candidate,
      selected,
      'recoveryWorst',
      recoveryWorstTolerance,
    )
    && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 10000000)
    && tacticalMetricWithin(candidate, selected, 'continuationExpected', 5000000)
    && tacticalMetricWithin(
      candidate,
      selected,
      'continuationWorst',
      continuationWorstTolerance,
    )
    && tacticalMetricWithin(candidate, selected, 'continuationTailRisk', 10000000);
}

function hasTacticallyEquivalentStructuralProof(candidate, selected) {
  const blockRescue = hasTacticallyEquivalentBlockRescueEnvelope(candidate, selected);
  const primeRetention = hasTacticallyEquivalentPrimeRetentionEnvelope(candidate, selected);
  return blockRescue || primeRetention;
}

export function hasTacticallyEquivalentPrimeRetentionEnvelope(candidate, selected) {
  const delta = structuralIntegrityDeltas(candidate, selected);
  return delta.primeScoreRelief >= 100
    && hasBoundedFourPlyTactical(candidate)
    && hasBoundedFourPlyTactical(selected)
    && tacticalMetricWithin(candidate, selected, 'expectedImpact', 3000000)
    && tacticalMetricWithin(candidate, selected, 'worstImpact', 3000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 0, 8000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryWorst', 0, 20000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 10000000)
    && tacticalMetricWithin(candidate, selected, 'continuationExpected', 5000000)
    && tacticalMetricWithin(candidate, selected, 'continuationWorst', 10000000)
    && tacticalMetricWithin(candidate, selected, 'continuationTailRisk', 10000000);
}

export function prioritizeTacticallyEquivalentStructure(state, color, ranked) {
  const selected = ranked[0];
  if (!selected || homeReady(state, color) || ranked.length < 2) return ranked;
  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && hasBoundedFourPlyTactical(candidate)
    && hasBoundedFourPlyTactical(selected)
    && hasTacticallyEquivalentStructuralProof(candidate, selected)
    && scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - (
      isTacticallyEquivalentBlockRescue(candidate, selected) ? 24000000 : 22000000
    )
    && Number(candidate.features.resultSafetyAfter || 0)
      >= Number(selected.features.resultSafetyAfter || 0)
    && Number(candidate.features.headGain || 0)
      >= Number(selected.features.headGain || 0)
    && Number(candidate.features.outsideReduction || 0)
      >= Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.outsidePipGain || 0)
      >= Number(selected.features.outsidePipGain || 0)
    && Number(candidate.features.startZoneReduction || 0)
      >= Number(selected.features.startZoneReduction || 0)
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + 1
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0)
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0) - 3000000
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0) - 3000000
  ));
  if (!alternatives.length) return ranked;
  alternatives.sort((left, right) => (
    tacticallyEquivalentStructureGain(right, selected)
      - tacticallyEquivalentStructureGain(left, selected)
    || Number(right.tactical.recoveryExpected || 0)
      - Number(left.tactical.recoveryExpected || 0)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'tacticalStructureAdjustment',
  );
  promoted[0].features.tacticalStructureOverride = 1;
  return promoted;
}

function isBoundedLateHomeEntryAlternative(state, color, candidate, selected) {
  const features = candidate?.features || {};
  const baseline = selected?.features || {};
  const advancedMetricsAvailable = [
    'trapBefore',
    'fenceClosureBefore',
    'latentFenceExposureBefore',
    'prospectiveFenceExtensionBefore',
    'opponentFenceRunBefore',
  ].every(key => Object.prototype.hasOwnProperty.call(baseline, key));
  if (
    !advancedMetricsAvailable
    || outsideHomeCount(state, color) < 1
    || outsideHomeCount(state, color) > 4
    || headCheckers(state, color) !== 0
    || headCheckers(state, opponentOf(color)) !== 0
    || opponentTrapRisk(state, color) > 24
    || escapeGatewayRisk(state, color) > 12
    || Number(baseline.trapBefore || 0) > 24
    || Number(baseline.fenceClosureBefore || 0) > 0
    || Number(baseline.opponentFenceRunBefore || 0) > 3
    // This is a bounded late-route policy, not a declaration that contact has
    // ended. Mild latent pressure is allowed only when every structural metric
    // below is unchanged and the all-dice three-ply envelope corroborates
    // the entry.
    || Number(baseline.latentFenceExposureBefore || 0) > 120
    || Number(baseline.prospectiveFenceExtensionBefore || 0) !== 0
    || !hasCompleteThreePlyTactical(candidate)
    || !hasCompleteThreePlyTactical(selected)
  ) {
    return false;
  }

  const structureIsUnchanged = Number(features.trapDelta || 0)
      >= Number(baseline.trapDelta || 0)
    && Number(features.fenceClosureDelta || 0)
      >= Number(baseline.fenceClosureDelta || 0)
    && Number(features.escapeGatewayDelta || 0)
      >= Number(baseline.escapeGatewayDelta || 0)
    && Number(features.latentFenceExposureDelta || 0)
      >= Number(baseline.latentFenceExposureDelta || 0)
    && Number(features.prospectiveFenceExtensionDelta || 0)
      >= Number(baseline.prospectiveFenceExtensionDelta || 0)
    && Number(features.primeRunAfter || 0)
      >= Number(baseline.primeRunAfter || 0)
    && Number(features.primeScoreAfter || 0)
      >= Number(baseline.primeScoreAfter || 0)
    && Number(features.opponentMoveBlockAfter || 0)
      >= Number(baseline.opponentMoveBlockAfter || 0)
    && Number(features.maxRouteTowerAfter || 0)
      <= Number(baseline.maxRouteTowerAfter || 0)
    && Number(features.resultSafetyAfter || 0)
      >= Number(baseline.resultSafetyAfter || 0);
  if (!structureIsUnchanged) return false;

  const progressIsComparable = Number(features.outsideReduction || 0)
      >= Number(baseline.outsideReduction || 0)
    && Number(features.homeEntryMoves || 0)
      >= Number(baseline.homeEntryMoves || 0)
    && Number(features.headGain || 0) >= Number(baseline.headGain || 0)
    && Number(features.startZoneReduction || 0)
      >= Number(baseline.startZoneReduction || 0);
  if (!progressIsComparable) return false;

  // Do not use the representative continuation frontier as a hard override.
  // Primary/recovery cover every dice outcome within their bounded reply
  // beams; their three-ply envelope must reject a materially worse tail.
  return scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 22000000
    && tacticalMetricWithin(candidate, selected, 'expectedImpact', 2000000)
    && tacticalMetricWithin(candidate, selected, 'worstImpact', 2000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryExpected', 0)
    && tacticalMetricWithin(candidate, selected, 'recoveryWorst', 12000000)
    && tacticalMetricWithin(candidate, selected, 'recoveryTailRisk', 8000000);
}

function prioritizeAvoidableHomeShuffle(state, color, ranked) {
  const selected = ranked[0];
  if (
    !selected
    || homeReady(state, color)
    || Number(selected.features.avoidableHomeShuffleMoves || 0) <= 0
  ) {
    return ranked;
  }
  const alternatives = ranked.filter(candidate => (
    candidate !== selected
    && Number(candidate.features.avoidableHomeShuffleMoves || 0)
      < Number(selected.features.avoidableHomeShuffleMoves || 0)
    && Number(candidate.features.homeShuffleMoves || 0)
      < Number(selected.features.homeShuffleMoves || 0)
    && isBoundedLateHomeEntryAlternative(state, color, candidate, selected)
  ));
  if (!alternatives.length) return ranked;
  alternatives.sort((left, right) => (
    Number(left.features.avoidableHomeShuffleMoves || 0)
      - Number(right.features.avoidableHomeShuffleMoves || 0)
    || Number(right.features.outsidePipGain || 0)
      - Number(left.features.outsidePipGain || 0)
    || Number(right.tactical.worstImpact || 0)
      - Number(left.tactical.worstImpact || 0)
    || Number(right.score) - Number(left.score)
  ));
  const promoted = promoteCandidate(
    ranked,
    alternatives[0],
    'avoidableHomeShuffleAdjustment',
  );
  promoted[0].features.avoidableHomeShuffleOverride = 1;
  return promoted;
}

function verifiedDeepSafetyGain(candidate, selected) {
  const candidateTactical = candidate.tactical || {};
  const selectedTactical = selected.tactical || {};
  return Number(candidateTactical.recoveryExpected || 0)
      - Number(selectedTactical.recoveryExpected || 0)
    + Number(candidateTactical.recoveryWorst || 0)
      - Number(selectedTactical.recoveryWorst || 0)
    + Number(candidateTactical.continuationExpected || 0)
      - Number(selectedTactical.continuationExpected || 0)
    + Number(candidateTactical.continuationWorst || 0)
      - Number(selectedTactical.continuationWorst || 0);
}

function isVerifiedDeepSafetyAlternative(state, color, candidate, selected) {
  if (!hasBoundedFourPlyTactical(candidate) || !hasBoundedFourPlyTactical(selected)) {
    return false;
  }
  const candidateFeatures = candidate.features || {};
  const selectedFeatures = selected.features || {};
  const candidateTactical = candidate.tactical || {};
  const selectedTactical = selected.tactical || {};
  const earlyResultSafetyTolerance = offCount(state, opponentOf(color)) === 0 ? 1 : 0;
  const progressIsPreserved = Number(candidateFeatures.headGain || 0)
      >= Number(selectedFeatures.headGain || 0)
    && Number(candidateFeatures.outsideReduction || 0)
      >= Number(selectedFeatures.outsideReduction || 0)
    && Number(candidateFeatures.outsidePipGain || 0)
      >= Number(selectedFeatures.outsidePipGain || 0)
    && Number(candidateFeatures.startZoneReduction || 0)
      >= Number(selectedFeatures.startZoneReduction || 0) - earlyResultSafetyTolerance
    && Number(candidateFeatures.resultSafetyAfter || 0)
      >= Number(selectedFeatures.resultSafetyAfter || 0)
    && Number(candidateFeatures.homeShuffleMoves || 0)
      <= Number(selectedFeatures.homeShuffleMoves || 0)
    && Number(candidateFeatures.maxRouteTowerAfter || 0)
      <= Number(selectedFeatures.maxRouteTowerAfter || 0)
    && Number(candidateFeatures.primeRunAfter || 0)
      >= Number(selectedFeatures.primeRunAfter || 0) - 1;
  if (!progressIsPreserved) return false;

  const directRecoveryProof = Number(candidateTactical.recoveryExpected || 0)
      >= Number(selectedTactical.recoveryExpected || 0) + 8000000
    && Number(candidateTactical.recoveryWorst || 0)
      >= Number(selectedTactical.recoveryWorst || 0) + 75000000;
  const corroboratedContinuationProof = Number(candidateTactical.recoveryExpected || 0)
      >= Number(selectedTactical.recoveryExpected || 0) + 6000000
    && Number(candidateTactical.recoveryWorst || 0)
      >= Number(selectedTactical.recoveryWorst || 0) + 20000000
    && Number(candidateTactical.continuationExpected || 0)
      >= Number(selectedTactical.continuationExpected || 0) + 30000000
    && Number(candidateTactical.continuationWorst || 0)
      >= Number(selectedTactical.continuationWorst || 0) + 60000000
    && Number(candidateFeatures.trapDelta || 0)
      >= Number(selectedFeatures.trapDelta || 0)
    && Number(candidateFeatures.fenceClosureDelta || 0)
      >= Number(selectedFeatures.fenceClosureDelta || 0)
    && Number(candidateFeatures.escapeGatewayDelta || 0)
      >= Number(selectedFeatures.escapeGatewayDelta || 0) - 1
    && Number(candidateFeatures.latentFenceExposureDelta || 0)
      >= Number(selectedFeatures.latentFenceExposureDelta || 0);

  return Number(candidateTactical.expectedImpact || 0)
      >= Number(selectedTactical.expectedImpact || 0) - 12000000
    && Number(candidateTactical.worstImpact || 0)
      >= Number(selectedTactical.worstImpact || 0) - 12000000
    && (directRecoveryProof || corroboratedContinuationProof)
    && Number(candidateTactical.recoveryTailRisk || 0)
      >= Number(selectedTactical.recoveryTailRisk || 0) - 25000000
    && Number(candidateTactical.continuationExpected || 0)
      >= Number(selectedTactical.continuationExpected || 0) - 2000000
    && Number(candidateTactical.continuationWorst || 0)
      >= Number(selectedTactical.continuationWorst || 0) - 5000000
    && Number(candidateTactical.continuationTailRisk || 0)
      >= Number(selectedTactical.continuationTailRisk || 0) - 5000000;
}

function isAnalyzedProspectiveFenceAnchorSafety(candidate, selected) {
  const candidateFeatures = candidate?.features || {};
  const selectedFeatures = selected?.features || {};
  const candidateTactical = candidate?.tactical;
  const selectedTactical = selected?.tactical;
  if (
    !hasBoundedFourPlyTactical(candidate)
    || !hasBoundedFourPlyTactical(selected)
    || Number(candidateFeatures.prospectiveFenceExtensionAfter || 0)
      > Number(selectedFeatures.prospectiveFenceExtensionAfter || 0) - 40
    || scoreWithoutExperience(candidate) < scoreWithoutExperience(selected) - 18000000
  ) {
    return false;
  }

  const progressIsPreserved = Number(candidateFeatures.headGain || 0)
      >= Number(selectedFeatures.headGain || 0)
    && Number(candidateFeatures.outsideReduction || 0)
      >= Number(selectedFeatures.outsideReduction || 0)
    && Number(candidateFeatures.outsidePipGain || 0)
      >= Number(selectedFeatures.outsidePipGain || 0)
    && Number(candidateFeatures.startZoneReduction || 0)
      >= Number(selectedFeatures.startZoneReduction || 0)
    && Number(candidateFeatures.resultSafetyAfter || 0)
      >= Number(selectedFeatures.resultSafetyAfter || 0)
    && Number(candidateFeatures.missedKoksRescue || 0)
      <= Number(selectedFeatures.missedKoksRescue || 0)
    && Number(candidateFeatures.homeShuffleMoves || 0)
      <= Number(selectedFeatures.homeShuffleMoves || 0)
    && Number(candidateFeatures.maxRouteTowerAfter || 0)
      <= Number(selectedFeatures.maxRouteTowerAfter || 0) + 1
    && Number(candidateFeatures.primeRunAfter || 0)
      >= Number(selectedFeatures.primeRunAfter || 0)
    && Number(candidateFeatures.trapDelta || 0)
      >= Number(selectedFeatures.trapDelta || 0) - 1
    && Number(candidateFeatures.fenceClosureDelta || 0)
      >= Number(selectedFeatures.fenceClosureDelta || 0) - 1
    && Number(candidateFeatures.prospectiveFenceInterruptionBreak || 0)
      <= Number(selectedFeatures.prospectiveFenceInterruptionBreak || 0) + 5
    && Number(candidateFeatures.escapeGatewayDelta || 0)
      >= Number(selectedFeatures.escapeGatewayDelta || 0) - 2
    && Number(candidateFeatures.opponentMoveBlockGain || 0)
      >= Number(selectedFeatures.opponentMoveBlockGain || 0) - 8
    && Number(candidateFeatures.headLandingBreak || 0)
      <= Number(selectedFeatures.headLandingBreak || 0) + 12;
  if (!progressIsPreserved) return false;

  return Number(candidateTactical.expectedImpact || 0)
      >= Number(selectedTactical.expectedImpact || 0) - 3000000
    && Number(candidateTactical.worstImpact || 0)
      >= Number(selectedTactical.worstImpact || 0) - 5000000
    && Number(candidateTactical.recoveryExpected || 0)
      >= Number(selectedTactical.recoveryExpected || 0) + 10000000
    && Number(candidateTactical.recoveryWorst || 0)
      >= Number(selectedTactical.recoveryWorst || 0) + 5000000
    && Number(candidateTactical.recoveryTailRisk || 0)
      >= Number(selectedTactical.recoveryTailRisk || 0) + 5000000
    && Number(candidateTactical.continuationExpected || 0)
      >= Number(selectedTactical.continuationExpected || 0) + 50000000
    && Number(candidateTactical.continuationWorst || 0)
      >= Number(selectedTactical.continuationWorst || 0) + 75000000
    && Number(candidateTactical.continuationTailRisk || 0)
      >= Number(selectedTactical.continuationTailRisk || 0) + 50000000;
}

function isAnalyzedProspectiveFenceInterruption(state, color, candidate, selected) {
  const candidateFeatures = candidate?.features || {};
  const selectedFeatures = selected?.features || {};
  const candidateTactical = candidate?.tactical;
  const selectedTactical = selected?.tactical;
  if (
    !candidateTactical
    || !selectedTactical
    || Number(selectedFeatures.prospectiveFenceInterruptionBreak || 0) < 80
    || Number(candidateFeatures.prospectiveFenceInterruptionBreak || 0) > 5
    || Number(candidateFeatures.prospectiveFenceExtensionDelta || 0) < 0
    || Number(candidateFeatures.prospectiveFenceExtensionDelta || 0)
      < Number(selectedFeatures.prospectiveFenceExtensionDelta || 0) + 80
    || Number(candidateFeatures.prospectiveFenceExtensionAfter || 0)
      > Number(selectedFeatures.prospectiveFenceExtensionAfter || 0) - 80
    || Number(candidate.baseScore || 0) < Number(selected.baseScore || 0)
  ) {
    return false;
  }

  if (!hasBoundedFourPlyTactical(candidate) || !hasBoundedFourPlyTactical(selected)) {
    return false;
  }

  const progressIsPreserved = Number(candidateFeatures.headGain || 0)
      >= Number(selectedFeatures.headGain || 0)
    && Number(candidateFeatures.outsideReduction || 0)
      >= Number(selectedFeatures.outsideReduction || 0)
    && Number(candidateFeatures.outsidePipGain || 0)
      >= Number(selectedFeatures.outsidePipGain || 0)
    && Number(candidateFeatures.startZoneReduction || 0)
      >= Number(selectedFeatures.startZoneReduction || 0)
    && Number(candidateFeatures.resultSafetyAfter || 0)
      >= Number(selectedFeatures.resultSafetyAfter || 0)
    && Number(candidateFeatures.missedKoksRescue || 0)
      <= Number(selectedFeatures.missedKoksRescue || 0)
    && Number(candidateFeatures.homeShuffleMoves || 0)
      <= Number(selectedFeatures.homeShuffleMoves || 0)
    && Number(candidateFeatures.maxRouteTowerAfter || 0)
      <= Number(selectedFeatures.maxRouteTowerAfter || 0)
    && Number(candidateFeatures.primeRunAfter || 0)
      >= Number(selectedFeatures.primeRunAfter || 0)
    && Number(candidateFeatures.trapDelta || 0)
      >= Number(selectedFeatures.trapDelta || 0) - 1
    && Number(candidateFeatures.fenceClosureDelta || 0)
      >= Number(selectedFeatures.fenceClosureDelta || 0) - 1
    && Number(candidateFeatures.escapeGatewayDelta || 0)
      >= Number(selectedFeatures.escapeGatewayDelta || 0) - 2
    && Number(candidateFeatures.opponentMoveBlockGain || 0)
      >= Number(selectedFeatures.opponentMoveBlockGain || 0) - 2
    && Number(candidateFeatures.headLandingBreak || 0)
      <= Number(selectedFeatures.headLandingBreak || 0) + 18;
  if (!progressIsPreserved) return false;

  return Number(candidateTactical.expectedImpact || 0)
      >= Number(selectedTactical.expectedImpact || 0) - 3000000
    && Number(candidateTactical.worstImpact || 0)
      >= Number(selectedTactical.worstImpact || 0) - 5000000
    && Number(candidateTactical.recoveryExpected || 0)
      >= Number(selectedTactical.recoveryExpected || 0) - 5000000
    && Number(candidateTactical.recoveryWorst || 0)
      >= Number(selectedTactical.recoveryWorst || 0) - 25000000
    && Number(candidateTactical.recoveryTailRisk || 0)
      >= Number(selectedTactical.recoveryTailRisk || 0) - 5000000
    && Number(candidateTactical.continuationExpected || 0)
      >= Number(selectedTactical.continuationExpected || 0) + 5000000
    && Number(candidateTactical.continuationWorst || 0)
      >= Number(selectedTactical.continuationWorst || 0) - 5000000
    && Number(candidateTactical.continuationTailRisk || 0)
      >= Number(selectedTactical.continuationTailRisk || 0) + 5000000;
}

function safetyParetoFrontier(ranked) {
  return ranked.filter(candidate => !ranked.some(other => (
    other !== candidate
    && safetyDominates(other, candidate)
  )));
}

function safetyFenceCandidatePool(ranked, selected) {
  return Array.from(new Set([
    ...safetyParetoFrontier(ranked),
    ...ranked.filter(candidate => (
      candidate !== selected
      && isPlausibleLatentRearFenceEscape(candidate, selected)
    )),
  ]));
}

function safetyDominates(left, right) {
  const leftTrap = Number(left.features.trapDelta) || 0;
  const rightTrap = Number(right.features.trapDelta) || 0;
  const leftFence = Number(left.features.fenceClosureDelta) || 0;
  const rightFence = Number(right.features.fenceClosureDelta) || 0;
  const leftGateway = Number(left.features.escapeGatewayDelta) || 0;
  const rightGateway = Number(right.features.escapeGatewayDelta) || 0;
  const leftLatent = Number(left.features.latentFenceExposureDelta) || 0;
  const rightLatent = Number(right.features.latentFenceExposureDelta) || 0;
  return leftTrap >= rightTrap
    && leftFence >= rightFence
    && leftGateway >= rightGateway
    && leftLatent >= rightLatent
    && (
      leftTrap > rightTrap
      || leftFence > rightFence
      || leftGateway > rightGateway
      || leftLatent > rightLatent
    );
}

function fenceEscapeUtility(candidate) {
  return (Number(candidate.features.trapDelta) || 0) * 2
    + (Number(candidate.features.fenceClosureDelta) || 0)
    + (Number(candidate.features.escapeGatewayDelta) || 0) * 4
    + (Number(candidate.features.latentFenceExposureDelta) || 0) * 6;
}

function newlyBlockedOpponentHeadLanding(state, color, candidate, selected) {
  if (!candidate?.after || !selected?.after) return false;
  const opponent = opponentOf(color);
  const landingPoints = new Set(pathFor(opponent).slice(1, 7).map(Number));
  return candidate.sequence?.some(move => {
    const target = Number(move.to);
    return !move.bearOff
      && landingPoints.has(target)
      && colorAt(candidate.after, target) === color
      && colorAt(selected.after, target) !== color;
  });
}

function hasFiniteTacticalMetrics(candidate, keys) {
  return keys.every((key) => (
    candidate?.tactical?.[key] !== null
    && candidate?.tactical?.[key] !== undefined
    && Number.isFinite(Number(candidate.tactical[key]))
  ));
}

export function isPlausibleContestedOpponentHeadExit(state, color, candidate, selected) {
  const opponent = opponentOf(color);
  return headCheckers(state, opponent) >= 4
    && newlyBlockedOpponentHeadLanding(state, color, candidate, selected)
    && Number(candidate.features.outsideReduction || 0)
      > Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0)
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.headLandingBreak || 0)
      <= Number(selected.features.headLandingBreak || 0)
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0) - 1
    && scoreWithoutExperience(candidate) >= (
      scoreWithoutExperience(selected) - CONTESTED_HEAD_EXIT_SCORE_TOLERANCE
    );
}

export function isAnalyzedContestedOpponentHeadExit(state, color, candidate, selected) {
  if (
    !hasBoundedFourPlyTactical(candidate)
    || !hasBoundedFourPlyTactical(selected)
    || !isPlausibleContestedOpponentHeadExit(state, color, candidate, selected)
    || !hasFiniteTacticalMetrics(candidate, [
      'plies',
      'expectedImpact',
      'worstImpact',
      'recoveryTailRisk',
      'recoveryWorst',
      'continuationTailRisk',
      'continuationWorst',
    ])
    || !hasFiniteTacticalMetrics(selected, [
      'plies',
      'expectedImpact',
      'worstImpact',
      'recoveryTailRisk',
      'recoveryWorst',
      'continuationTailRisk',
      'continuationWorst',
    ])
  ) {
    return false;
  }
  return Number(candidate.tactical.plies || 0) === Number(selected.tactical.plies || 0)
    && Number(candidate.tactical.plies || 0) >= 4
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0) + 10000000
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0) + 30000000
    && Number(candidate.tactical.recoveryTailRisk || 0)
      + Number(candidate.tactical.continuationTailRisk || 0)
      >= Number(selected.tactical.recoveryTailRisk || 0)
        + Number(selected.tactical.continuationTailRisk || 0) + 30000000
    && Number(candidate.tactical.recoveryWorst || 0)
      + Number(candidate.tactical.continuationWorst || 0)
      >= Number(selected.tactical.recoveryWorst || 0)
        + Number(selected.tactical.continuationWorst || 0) + 30000000
    && Number(candidate.tactical.continuationTailRisk || 0)
      >= Number(selected.tactical.continuationTailRisk || 0) + 10000000
    && Number(candidate.tactical.continuationWorst || 0)
      >= Number(selected.tactical.continuationWorst || 0) + 15000000;
}

export function isPlausibleImminentHeadFenceAnchor(state, color, candidate, selected) {
  const headRemaining = headCheckers(state, color);
  const fenceRun = immediateHeadFenceRun(state, color);
  const head = headPoint(color);
  const anchorsBeyondFence = candidate.sequence?.some(move => (
    Number(move.from) === Number(head)
    && pathPos(color, Number(move.to)) === fenceRun + 1
  ));
  return headRemaining >= 3
    && headRemaining <= 6
    && fenceRun >= 3
    && fenceRun <= 5
    && Number(selected.features.headGain || 0) === 0
    && Number(candidate.features.headGain || 0) > 0
    && anchorsBeyondFence
    && Number(candidate.features.latentFenceExposureDelta || 0)
      >= Number(selected.features.latentFenceExposureDelta || 0) + 24
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.primeRunAfter || 0)
      >= Number(selected.features.primeRunAfter || 0)
    && Number(candidate.features.fenceClosureDelta || 0) >= -4
    && Number(candidate.features.escapeGatewayDelta || 0)
      >= Number(selected.features.escapeGatewayDelta || 0) - 4
    && Number(candidate.features.headLandingBreak || 0)
      <= Number(selected.features.headLandingBreak || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + 1
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && (
      Number(candidate.features.fenceEscapeTacticalReservation || 0) > 0
      || scoreWithoutExperience(candidate) >= (
        scoreWithoutExperience(selected) - IMMINENT_HEAD_FENCE_SCORE_TOLERANCE
      )
    );
}

export function isAnalyzedImminentHeadFenceAnchor(state, color, candidate, selected) {
  if (
    !hasBoundedFourPlyTactical(candidate)
    || !hasBoundedFourPlyTactical(selected)
    || !isPlausibleImminentHeadFenceAnchor(state, color, candidate, selected)
    || !hasFiniteTacticalMetrics(candidate, [
      'plies',
      'continuationTailRisk',
      'continuationWorst',
    ])
    || !hasFiniteTacticalMetrics(selected, [
      'plies',
      'continuationTailRisk',
      'continuationWorst',
    ])
  ) {
    return false;
  }
  const completeReservation = Number(candidate.features.fenceEscapeTacticalReservation || 0) > 0;
  return Number(candidate.tactical.plies || 0) === Number(selected.tactical.plies || 0)
    && Number(candidate.tactical.plies || 0) >= 4
    && (
      completeReservation
      || (
        Number(candidate.tactical.continuationTailRisk || 0)
          >= Number(selected.tactical.continuationTailRisk || 0)
        && Number(candidate.tactical.continuationWorst || 0)
          >= Number(selected.tactical.continuationWorst || 0)
      )
    );
}

function isPlausibleCriticalHeadFenceEscape(state, color, candidate, selected) {
  return headCheckers(state, color) >= 4
    && Number(selected.features.opponentFenceRunBefore || 0) >= 2
    && Number(selected.features.fenceClosureDelta || 0) < 0
    && Number(candidate.features.fenceClosureDelta || 0) >= 0
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.escapeGatewayDelta || 0)
      >= Number(selected.features.escapeGatewayDelta || 0) - 4
    && Number(candidate.features.headGain || 0)
      >= Number(selected.features.headGain || 0)
    && Number(candidate.features.headLandingBreak || 0) <= 70
    && Number(candidate.features.primeRunAfter || 0) >= 1;
}

function isCriticalHeadFenceEscape(state, color, candidate, selected) {
  if (
    !candidate.tactical
    || !selected.tactical
    || !isPlausibleCriticalHeadFenceEscape(state, color, candidate, selected)
  ) {
    return false;
  }
  return Number(candidate.tactical.plies || 0) === Number(selected.tactical.plies || 0)
    && Number(candidate.tactical.expectedImpact) >= (
      Number(selected.tactical.expectedImpact) - 15000000
    )
    && Number(candidate.tactical.worstImpact) >= (
      Number(selected.tactical.worstImpact) - 15000000
    );
}

function isLatentRearFenceEscape(candidate, selected) {
  if (
    !candidate?.tactical
    || !selected?.tactical
    || !isPlausibleLatentRearFenceEscape(candidate, selected)
  ) {
    return false;
  }
  return Number(candidate.tactical.expectedImpact) >= (
      Number(selected.tactical.expectedImpact) - 10000000
    )
    && Number(candidate.tactical.worstImpact) >= (
      Number(selected.tactical.worstImpact) - 15000000
    );
}

function isPlausibleLatentRearFenceEscape(candidate, selected) {
  return Number(candidate.features.startZoneReduction || 0)
    > Number(selected.features.startZoneReduction || 0)
    && Number(candidate.features.latentFenceExposureDelta || 0)
      > Number(selected.features.latentFenceExposureDelta || 0)
    && Number(candidate.features.escapeGatewayDelta || 0)
      >= Number(selected.features.escapeGatewayDelta || 0)
    && Number(candidate.features.outsideReduction || 0)
      >= Number(selected.features.outsideReduction || 0)
    && preservesLatentEscapePrime(candidate, selected)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + 1
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && scoreWithoutExperience(candidate) >= (
      scoreWithoutExperience(selected) - LATENT_REAR_ESCAPE_SCORE_TOLERANCE
    );
}

function preservesLatentEscapePrime(candidate, selected) {
  const candidateRun = Number(candidate.features.primeRunAfter || 0);
  const selectedRun = Number(selected.features.primeRunAfter || 0);
  if (candidateRun >= selectedRun) return true;

  const primeRunBefore = Math.max(
    Number(candidate.features.primeRunBefore || 0),
    Number(selected.features.primeRunBefore || 0),
  );
  const activeBlockingPrime = primeRunBefore >= 4
    && Number(candidate.features.primeScoreBefore || 0) > 0
    && Number(candidate.features.opponentMoveBlockBefore || 0) > 0;
  // Shortening an active four by one is eligible for rear-escape analysis only
  // when it clears the exposed start zone without worsening our static safety.
  // This is coverage, not a final override: reply and deep vetoes still apply.
  const clearsExposedFourPrimeRear = primeRunBefore === 4
    && candidateRun >= 3
    && isFourPrimeSelfEscape(candidate.features)
    && candidate.features.latentFenceExposureBefore >= 24
    && candidate.features.latentFenceExposureDelta > 0
    && candidate.features.startZoneReduction > 0
    && candidate.features.resultSafetyAfter > candidate.features.resultSafetyBefore;
  if (activeBlockingPrime && clearsExposedFourPrimeRear) return true;
  return !activeBlockingPrime && candidateRun >= Math.max(1, selectedRun - 1);
}

function scoreWithoutExperience(candidate) {
  return Number(candidate.score)
    - Number(candidate.experienceAdjustment || 0)
    - Number(candidate.features?.policyPromotionAdjustment || 0);
}

function prioritizeExperienceWithinSafetyEnvelope(ranked, coldSelected) {
  if (!coldSelected || ranked.length < 2) return ranked;
  const byLearnedScore = [...ranked].sort((left, right) => right.score - left.score);
  const learnedSelected = byLearnedScore[0];
  const safeCandidates = byLearnedScore.filter(candidate => (
    isExperienceSafeAlternative(candidate, coldSelected)
  ));
  if (!safeCandidates.includes(coldSelected)) safeCandidates.push(coldSelected);
  const safeSet = new Set(safeCandidates);
  safeCandidates.sort((left, right) => right.score - left.score);
  if (learnedSelected !== safeCandidates[0] && !safeSet.has(learnedSelected)) {
    learnedSelected.features.experienceSafetyRejected = 1;
    coldSelected.features.experienceSafetyBaseline = 1;
    coldSelected.features.experienceSafetyOverride = 1;
  }
  return [
    ...safeCandidates,
    ...byLearnedScore.filter(candidate => !safeSet.has(candidate)),
  ];
}

function isExperienceSafeAlternative(candidate, baseline) {
  if (candidate === baseline) return true;
  const features = candidate.features || {};
  const base = baseline.features || {};
  const candidateTactical = candidate.tactical || {};
  const baselineTactical = baseline.tactical || {};
  return scoreWithoutExperience(candidate) >= scoreWithoutExperience(baseline) - 18000000
    && Number(features.resultSafetyAfter || 0) >= Number(base.resultSafetyAfter || 0)
    && Number(features.missedKoksRescue || 0) <= Number(base.missedKoksRescue || 0)
    && Number(features.headGain || 0) >= Number(base.headGain || 0)
    && Number(features.startZoneReduction || 0) >= Number(base.startZoneReduction || 0)
    && Number(features.outsideReduction || 0) >= Number(base.outsideReduction || 0)
    && Number(features.outsidePipGain || 0) >= Number(base.outsidePipGain || 0)
    && Number(features.homeShuffleMoves || 0) <= Number(base.homeShuffleMoves || 0)
    && Number(features.avoidableHomeShuffleMoves || 0)
      <= Number(base.avoidableHomeShuffleMoves || 0)
    && Number(features.primeRunAfter || 0) >= Number(base.primeRunAfter || 0)
    && Number(features.primeScoreAfter || 0) >= Number(base.primeScoreAfter || 0) - 1
    && Number(features.maxRouteTowerAfter || 0) <= Number(base.maxRouteTowerAfter || 0) + 1
    && Number(features.trapDelta || 0) >= Number(base.trapDelta || 0) - 2
    && Number(features.fenceClosureDelta || 0) >= Number(base.fenceClosureDelta || 0) - 2
    && Number(features.escapeGatewayDelta || 0) >= Number(base.escapeGatewayDelta || 0) - 4
    && Number(features.latentFenceExposureDelta || 0)
      >= Number(base.latentFenceExposureDelta || 0) - 2
    && Number(features.prospectiveFenceInterruptionBreak || 0)
      <= Number(base.prospectiveFenceInterruptionBreak || 0) + 5
    && Number(features.prospectiveFenceExtensionDelta || 0)
      >= Number(base.prospectiveFenceExtensionDelta || 0) - 5
    && Number(features.opponentHeadFreedomDelta || 0)
      >= Number(base.opponentHeadFreedomDelta || 0) - 2
    && Number(features.opponentMoveBlockAfter || 0)
      >= Number(base.opponentMoveBlockAfter || 0) - 10
    && Number(features.headLandingBreak || 0) <= Number(base.headLandingBreak || 0) + 12
    && Number(candidate.experience?.riskSignal || 0)
      <= Number(baseline.experience?.riskSignal || 0) + 0.75
    && Number(candidate.experience?.mistakeSeverity || 0)
      <= Number(baseline.experience?.mistakeSeverity || 0) + 0.75
    && Number(candidateTactical.expectedImpact || 0)
      >= Number(baselineTactical.expectedImpact || 0) - 8000000
    && Number(candidateTactical.worstImpact || 0)
      >= Number(baselineTactical.worstImpact || 0) - 15000000;
}

export function annotateAvoidableHomeShuffles(ranked, state = null, color = null) {
  ranked.forEach((candidate) => {
    const homeShuffleMoves = Math.max(
      0,
      Number(candidate.features.homeShuffleMoves) || 0,
    );
    if (!homeShuffleMoves) {
      candidate.features.avoidableHomeShuffleMoves = 0;
      return;
    }

    const alternatives = ranked.filter((other) => {
      const directReplacement = state && color
        ? isDirectLateHomeEntryReplacement(state, color, other, candidate)
        : false;
      return other !== candidate
      && Number(other.features.homeShuffleMoves || 0) < homeShuffleMoves
      && (directReplacement || (
        Number(other.features.outsideReduction || 0)
        >= Number(candidate.features.outsideReduction || 0)
      && Number(other.features.outsidePipGain || 0)
        >= Number(candidate.features.outsidePipGain || 0)
      && Number(other.features.trapDelta || 0)
        >= Number(candidate.features.trapDelta || 0)
      && Number(other.features.fenceClosureDelta || 0)
        >= Number(candidate.features.fenceClosureDelta || 0)
      && Number(other.features.escapeGatewayDelta || 0)
        >= Number(candidate.features.escapeGatewayDelta || 0)
      && Number(other.features.latentFenceExposureDelta || 0)
        >= Number(candidate.features.latentFenceExposureDelta || 0)
      && Number(other.features.routeTowerDelta || 0)
        >= Number(candidate.features.routeTowerDelta || 0)
      && Number(other.features.maxRouteTowerAfter || 0)
        <= Number(candidate.features.maxRouteTowerAfter || 0)
      && Number(other.features.headGain || 0)
        >= Number(candidate.features.headGain || 0)
      && Number(other.features.startZoneReduction || 0)
        >= Number(candidate.features.startZoneReduction || 0)
      && Number(other.features.primeRunAfter || 0)
        >= Number(candidate.features.primeRunAfter || 0)
      && Number(other.features.primeScoreAfter || 0)
        >= Number(candidate.features.primeScoreAfter || 0)
      && Number(other.features.opponentMoveBlockAfter || 0)
        >= Number(candidate.features.opponentMoveBlockAfter || 0)
      ));
    });
    const minimumNecessary = alternatives.length
      ? Math.min(...alternatives.map(other => Number(other.features.homeShuffleMoves) || 0))
      : homeShuffleMoves;
    candidate.features.avoidableHomeShuffleMoves = Math.max(
      0,
      homeShuffleMoves - minimumNecessary,
    );
  });
  return ranked;
}

export function annotateAvoidableProspectiveFenceInterruptions(state, color, ranked) {
  ranked.forEach((candidate) => {
    const breakRisk = Math.max(
      0,
      Number(candidate.features.prospectiveFenceInterruptionBreak) || 0,
    );
    if (!breakRisk) {
      candidate.features.avoidableProspectiveFenceInterruptionBreak = 0;
      return;
    }

    const alternatives = ranked.filter(other => (
      other !== candidate
      && isAnalyzedProspectiveFenceInterruption(state, color, other, candidate)
    ));
    const minimumNecessary = alternatives.length
      ? Math.min(...alternatives.map(other => (
        Math.max(0, Number(other.features.prospectiveFenceInterruptionBreak) || 0)
      )))
      : breakRisk;
    candidate.features.avoidableProspectiveFenceInterruptionBreak = Math.max(
      0,
      breakRisk - minimumNecessary,
    );
  });
  return ranked;
}

export function annotateAvoidableProspectiveFenceAnchorMisses(state, color, ranked) {
  ranked.forEach((candidate) => {
    if (homeReady(state, color)) {
      candidate.features.avoidableProspectiveFenceAnchorMiss = 0;
      return;
    }
    const alternatives = ranked.filter(other => (
      other !== candidate
      && isAnalyzedProspectiveFenceAnchorSafety(other, candidate)
    ));
    candidate.features.avoidableProspectiveFenceAnchorMiss = alternatives.length
      ? Math.max(...alternatives.map(other => Math.max(
        0,
        Number(candidate.features.prospectiveFenceExtensionAfter || 0)
          - Number(other.features.prospectiveFenceExtensionAfter || 0),
      )))
      : 0;
  });
  return ranked;
}

export function isComparableFenceEscape(candidate, selected) {
  if (!candidate?.tactical || !selected?.tactical) return false;
  const experienceSafetyOverride = isExperienceOverruledFenceEscape(candidate, selected);
  return scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected) - 260000000
    && !isDeepFenceSafetyRegression(candidate, selected)
    && (
      Number(candidate.experienceAdjustment || 0) >= (
        Number(selected.experienceAdjustment || 0) - 500000
      )
      || experienceSafetyOverride
    )
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.tactical.plies || 0) === Number(selected.tactical.plies || 0)
    && Number(candidate.tactical.expectedImpact) >= (
      Number(selected.tactical.expectedImpact) - 3000000
    )
    && Number(candidate.tactical.worstImpact) >= (
      Number(selected.tactical.worstImpact) - 30000000
    )
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0) + 1
    && Number(candidate.features.homeShuffleMoves || 0)
      <= Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.features.headLandingBreak || 0)
      <= Number(selected.features.headLandingBreak || 0) + 24;
}

export function prioritizeFirstEntryFenceDefense(state, color, ranked, weights) {
  const selected = ranked[0];
  const base = selected?.features;
  const completeReplies = candidate => candidate.tactical?.plies === 2
    && candidate.tactical.rolls === 21
    && candidate.tactical.distributionWeight === 36
    && candidate.tactical.distributionComplete === true
    && candidate.tactical.doublesExpanded === true
    && hasFiniteTacticalMetrics(candidate, ['expectedImpact', 'worstImpact']);
  if (!base || base.homeEntryMoves !== 1 || outsideHomeCount(state, color) !== 15
    || headCheckers(state, color) < 4
    || !(base.opponentFenceRunBefore >= 3 && base.fenceClosureBefore >= 12 && base.primeRunAfter >= 4)
    || !completeReplies(selected)) return ranked;

  const selectedValue = evaluateState(selected.after, color, weights);
  // Reply impacts are relative to different after-boards. Compare absolute
  // reply values before sacrificing an anchor or delaying the first entry.
  const alternatives = [];
  for (const candidate of ranked.slice(1)) {
    const features = candidate.features;
    if (features.homeEntryMoves !== 0 || features.homeShuffleMoves !== 0
      || features.headGain < base.headGain || features.outsidePipGain < base.outsidePipGain
      || features.primeRunAfter < base.primeRunAfter - 1
      || features.maxRouteTowerAfter > base.maxRouteTowerAfter
      || features.resultSafetyAfter < base.resultSafetyAfter || features.trapDelta < 0
      || features.escapeGatewayDelta < base.escapeGatewayDelta - 4 || features.headLandingBreak > 70
      || !(features.fenceClosureDelta > base.fenceClosureDelta
        && features.fenceClosureDelta >= base.fenceClosureBefore / 2
        && features.prospectiveFenceExtensionDelta > base.prospectiveFenceExtensionDelta)
      || !completeReplies(candidate)) continue;

    const value = evaluateState(candidate.after, color, weights);
    const expected = value + candidate.tactical.expectedImpact;
    const worst = value + candidate.tactical.worstImpact;
    if (expected > selectedValue + selected.tactical.expectedImpact
      && worst >= selectedValue + selected.tactical.worstImpact + 30000000) {
      alternatives.push({ candidate, expected, worst });
    }
  }
  if (!alternatives.length) return ranked;
  alternatives.sort((left, right) => right.worst - left.worst || right.expected - left.expected);
  return promoteCandidate(ranked, alternatives[0].candidate, 'firstEntryFenceDefenseAdjustment');
}

function contactFenceDefenseGain(candidate, selected) {
  return selected.features.prospectiveFenceExtensionAfter
    - candidate.features.prospectiveFenceExtensionAfter;
}

function isContactFenceDefense(color, candidate, selected) {
  const features = candidate?.features;
  const baseline = selected?.features;
  if (!features || !baseline || candidate === selected
    || features.resultSafetyAfter < baseline.resultSafetyAfter
    || features.maxRouteTowerAfter > baseline.maxRouteTowerAfter
    || features.homeShuffleMoves > baseline.homeShuffleMoves
    || features.outsidePipGain < baseline.outsidePipGain
    || features.trapDelta < Math.max(0, baseline.trapDelta - 300)
    || features.fenceClosureDelta < baseline.fenceClosureDelta
    || !(contactFenceDefenseGain(candidate, selected)
      >= Math.max(120, baseline.prospectiveFenceExtensionAfter / 2))) return false;

  // Allow one fewer home entry only when it both reduces the threat and
  // strengthens our own block. Head release still takes priority here.
  if (baseline.opponentFenceRunBefore >= 5) {
    return baseline.trapBefore >= 850
      && features.missedKoksRescue <= baseline.missedKoksRescue
      && features.homeEntryMoves === baseline.homeEntryMoves - 1
      && features.headGain >= baseline.headGain
      && features.startZoneReduction >= baseline.startZoneReduction
      && features.primeRunAfter > baseline.primeRunAfter
      && features.opponentMoveBlockAfter >= baseline.opponentMoveBlockAfter + 20
      && features.fenceClosureDelta >= baseline.fenceClosureDelta + 30
      && features.escapeGatewayDelta >= baseline.escapeGatewayDelta - 40;
  }

  // A threatened landing can justify spending the dice on the board
  // instead of taking one more checker off the head.
  return baseline.opponentFenceRunBefore >= 2
    && offCount(selected.after, opponentOf(color)) === 0
    && baseline.prospectiveFenceExtensionAfter >= 200
    && features.headGain === baseline.headGain - 1
    && features.headGain >= 0
    && features.startZoneReduction >= baseline.startZoneReduction - 2
    && features.primeRunAfter >= baseline.primeRunAfter - 1
    && features.homeEntryMoves >= baseline.homeEntryMoves
    && features.escapeGatewayDelta >= baseline.escapeGatewayDelta - 22;
}

export function reserveContactFenceDefense(state, eligible, ranked, limit = MAX_TACTICAL_CANDIDATES) {
  const selected = eligible[0];
  const rolled = state.rolled?.length ? state.rolled : state.dice;
  if (!selected || state.dice?.length !== 2 || rolled?.length !== 2
    || rolled[0] === rolled[1]) return null;
  const eligiblePositions = new Set(eligible.map(candidatePositionKey));
  // Use an open slot in the existing beam. A defensive reference may not
  // displace a distinct move that was already eligible for the search.
  const slots = Math.max(1, Math.min(MAX_TACTICAL_CANDIDATES, Math.floor(Number(limit) || MAX_TACTICAL_CANDIDATES)));
  if (eligiblePositions.size >= slots) return null;
  const alternatives = ranked.filter(candidate => (
    !eligiblePositions.has(candidatePositionKey(candidate))
    && isContactFenceDefense(state.turn, candidate, selected)
  ));
  if (!alternatives.length) return null;
  alternatives.sort((left, right) => (
    contactFenceDefenseGain(right, selected) - contactFenceDefenseGain(left, selected)
    || right.features.fenceClosureDelta - left.features.fenceClosureDelta
  ));
  const candidate = alternatives[0];
  candidate.features.fenceEscapeTacticalReservation = 1;
  return candidate;
}

export function prioritizeContactFenceDefense(color, ranked, candidate, weights) {
  const selected = ranked[0];
  if (!isContactFenceDefense(color, candidate, selected)
    || !hasBoundedFourPlyTactical(candidate) || !hasBoundedFourPlyTactical(selected)) return ranked;
  const tactic = candidate.tactical;
  const baseline = selected.tactical;
  const valueGain = evaluateState(candidate.after, color, weights)
    - evaluateState(selected.after, color, weights);
  const expectedGain = valueGain + tactic.expectedImpact - baseline.expectedImpact;
  const worstGain = valueGain + tactic.worstImpact - baseline.worstImpact;
  // Reply impacts have different starting boards. Compare absolute values,
  // and require the bounded continuation to retain the tactical margin.
  if (expectedGain < 15000000 || worstGain < 30000000
    || tactic.recoveryExpected < baseline.recoveryExpected
    || tactic.continuationExpected < baseline.continuationExpected - expectedGain
    || tactic.continuationTailRisk < baseline.continuationTailRisk - worstGain / 2) return ranked;
  return promoteCandidate(ranked, candidate, 'contactFenceDefenseAdjustment');
}

export function isDeepFenceSafetyRegression(candidate, selected) {
  const closureRegression = Number(selected.features.fenceClosureDelta || 0)
    - Number(candidate.features.fenceClosureDelta || 0);
  // A marginal utility gain cannot buy substantial closure damage when the
  // all-dice recovery or bounded continuation estimates also regress.
  return hasBoundedFourPlyTactical(candidate)
    && hasBoundedFourPlyTactical(selected)
    && closureRegression > 12
    && (
      Number(candidate.tactical.recoveryExpected || 0)
        < Number(selected.tactical.recoveryExpected || 0) - 12000000
      || Number(candidate.tactical.recoveryTailRisk || 0)
        < Number(selected.tactical.recoveryTailRisk || 0) - 12000000
      || Number(candidate.tactical.continuationWorst || 0)
        < Number(selected.tactical.continuationWorst || 0) - 5000000
      || Number(candidate.tactical.continuationTailRisk || 0)
        < Number(selected.tactical.continuationTailRisk || 0) - 5000000
    );
}

export function hasCompleteThreePlyTactical(candidate) {
  const tactical = candidate?.tactical;
  return Boolean(tactical)
    && Number(tactical.plies || 0) >= 3
    && Number(tactical.rolls || 0) === 21
    && Number(tactical.distributionWeight || 0) === 36
    && tactical.distributionComplete === true
    && tactical.doublesExpanded === true
    && Number(tactical.recoveryRolls || 0) === 21
    && Number(tactical.recoveryWeight || 0) === 36
    && tactical.recoveryDistributionComplete === true
    && hasFiniteTacticalMetrics(candidate, [
      'expectedImpact',
      'worstImpact',
      'recoveryExpected',
      'recoveryWorst',
      'recoveryTailRisk',
    ]);
}

export function hasBoundedFourPlyTactical(candidate) {
  const tactical = candidate?.tactical;
  // This is a valid representative/worst proxy model, not a claim that every
  // recovery board was expanded. Production envelopes use it conservatively.
  return hasCompleteThreePlyTactical(candidate)
    && Number(tactical.plies || 0) >= 4
    && Number(tactical.continuationRolls || 0) === 21
    && Number(tactical.continuationWeight || 0) === 36
    && tactical.continuationDistributionComplete === true
    && tactical.continuationModelComplete === true
    && tactical.continuationModelKind === 'representative-worst-proxy-v1'
    && typeof tactical.continuationApproximate === 'boolean'
    && tactical.continuationCoverageComplete === !tactical.continuationApproximate
    && Number(tactical.continuationFrontierCount || 0) >= 1
    && Number(tactical.continuationFrontierCount || 0) <= 2
    && Number(tactical.continuationTotalFrontierCount || 0)
      >= Number(tactical.continuationFrontierCount || 0)
    && Number(tactical.continuationTotalFrontierCount || 0) <= 21
    && Number(tactical.continuationFrontierWeight || 0) >= 1
    && Number(tactical.continuationFrontierWeight || 0) <= 36
    && Number(tactical.continuationTotalFrontierWeight || 0) === 36
    && Number(tactical.continuationProxyWeight || 0) === 36
    && tactical.continuationApproximate === (
      Number(tactical.continuationFrontierWeight || 0) !== 36
      || Number(tactical.continuationFrontierCount || 0)
        !== Number(tactical.continuationTotalFrontierCount || 0)
    )
    && Number(tactical.continuationWorstRecoveryFrontierWeight || 0) >= 1
    && tactical.continuationRepresentativeFrontierIncluded === true
    && tactical.continuationWorstFrontierIncluded === true
    && hasFiniteTacticalMetrics(candidate, [
      'continuationExpected',
      'continuationWorst',
      'continuationTailRisk',
    ]);
}

export function hasCompleteFourPlyTactical(candidate) {
  const tactical = candidate?.tactical;
  return hasBoundedFourPlyTactical(candidate)
    && tactical.continuationApproximate === false
    && tactical.continuationCoverageComplete === true
    && Number(tactical.continuationFrontierWeight || 0) === 36
    && Number(tactical.continuationFrontierCount || 0)
      === Number(tactical.continuationTotalFrontierCount || 0);
}

export function isExperienceOverruledFenceEscape(candidate, selected) {
  const requiredTacticalMetrics = [
    'plies',
    'expectedImpact',
    'worstImpact',
    'recoveryTailRisk',
    'recoveryWorst',
  ];
  if (
    !candidate?.tactical
    || !selected?.tactical
    || !hasFiniteTacticalMetrics(candidate, requiredTacticalMetrics)
    || !hasFiniteTacticalMetrics(selected, requiredTacticalMetrics)
  ) return false;
  return Number(candidate.features.fenceEscapeTacticalReservation || 0) > 0
    && Number(candidate.experienceAdjustment || 0)
      < Number(selected.experienceAdjustment || 0) - 500000
    && scoreWithoutExperience(candidate) >= scoreWithoutExperience(selected)
    && Number(candidate.features.outsideReduction || 0)
      >= Number(selected.features.outsideReduction || 0)
    && Number(candidate.features.latentFenceExposureDelta || 0)
      > Number(selected.features.latentFenceExposureDelta || 0)
    && Number(candidate.features.trapDelta || 0)
      >= Number(selected.features.trapDelta || 0)
    && Number(candidate.features.fenceClosureDelta || 0)
      >= Number(selected.features.fenceClosureDelta || 0)
    && Number(candidate.features.maxRouteTowerAfter || 0)
      <= Number(selected.features.maxRouteTowerAfter || 0)
    && Number(candidate.features.homeShuffleMoves || 0)
      < Number(selected.features.homeShuffleMoves || 0)
    && Number(candidate.tactical.plies || 0) === Number(selected.tactical.plies || 0)
    && Number(candidate.tactical.plies || 0) >= 4
    && Number(candidate.tactical.expectedImpact || 0)
      >= Number(selected.tactical.expectedImpact || 0) + 10000000
    && Number(candidate.tactical.worstImpact || 0)
      >= Number(selected.tactical.worstImpact || 0) + 30000000
    && Number(candidate.tactical.recoveryTailRisk || 0)
      >= Number(selected.tactical.recoveryTailRisk || 0)
    && Number(candidate.tactical.recoveryWorst || 0)
      >= Number(selected.tactical.recoveryWorst || 0);
}

function strategicSafetyAdjustment(state, color, features) {
  const opponent = opponentOf(color);
  const opponentOff = offCount(state, opponent);
  const outside = outsideHomeCount(state, color);
  let score = 0;

  score -= Math.max(0, Number(features.headLandingBreak) || 0)
    * (4200000 + headCheckers(state, color) * 620000);
  score += Number(features.opponentHeadFreedomDelta || 0)
    * (2200000 + Math.max(0, headCheckers(state, opponent) - 2) * 240000);
  if (Number(features.trapBefore || 0) > 0) {
    score += Number(features.trapDelta || 0) * (380000 + opponentOff * 70000);
    if (Number(features.trapDelta || 0) <= 0) {
      score -= Math.min(24000000, Number(features.trapBefore) * 68000);
    }
  }
  const fenceClosureDelta = Number(features.fenceClosureDelta || 0);
  const fenceClosureBefore = Number(features.fenceClosureBefore || 0);
  score += fenceClosureDelta * (fenceClosureBefore > 0 ? 950000 : 620000);
  if (fenceClosureDelta < 0) {
    score += fenceClosureDelta
      * (2400000 + Math.min(1800000, Number(features.trapBefore || 0) * 1100));
  }
  const escapeGatewayDelta = Number(features.escapeGatewayDelta || 0);
  if (escapeGatewayDelta < 0) {
    score += escapeGatewayDelta
      * (1300000 + Math.min(1700000, Number(features.trapBefore || 0) * 900));
  }
  const distributionDelta = Number(features.distributionDelta || 0);
  if (outside > 0 && distributionDelta < 0) {
    score += distributionDelta
      * (150000 + Math.min(180000, Number(features.trapBefore || 0) * 120));
  }
  const routeTowerDelta = Number(features.routeTowerDelta || 0);
  const fenceRun = Number(features.opponentFenceRunBefore || 0);
  if (outside > 0 && routeTowerDelta !== 0) {
    const towerScale = 18000
      + Math.max(0, fenceRun - 2) * 9000
      + Math.min(45000, Number(features.trapBefore || 0) * 20);
    score += routeTowerDelta * towerScale;
    if (routeTowerDelta < 0 && fenceRun >= 4) {
      score += routeTowerDelta * 75000;
    }
  }
  if (outside > 0 && Number(features.homeShuffleMoves || 0) > 0) {
    score -= Number(features.homeShuffleMoves)
      * (3800000 + Math.max(0, 6 - outside) * 1600000 + opponentOff * 1100000);
  }
  if (outside > 0 && Number(features.homeShuffleMoves || 0) > 0 && Number(features.trapBefore || 0) > 850) {
    score -= Number(features.homeShuffleMoves)
      * Math.min(160000000, Number(features.trapBefore) * 9500);
  }
  if (routeProgressPreservesDefense(state, color, features)) {
    score += Math.max(0, Number(features.laggardDebtDelta) || 0)
      * (155000 + developmentPressure(state, color) * 42000);
  }
  return score;
}
