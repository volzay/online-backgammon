import type { LongBotColor, LongBotState } from './types.ts';

export const LONG_PATHS = {
  white: [24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  dark: [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13],
};

const HEAD_LANDING_DICE = [1, 2, 3, 4, 5, 6];

// Native planning states are immutable during one synchronous rank call.
// Keep repeated board evaluations local to that call; no value can
// survive into the next move or an external/custom adapter's planning pass.
let planningMetricCache = null;
export function withPlanningMetricCache(run) {
  const previous = planningMetricCache;
  planningMetricCache = new WeakMap();
  try { return run(); } finally { planningMetricCache = previous; }
}
function planningMetricValue(compute, state, color) {
  if (!planningMetricCache || !state || typeof state !== 'object') return compute(state, color);
  let values = planningMetricCache.get(state);
  if (!values) { values = new Map(); planningMetricCache.set(state, values); }
  let colors = values.get(compute);
  if (!colors) { colors = new Map(); values.set(compute, colors); }
  if (!colors.has(color)) colors.set(color, compute(state, color));
  return colors.get(color);
}


export function opponentOf(color) {
  return color === 'white' ? 'dark' : 'white';
}

export function pathFor(color) {
  return LONG_PATHS[color] || LONG_PATHS.white;
}

export function headPoint(color) {
  return pathFor(color)[0];
}

export function pathPos(color, point) {
  return pathFor(color).indexOf(Number(point));
}

export function stackAt(state, point) {
  return state.points?.[point] || state.points?.[String(point)] || null;
}

export function colorAt(state, point) {
  return stackAt(state, point)?.color || null;
}

export function countAt(state, point, color = null) {
  const stack = stackAt(state, point);
  if (!stack) return 0;
  if (color && stack.color !== color) return 0;
  return Number(stack.count) || 0;
}

export function offCount(state, color) {
  return Number(state.off?.[color]) || 0;
}

// Exact board geometry in the player's direction of travel. Both arrays in a
// quarter refer to the SAME six physical points: counting the opponent along
// its own path here would lose which formations actually oppose each other.
// This is an evidence descriptor, not an extra heuristic score or a probability.
export function quarterPositionProfile(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  const exactCount = (value) => {
    const count = Number(value);
    return Number.isSafeInteger(count) && count >= 0 ? count : 0;
  };
  const quarters = Array.from({ length: 4 }, (_, index) => {
    const own = [];
    const enemy = [];
    for (let offset = 0; offset < 6; offset += 1) {
      const stack = stackAt(state, path[index * 6 + offset]);
      own.push(stack?.color === color ? exactCount(stack.count) : 0);
      enemy.push(stack?.color === opponent ? exactCount(stack.count) : 0);
    }
    return {
      index,
      own,
      opponent: enemy,
      ownCount: own.reduce((total, count) => total + count, 0),
      opponentCount: enemy.reduce((total, count) => total + count, 0),
      ownOccupied: own.filter(count => count > 0).length,
      opponentOccupied: enemy.filter(count => count > 0).length,
      ownMaxStack: Math.max(...own),
      opponentMaxStack: Math.max(...enemy),
    };
  });
  const ownOff = exactCount(state.off?.[color]);
  const opponentOff = exactCount(state.off?.[opponent]);
  // Explicit separators retain zeroes and distinguish arrangement from totals.
  // Avoid context/action key separators (`|` and `::`) so the key is one atom.
  const key = `ql1:${quarters.map(quarter => (
    `${quarter.own.join(',')}/${quarter.opponent.join(',')}`
  )).join(';')};off=${ownOff},${opponentOff}`;
  return {
    schema: 'long-quarter-layout-v1',
    key,
    ownOff,
    opponentOff,
    quarters,
  };
}

export function checkersInTrackRange(state, color, start, end) {
  return Object.entries(state.points || {}).reduce((total, [point, stack]) => {
    if (stack.color !== color) return total;
    const pos = pathPos(color, Number(point));
    return total + (pos >= start && pos <= end ? stack.count : 0);
  }, 0);
}

export function startZoneCount(state, color) {
  return checkersInTrackRange(state, color, 0, 5);
}

// Early support geometry from Chebotarov's 1-4-6 / 2-5-6 lesson:
// distances are forward offsets from this player's head, not board labels.
// A face is covered when two OWN occupied stations differ by that value.
// This describes future support, not a legal full turn or its probability;
// the native move generator still enforces dice use and the head restriction.
export function openingSupportProfile(state, color) {
  const head = headCheckers(state, color);
  const active = String(state.variant || 'long').toLowerCase() === 'long'
    && !state.winner && head >= 7
    && offCount(state, color) === 0
    && offCount(state, opponentOf(color)) === 0
    && !homeReady(state, opponentOf(color));
  const stations = head > 0 ? [0] : [];
  if (head > 0) {
    const path = pathFor(color);
    for (let offset = 1; offset <= 6; offset += 1) {
      if (countAt(state, path[offset], color) > 0) stations.push(offset);
    }
  }
  let mask = 0;
  for (let from = 0; from < stations.length; from += 1) {
    for (let to = from + 1; to < stations.length; to += 1) {
      mask |= 1 << (stations[to] - stations[from] - 1);
    }
  }
  const faceCount = [1, 2, 3, 4, 5, 6].filter(face => mask & (1 << (face - 1))).length;
  const anchorCount = Math.max(0, stations.length - 1);
  return { active, mask, faceCount, anchorCount,
    efficient: faceCount === 6 && anchorCount === 3 ? 1 : 0 };
}

export function startZoneExitMoveCount(sequence = [], color) {
  return sequence.reduce((total, move) => {
    const fromPos = pathPos(color, move.from);
    const toPos = move.bearOff || move.to === 0 ? 24 : pathPos(color, move.to);
    return total + (fromPos >= 0 && fromPos <= 5 && toPos > 5 ? 1 : 0);
  }, 0);
}

export function koksRescuePressure(state, color) {
  if (offCount(state, color) > 0 || startZoneCount(state, color) === 0) return 0;
  const opponent = opponentOf(color);
  const opponentOff = offCount(state, opponent);
  if (opponentOff <= 0 && !homeReady(state, opponent)) return 0;
  const finishProximity = Math.max(0, 84 - pipsFor(state, opponent)) / 21;
  return Math.min(
    18,
    1 + opponentOff * 0.85 + (homeReady(state, opponent) ? 2.4 : 0) + finishProximity,
  );
}

export function occupiedInTrackRange(state, color, start, end) {
  return Object.entries(state.points || {}).reduce((total, [point, stack]) => {
    if (stack.color !== color) return total;
    const pos = pathPos(color, Number(point));
    return total + (pos >= start && pos <= end ? 1 : 0);
  }, 0);
}

export function madePointsInTrackRange(state, color, start, end) {
  return Object.entries(state.points || {}).reduce((total, [point, stack]) => {
    if (stack.color !== color || stack.count < 2) return total;
    const pos = pathPos(color, Number(point));
    return total + (pos >= start && pos <= end ? 1 : 0);
  }, 0);
}

export function outsideHomeCount(state, color) {
  return checkersInTrackRange(state, color, 0, 17);
}

export function outsideHomePips(state, color) {
  return Object.entries(state.points || {}).reduce((total, [point, stack]) => {
    if (stack.color !== color) return total;
    const pos = pathPos(color, Number(point));
    return total + (pos >= 0 && pos < 18 ? stack.count * (18 - pos) : 0);
  }, 0);
}

export function laggardRouteDebt(state, color) {
  const head = headPoint(color);
  const outside = Object.entries(state.points || {})
    .filter(([, stack]) => stack.color === color)
    .map(([point, stack]) => ({
      pos: pathPos(color, Number(point)),
      count: Number(point) === Number(head)
        ? Math.min(1, Number(stack.count) || 0)
        : Number(stack.count) || 0,
    }))
    .filter(item => item.pos >= 0 && item.pos < 18);
  if (!outside.length) return 0;

  const lastPos = Math.min(...outside.map(item => item.pos));
  return outside
    .filter(item => item.pos <= lastPos + 2)
    .reduce((total, item) => total + item.count * Math.pow(18 - item.pos, 2), 0);
}

export function entryZoneOutsideCount(state, color) {
  return checkersInTrackRange(state, color, 12, 17);
}

export function homeBoardCount(state, color) {
  return checkersInTrackRange(state, color, 18, 23);
}

export function homeTotalCount(state, color) {
  return homeBoardCount(state, color) + offCount(state, color);
}

export function homeReady(state, color) {
  return planningMetricValue(computeHomeReady, state, color);
}
function computeHomeReady(state, color) {
  return outsideHomeCount(state, color) === 0;
}

export function headCheckers(state, color) {
  return countAt(state, headPoint(color), color);
}

// One checker owns a point in long nardy. A bridge near the opposing head
// and a last-head anchor buy time for our rear army during contact.
export function contactDefenseProfile(state, color) {
  const enemy = opponentOf(color);
  let rear = 0, start = 0, bridge = 0, home = 0, enemyBehind = 0, enemyApproach = 0, enemyBridgeThreat = 0;
  for (const [point, stack] of Object.entries(state.points || {})) {
    const count = Number(stack?.count) || 0;
    if (stack?.color === color) {
      const pos = pathPos(color, Number(point));
      if (pos >= 0 && pos < 12) rear += count;
      if (pos >= 0 && pos < 6) start += count;
      if (pos >= 12 && pos < 18) bridge += 1;
      if (pos >= 18) home += count;
    } else if (stack?.color === enemy) {
      const pos = pathPos(enemy, Number(point));
      if (pos >= 0 && pos < 12) enemyBehind += count;
      if (pos >= 0 && pos < 6) enemyBridgeThreat += count;
      if (pos >= 6 && pos < 12) enemyApproach += count;
    }
  }
  const fenceRun = opponentFenceRun(state, color);
  const active = String(state.variant || 'long') === 'long' && !state.winner
    && offCount(state, color) === 0 && rear > 0 && (enemyBehind > 0 || fenceRun >= 2);
  // An isolated runner must not abandon the crossing while most of its army
  // is still in the first quarter. A developed rear army can legitimately
  // trade a bridge for home progress.
  const rearPressure = Math.max(
    Math.min(1, Math.max(0, start - 10) / 4),
    fenceRun >= 2 ? Math.min(1, Math.max(0, rear - 5) / 6) : 0,
  );
  // Releasing the head does not develop the rest of the army. Keep route
  // support while a substantial rear group still faces an opponent's fence.
  const requiredBridge = fenceRun >= 2 ? 3 : 2;
  // Once the enemy has passed its first quarter, it cannot return to our
  // bridge. Existing rear traps still matter, but require actual escape
  // gateways rather than keeping unreachable forward anchors occupied.
  const unsupportedHomeDebt = active && enemyBridgeThreat > 0
    ? home * Math.max(0, requiredBridge - bridge) * rearPressure
      * Math.max(Math.min(1, enemyBehind / 6), fenceRun >= 2 ? 1 : 0)
    : 0;
  const headAnchorValue = active && headCheckers(state, color) === 1
    ? Math.min(2, Math.max(0, start - 1) / 4) * Math.min(1, enemyApproach / 2)
    : 0;
  const stations = pathFor(color).slice(0, 7)
    .flatMap((point, offset) => colorAt(state, point) === color ? [offset] : []);
  const faces = new Set();
  for (let i = 0; i < stations.length; i += 1) {
    for (let j = i + 1; j < stations.length; j += 1) faces.add(stations[j] - stations[i]);
  }
  const exitDiversityValue = active && headCheckers(state, color) >= 12
    && opponentFenceRun(state, color) <= 2 && latentFenceExposure(state, color) < 24
    && opponentTrapRisk(state, color) === 0
    ? faces.size * Math.min(1, Math.max(0, start - 11) / 3) : 0;
  return { active, rear, start, bridge, home, enemyBehind, enemyApproach,
    unsupportedHomeDebt, headAnchorValue, exitDiversityValue };
}

export function defensiveLearningContext(state, color) {
  const p = contactDefenseProfile(state, color);
  return `cd1:r${Math.min(3, Math.floor(p.rear / 4))}s${Math.min(3, Math.floor(p.start / 4))}`
    + `b${Math.min(2, p.bridge)}a${p.headAnchorValue > 0 ? 1 : 0}`
    + `e${Math.min(2, p.enemyApproach)}d${Math.min(3, Math.floor(p.exitDiversityValue / 2))}`;
}

export function pipsFor(state, color) {
  return planningMetricValue(computePipsFor, state, color);
}
function computePipsFor(state, color) {
  return Object.entries(state.points || {}).reduce((total, [point, stack]) => {
    if (stack.color !== color) return total;
    const pos = pathPos(color, Number(point));
    if (pos < 0) return total;
    return total + stack.count * Math.max(0, 24 - pos);
  }, 0);
}

export function distributionPenalty(state, color) {
  return Object.entries(state.points || {}).reduce((total, [point, stack]) => {
    if (stack.color !== color) return total;
    const pos = pathPos(color, Number(point));
    const count = Number(stack.count) || 0;
    const limit = pos >= 18 ? 3 : 3;
    const excess = Math.max(0, count - limit);
    const tower = Math.max(0, count - 5);
    const head = Number(point) === pathFor(color)[0] ? 1.35 : 1;
    return total + head * (excess * excess * 8 + tower * tower * 28);
  }, 0);
}

export function opponentFenceRun(state, color) {
  return planningMetricValue(computeOpponentFenceRun, state, color);
}
function computeOpponentFenceRun(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  let longest = 0;

  for (let start = 0; start < path.length; start += 1) {
    if (colorAt(state, path[start]) !== opponent) continue;
    const ownBehind = path.slice(0, start).some(point => colorAt(state, point) === color);
    if (!ownBehind) continue;
    let run = 0;
    while (start + run < path.length && colorAt(state, path[start + run]) === opponent) {
      run += 1;
    }
    longest = Math.max(longest, run);
  }

  return longest;
}

export function immediateHeadFenceRun(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  let run = 0;

  for (let index = 1; index <= 6; index += 1) {
    if (colorAt(state, path[index]) !== opponent) break;
    run += 1;
  }
  return run;
}

export function latentFenceExposure(state, color) {
  return planningMetricValue(computeLatentFenceExposure, state, color);
}
function computeLatentFenceExposure(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  const rear = Object.entries(state.points || {})
    .filter(([, stack]) => stack.color === color)
    .map(([point, stack]) => ({
      point: Number(point),
      pos: pathPos(color, Number(point)),
      count: Number(stack.count) || 0,
    }))
    .filter(checker => checker.pos >= 0 && checker.pos < 18)
    .sort((left, right) => left.pos - right.pos)[0];
  if (!rear) return 0;

  const window = path.slice(rear.pos + 1, Math.min(18, rear.pos + 7));
  const occupied = window.reduce((items, point, index) => {
    const stack = stackAt(state, point);
    if (stack?.color !== opponent) return items;
    items.push({ offset: index + 1, count: Number(stack.count) || 0 });
    return items;
  }, []);
  if (occupied.length < 2) return 0;

  const coverage = (occupied.length - 1) * 18
    + occupied.reduce((total, item) => (
      total + Math.min(2, item.count) * (7 - item.offset) * 0.7
    ), 0);
  const startZonePressure = rear.pos <= 5
    ? 1.55 + (5 - rear.pos) * 0.08
    : 1;
  const stackPressure = 1 + Math.min(4, Math.max(0, rear.count - 1)) * 0.35;
  return coverage * startZonePressure * stackPressure;
}

// Measures the step before latentFenceExposure: an own point has just been
// vacated (or is otherwise open), and the opponent can use the next roll to
// extend an adjacent anchor into a fence in front of our remaining checkers.
// The calculation is deliberately local and bounded to the 21 dice outcomes.
export function prospectiveFenceExtensionRisk(state, color) {
  return planningMetricValue(computeProspectiveFenceExtensionRisk, state, color);
}
function computeProspectiveFenceExtensionRisk(state, color) {
  let risk = 0;

  for (let targetPos = 1; targetPos < 18; targetPos += 1) {
    risk += prospectiveFenceExtensionAt(state, color, targetPos);
  }

  return risk;
}

export function prospectiveFenceExtensionRiskAt(state, color, point) {
  return prospectiveFenceExtensionAt(state, color, pathPos(color, Number(point)));
}

export function prospectiveFenceInterruptionBreak(before, after, color) {
  const path = pathFor(color);
  return path.slice(1, 18).reduce((risk, point, offset) => {
    const beforeStack = stackAt(before, point);
    if (beforeStack?.color !== color || colorAt(after, point)) return risk;
    return risk + prospectiveFenceExtensionAt(after, color, offset + 1);
  }, 0);
}

function prospectiveFenceExtensionAt(state, color, targetPos) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  const target = path[targetPos];
  if (!target || colorAt(state, target)) return 0;

  const behind = path.slice(0, targetPos).reduce((items, point, pos) => {
    const stack = stackAt(state, point);
    if (stack?.color !== color) return items;
    items.push({ pos, count: Number(stack.count) || 0 });
    return items;
  }, []);
  const behindCount = behind.reduce((total, checker) => total + checker.count, 0);
  if (behindCount < 2) return 0;

  const closestBehind = Math.max(...behind.map(checker => checker.pos));
  const routeDistance = targetPos - closestBehind;
  if (routeDistance < 1 || routeDistance > 6) return 0;

  const leftRun = contiguousOpponentRun(state, path, targetPos - 1, -1, opponent);
  const rightRun = contiguousOpponentRun(state, path, targetPos + 1, 1, opponent);
  const anchorRun = leftRun.length + rightRun.length;
  if (!anchorRun) return 0;

  const reachableWeight = nextRollLandingWeight(state, opponent, target);
  if (!reachableWeight) return 0;

  const anchorCheckers = [...leftRun, ...rightRun].reduce(
    (total, point) => total + countAt(state, point, opponent),
    0,
  );
  const reachProbability = reachableWeight / 36;
  const distancePressure = 1 + (7 - routeDistance) * 0.2;
  const routePressure = targetPos < 6 ? 1.65 : targetPos < 12 ? 1.3 : 1;
  const anchorPressure = 1 + anchorRun * 0.65;
  const anchorStability = 1 + Math.min(3, Math.max(0, anchorCheckers - anchorRun)) * 0.12;
  return behindCount
    * reachProbability
    * distancePressure
    * routePressure
    * anchorPressure
    * anchorStability
    * 4;
}

function contiguousOpponentRun(state, path, start, step, opponent) {
  const points = [];
  for (let pos = start; pos >= 0 && pos < path.length; pos += step) {
    const point = path[pos];
    if (colorAt(state, point) !== opponent) break;
    points.push(point);
  }
  return points;
}

function nextRollLandingWeight(state, color, target) {
  const path = pathFor(color);
  const targetPos = pathPos(color, target);
  if (targetPos < 0) return 0;
  const sources = Object.entries(state.points || {})
    .filter(([, stack]) => stack.color === color && Number(stack.count) > 0)
    .map(([point]) => pathPos(color, Number(point)))
    .filter(pos => pos >= 0 && pos < targetPos);
  if (!sources.length) return 0;

  let weight = 0;
  for (let high = 1; high <= 6; high += 1) {
    for (let low = 1; low <= high; low += 1) {
      const dice = high === low ? [high, high, high, high] : [high, low];
      const reachable = sources.some(source => canLandWithRoll(
        state,
        color,
        path,
        source,
        targetPos,
        dice,
      ));
      if (reachable) weight += high === low ? 1 : 2;
    }
  }
  return weight;
}

function canLandWithRoll(state, color, path, sourcePos, targetPos, dice) {
  const opponent = opponentOf(color);
  const visit = (pos, remaining) => {
    if (pos === targetPos) return true;
    if (pos > targetPos || !remaining.length) return false;
    for (let index = 0; index < remaining.length; index += 1) {
      if (index > 0 && remaining[index] === remaining[index - 1]) continue;
      const nextPos = pos + remaining[index];
      if (nextPos > targetPos || colorAt(state, path[nextPos]) === opponent) continue;
      const nextDice = remaining.slice();
      nextDice.splice(index, 1);
      if (visit(nextPos, nextDice)) return true;
    }
    return false;
  };
  return visit(sourcePos, [...dice].sort((left, right) => left - right));
}

export function routeTowerRisk(state, color) {
  if (outsideHomeCount(state, color) <= 0) return 0;
  const fenceRun = opponentFenceRun(state, color);
  const fenceScale = 1
    + Math.pow(Math.max(0, fenceRun - 2), 2) * 0.72
    + Math.min(4, opponentTrapRisk(state, color) / 480);
  const head = headPoint(color);

  return Object.entries(state.points || {}).reduce((total, [point, stack]) => {
    if (stack.color !== color || Number(point) === Number(head)) return total;
    const count = Number(stack.count) || 0;
    const excess = Math.max(0, count - 3);
    if (!excess) return total;
    const severe = Math.max(0, count - 5);
    const pos = pathPos(color, Number(point));
    const routeWeight = pos >= 18 ? 1.45 : 1 + Math.max(0, 10 - pos) * 0.04;
    return total + (excess * excess * 6 + severe * severe * 34) * routeWeight * fenceScale;
  }, 0);
}

export function headLandingSupportScore(state, color) {
  const head = headPoint(color);
  const headCount = countAt(state, head, color);
  if (headCount <= 2) return 0;
  const pressure = 1 + Math.max(0, headCount - 4) / 5;

  return HEAD_LANDING_DICE.reduce((score, die) => {
    const target = pathFor(color)[die];
    const stack = target ? stackAt(state, target) : null;
    const dieWeight = headLandingDieWeight(die);
    if (stack?.color === color) {
      const count = Number(stack.count) || 0;
      const blockValue = 1.72 + Math.min(2, Math.max(0, count - 1)) * 0.16;
      const stackPenalty = Math.max(0, count - 3) * 0.24;
      return score + dieWeight * Math.max(0.8, blockValue - stackPenalty);
    }
    if (!stack) return score - dieWeight * 0.95;
    return score - dieWeight * 2.4;
  }, 0) * pressure;
}

export function headLandingExposureRisk(state, color) {
  return planningMetricValue(computeHeadLandingExposureRisk, state, color);
}
function computeHeadLandingExposureRisk(state, color) {
  const headCount = headCheckers(state, color);
  if (headCount <= 2) return 0;
  const opponent = opponentOf(color);
  const pressure = 1 + Math.max(0, headCount - 4) / 4;

  return HEAD_LANDING_DICE.reduce((risk, die) => {
    const target = pathFor(color)[die];
    const stack = target ? stackAt(state, target) : null;
    if (stack?.color === color) return risk;
    const dieWeight = headLandingDieWeight(die);
    const occupiedByOpponent = stack?.color === opponent;
    const reachable = !occupiedByOpponent && canReachPoint(state, opponent, target);
    return risk + dieWeight * pressure * (
      occupiedByOpponent ? 8.5 : 3.1 + (reachable ? 4.7 : 0)
    );
  }, 0);
}

export function headLandingBreakRisk(before, after, color) {
  const headCount = headCheckers(before, color);
  if (headCount <= 2) return 0;
  const opponent = opponentOf(color);
  const pressure = 1 + Math.max(0, headCount - 4) / 4;

  return HEAD_LANDING_DICE.reduce((risk, die) => {
    const target = pathFor(color)[die];
    const beforeStack = stackAt(before, target);
    const afterStack = stackAt(after, target);
    if (beforeStack?.color !== color || afterStack?.color === color) return risk;
    const reachable = canReachPoint(after, opponent, target);
    return risk + headLandingDieWeight(die) * pressure * (reachable ? 11 : 6.2);
  }, 0);
}

function headLandingDieWeight(die) {
  if (die === 1) return 3.45;
  if (die === 3) return 2.45;
  if (die === 5) return 2.25;
  return 1.75;
}

function canReachPoint(state, color, target) {
  const targetPos = pathPos(color, target);
  if (targetPos < 0) return false;
  return Object.entries(state.points || {}).some(([point, stack]) => {
    if (stack.color !== color) return false;
    const pos = pathPos(color, Number(point));
    const distance = targetPos - pos;
    return distance >= 1 && distance <= 6;
  });
}

export function opponentHeadBlockScore(state, color) {
  const opponent = opponentOf(color);
  const opponentHeadCount = headCheckers(state, opponent);
  if (opponentHeadCount <= 2) return 0;
  const pressure = 1 + Math.max(0, opponentHeadCount - 4) / 5;

  return HEAD_LANDING_DICE.reduce((score, die) => {
    const target = pathFor(opponent)[die];
    const stack = target ? stackAt(state, target) : null;
    const dieWeight = die === 1 || die === 3 || die === 5 ? 1.35 : 1.05;
    if (stack?.color === color) return score + dieWeight * (stack.count >= 2 ? 2.1 : 0.9);
    if (!stack) return score - dieWeight * 0.55;
    return score - dieWeight * 0.25;
  }, 0) * pressure;
}

export function opponentHeadFreedomRisk(state, color) {
  return planningMetricValue(computeOpponentHeadFreedomRisk, state, color);
}
function computeOpponentHeadFreedomRisk(state, color) {
  const opponent = opponentOf(color);
  const opponentHeadCount = headCheckers(state, opponent);
  if (opponentHeadCount <= 2) return 0;
  const pressure = 1 + Math.max(0, opponentHeadCount - 4) / 4;
  let openLandings = 0;

  const landingRisk = HEAD_LANDING_DICE.reduce((risk, die) => {
    const target = pathFor(opponent)[die];
    const stack = target ? stackAt(state, target) : null;
    if (stack?.color === color) return risk;
    openLandings += 1;
    const dieWeight = headLandingDieWeight(die);
    const supported = stack?.color === opponent;
    return risk + dieWeight * (supported ? 5.4 : 3.7);
  }, 0);

  return pressure * (landingRisk + openLandings * openLandings * 1.35);
}

export function opponentHeadFreedomMoveDelta(state, color, sequence = []) {
  const points = Object.fromEntries(
    Object.entries(state.points || {}).map(([point, stack]) => [point, { ...stack }]),
  );
  const after = { ...state, points };

  sequence.forEach(move => {
    const fromKey = String(move.from);
    const source = points[fromKey];
    if (source?.color === color) {
      source.count -= 1;
      if (source.count <= 0) delete points[fromKey];
    }
    if (move.bearOff || move.to === 0) return;
    const toKey = String(move.to);
    const target = points[toKey];
    if (target?.color === color) target.count += 1;
    else if (!target) points[toKey] = { color, count: 1 };
  });

  return opponentHeadFreedomRisk(state, color) - opponentHeadFreedomRisk(after, color);
}

export function footholdScore(state, color) {
  const defensive = madePointsInTrackRange(state, color, 1, 7) * 2.8
    + occupiedInTrackRange(state, color, 1, 7) * 0.75;
  const route = madePointsInTrackRange(state, color, 8, 17) * 1.6
    + occupiedInTrackRange(state, color, 8, 17) * 0.42;
  const attack = madePointsInTrackRange(state, color, 12, 18) * 2.3
    + occupiedInTrackRange(state, color, 12, 18) * 0.5;
  return defensive + route + attack;
}

export function prematureHomeRushPenalty(state, color) {
  if (homeReady(state, color) || offCount(state, color) > 0) return 0;
  const headDebt = Math.max(0, headCheckers(state, color) - 4);
  const outside = outsideHomeCount(state, color);
  const home = homeBoardCount(state, color);
  if (home <= 3 || outside <= 5) return 0;

  const support = Math.max(0, footholdScore(state, color)) + Math.max(0, headLandingSupportScore(state, color));
  const supportDebt = Math.max(0, 18 - support);
  return home * (headDebt * 1.8 + supportDebt * 0.42 + Math.max(0, outside - 8) * 0.35);
}

export function lateEntryPressure(state, color) {
  const outside = outsideHomeCount(state, color);
  if (!outside) return 0;
  const opponent = opponentOf(color);
  const entry = entryZoneOutsideCount(state, color);
  const lateRace = Math.max(0, 7 - outside) * 0.72;
  const opponentRace = offCount(state, opponent) * 0.32 + (homeReady(state, opponent) ? 1.8 : 0);
  const entryRatio = entry / Math.max(1, outside);
  return 1 + entryRatio * 2.4 + lateRace + opponentRace;
}

export function routeCompletionPressure(state, color) {
  const outside = outsideHomeCount(state, color);
  if (!outside) return 0;

  const opponent = opponentOf(color);
  const ownHome = homeBoardCount(state, color);
  const opponentOff = offCount(state, opponent);
  const opponentReady = homeReady(state, opponent);

  if (outside > 8 && opponentOff === 0 && !opponentReady) {
    return 0.18 + Math.min(0.32, ownHome * 0.025);
  }

  return Math.min(
    6.5,
    1
      + Math.max(0, 9 - outside) * 0.45
      + ownHome * 0.12
      + opponentOff * 0.62
      + (opponentReady ? 1.8 : 0),
  );
}

export function opponentTrapRisk(state, color) {
  return planningMetricValue(computeOpponentTrapRisk, state, color);
}
function computeOpponentTrapRisk(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  let run = 0;
  let runStart = 0;
  let risk = 0;

  path.forEach((point, index) => {
    const stack = stackAt(state, point);
    if (stack?.color === opponent) {
      if (!run) runStart = index;
      run += 1;
      if (run >= 3) {
        const ownBehind = path.slice(0, runStart).reduce((total, behindPoint) => {
          const behind = stackAt(state, behindPoint);
          return total + (behind?.color === color ? Number(behind.count) || 0 : 0);
        }, 0);
        if (ownBehind > 0) {
          const zone = runStart < 8 ? 1.85 : runStart < 13 ? 1.45 : runStart < 18 ? 1.15 : 0.65;
          const severity = run >= 6 ? 22 : run >= 5 ? 9.5 : run >= 4 ? 4.2 : 1.75;
          const escapeGaps = path.slice(index + 1, index + 4).reduce((total, escapePoint) => {
            const escape = stackAt(state, escapePoint);
            return total + (escape?.color === opponent ? 0 : 1);
          }, 0);
          const gapRelief = 1 / (1 + escapeGaps * 0.45);
          risk += ownBehind * run * run * severity * zone * gapRelief;
        }
      }
      return;
    }
    run = 0;
  });

  return risk;
}

export function fenceClosureRisk(state, color) {
  return planningMetricValue(computeFenceClosureRisk, state, color);
}
function computeFenceClosureRisk(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  let risk = 0;

  Object.entries(state.points || {}).forEach(([point, stack]) => {
    if (stack.color !== color) return;
    const pos = pathPos(color, Number(point));
    if (pos < 0 || pos >= 18) return;

    const checkerCount = Number(stack.count) || 0;
    for (let start = pos + 1; start <= Math.min(pos + 6, path.length - 6); start += 1) {
      const window = path.slice(start, start + 6);
      if (window.some(target => colorAt(state, target) === color)) continue;

      const blocked = window.filter(target => colorAt(state, target) === opponent).length;
      if (blocked < 3) continue;
      const reachableGaps = window.filter(target => (
        !colorAt(state, target) && canReachPoint(state, opponent, target)
      )).length;
      if (blocked + reachableGaps < 5) continue;

      const severity = blocked >= 5 ? 24 : blocked === 4 ? 7.5 : 2.2;
      const proximity = 1 + Math.max(0, 11 - pos) * 0.12;
      const headPressure = Number(point) === headPoint(color)
        ? 1 + Math.min(3.5, checkerCount * 0.28)
        : 1;
      risk += checkerCount * severity * proximity * headPressure
        * (1 + reachableGaps * 0.16);
    }
  });

  return risk;
}

export function opponentHeadFenceBarrierScore(state, color) {
  const opponent = opponentOf(color);
  const opponentHead = headCheckers(state, opponent);
  if (opponentHead <= 2) return 0;
  const path = pathFor(opponent);
  const pressure = 1 + Math.max(0, opponentHead - 4) / 6;

  return [1, 2, 3, 4, 5, 6].reduce((score, die) => {
    const target = pathFor(opponent)[die];
    if (!target || colorAt(state, target) !== color) return score;

    let run = 1;
    for (let index = die - 1; index >= 0 && colorAt(state, path[index]) === color; index -= 1) {
      run += 1;
    }
    for (
      let index = die + 1;
      index < path.length && colorAt(state, path[index]) === color;
      index += 1
    ) {
      run += 1;
    }
    return score + (run >= 3 ? Math.pow(run, 3) * pressure : 0);
  }, 0);
}

export function escapeGatewayRisk(state, color) {
  return planningMetricValue(computeEscapeGatewayRisk, state, color);
}
function computeEscapeGatewayRisk(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  const head = headPoint(color);
  let risk = 0;

  Object.entries(state.points || {}).forEach(([point, stack]) => {
    if (stack.color !== color) return;
    const pos = pathPos(color, Number(point));
    if (pos < 0 || pos >= 18) return;
    const targets = path.slice(pos + 1, pos + 7);
    const blocked = targets.filter(target => colorAt(state, target) === opponent).length;
    if (blocked < 3) return;

    const immediateOwnLandings = targets.filter(target => (
      colorAt(state, target) === color
      && gatewayHasMobility(state, color, pathPos(color, target))
    )).length;
    const extendedTargets = path.slice(pos + 7, pos + 13);
    const extendedOwnGateways = extendedTargets.filter(target => (
      colorAt(state, target) === color
      && canReachViaTwoDice(state, color, pos, pathPos(color, target))
      && gatewayHasMobility(state, color, pathPos(color, target))
    )).length;
    const ownLandings = immediateOwnLandings + extendedOwnGateways;
    const emptyLandings = targets.filter(target => !colorAt(state, target));
    const exposedEmpties = emptyLandings.filter(target => canReachPoint(state, opponent, target)).length;
    const checkerCount = Number(stack.count) || 0;
    const severity = checkerCount * Math.pow(blocked - 2, 2);
    const routePressure = 1 + Math.max(0, 12 - pos) * 0.14;
    const headPressure = Number(point) === head ? 1 + Math.min(3, checkerCount * 0.55) : 1;
    const supportFactor = ownLandings > 0 ? 0.18 : 1.15;
    const exposureFactor = exposedEmpties * 0.55;
    const narrowExitFactor = ownLandings + emptyLandings.length <= 1 ? 1.4 : 0;
    risk += severity * routePressure * headPressure
      * (supportFactor + exposureFactor + narrowExitFactor);
  });

  return risk;
}

function canReachViaTwoDice(state, color, fromPos, targetPos) {
  if (targetPos - fromPos < 7 || targetPos - fromPos > 12) return false;
  const opponent = opponentOf(color);
  const path = pathFor(color);
  for (let firstDie = 1; firstDie <= 6; firstDie += 1) {
    const secondDie = targetPos - fromPos - firstDie;
    if (secondDie < 1 || secondDie > 6) continue;
    const intermediate = path[fromPos + firstDie];
    if (intermediate && colorAt(state, intermediate) !== opponent) return true;
  }
  return false;
}

function gatewayHasMobility(state, color, gatewayPos) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  const exits = path.slice(gatewayPos + 1, gatewayPos + 7)
    .filter(target => colorAt(state, target) !== opponent)
    .length;
  return exits >= 2;
}

export function homeEntryMoveCount(sequence = [], color) {
  return sequence.reduce((total, move) => {
    const fromPos = pathPos(color, move.from);
    const toPos = move.bearOff || move.to === 0 ? 24 : pathPos(color, move.to);
    return total + (fromPos >= 12 && fromPos < 18 && toPos >= 18 ? 1 : 0);
  }, 0);
}

export function homeShuffleMoveCount(sequence = [], color) {
  return sequence.reduce((total, move) => {
    const fromPos = pathPos(color, move.from);
    const toPos = move.bearOff || move.to === 0 ? 24 : pathPos(color, move.to);
    return total + (fromPos >= 18 && toPos >= 18 && !(move.bearOff || move.to === 0) ? 1 : 0);
  }, 0);
}

export function outsideDevelopmentMoveCount(sequence = [], color) {
  return sequence.reduce((total, move) => {
    const fromPos = pathPos(color, move.from);
    const toPos = move.bearOff || move.to === 0 ? 24 : pathPos(color, move.to);
    return total + (fromPos >= 0 && fromPos < 18 && toPos > fromPos && toPos < 18 ? 1 : 0);
  }, 0);
}

export function entryContinuationMoveCount(sequence = [], color) {
  let total = 0;
  let trackedPoint = null;

  sequence.forEach(move => {
    const fromPos = pathPos(color, move.from);
    const toPos = move.bearOff || move.to === 0 ? 24 : pathPos(color, move.to);
    if (trackedPoint !== null && Number(move.from) === trackedPoint && toPos > fromPos) {
      total += 1;
      trackedPoint = move.bearOff || move.to === 0 ? null : Number(move.to);
      return;
    }
    trackedPoint = fromPos >= 12 && fromPos < 18 && toPos >= 18
      ? Number(move.to)
      : null;
  });

  return total;
}

export function developmentPressure(state, color) {
  if (homeReady(state, color)) return 0;
  return 1
    + Math.min(2.4, headCheckers(state, color) / 4.5)
    + Math.min(1.8, outsideHomeCount(state, color) / 8);
}

export function blockadeScore(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(opponent);
  let run = 0;
  let score = 0;
  path.forEach((point, index) => {
    const stack = stackAt(state, point);
    if (stack?.color === color) {
      run += 1;
      const made = stack.count >= 2 ? 1 : 0.45;
      const zone = index < 12 ? 1.35 : index < 18 ? 1 : 0.55;
      score += (run * run * 4 + made * 12) * zone;
      return;
    }
    run = 0;
  });
  return score;
}

export function blockingPrimeScore(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(opponent);
  let score = 0;
  let runStart = -1;
  let runLength = 0;

  const trappedBefore = (index) => path.slice(0, index).reduce((total, point) => {
    const stack = stackAt(state, point);
    return total + (stack?.color === opponent ? Number(stack.count) || 0 : 0);
  }, 0);
  const scoreRun = () => {
    if (runLength < 2 || runStart < 0) return;
    const trapped = trappedBefore(runStart);
    if (!trapped) return;
    const runPoints = path.slice(runStart, runStart + runLength);
    const reserves = runPoints.reduce((total, point) => {
      const count = countAt(state, point, color);
      return total + Math.min(3, Math.max(0, count - 1));
    }, 0);
    const zone = runStart < 7 ? 1.5 : runStart < 13 ? 1.2 : 0.82;
    const closure = runLength >= 6
      ? 520
      : Math.pow(runLength, 3) * (1 + reserves / Math.max(4, runLength * 2));
    score += trapped * closure * zone;
  };

  path.forEach((point, index) => {
    if (colorAt(state, point) === color) {
      if (!runLength) runStart = index;
      runLength += 1;
      return;
    }
    scoreRun();
    runStart = -1;
    runLength = 0;
  });
  scoreRun();

  for (let start = 1; start <= path.length - 6; start += 1) {
    const trapped = trappedBefore(start);
    if (!trapped) continue;
    const window = path.slice(start, start + 6);
    const ownPoints = window.filter(point => colorAt(state, point) === color).length;
    const opponentPoints = window.filter(point => colorAt(state, point) === opponent).length;
    if (ownPoints < 3 || ownPoints >= 6 || opponentPoints > 0) continue;
    const madePoints = window.filter(point => countAt(state, point, color) >= 2).length;
    const longest = longestColorRun(state, window, color);
    const zone = start < 7 ? 1.35 : start < 13 ? 1.08 : 0.72;
    const completion = Math.pow(ownPoints - 2, 2)
      * (1 + longest * 0.3)
      * (1 + madePoints * 0.1);
    score += trapped * completion * zone;
  }

  return score;
}

export function opponentMoveBlockScore(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(opponent);
  let score = 0;

  Object.entries(state.points || {}).forEach(([point, stack]) => {
    if (stack.color !== opponent) return;
    const pos = pathPos(opponent, Number(point));
    if (pos < 0 || pos >= 18) return;
    const checkerWeight = Math.min(5, Number(stack.count) || 0);
    const routePressure = 1 + Math.max(0, 11 - pos) * 0.06;
    let open = 0;
    let blockedWeight = 0;
    for (let die = 1; die <= 6; die += 1) {
      const target = path[pos + die];
      if (!target) continue;
      if (colorAt(state, target) === color) blockedWeight += 7 - die;
      else open += 1;
    }
    score += checkerWeight * blockedWeight * routePressure;
    if (open === 0) score += checkerWeight * 96 * routePressure;
    else if (open === 1) score += checkerWeight * 34 * routePressure;
    else if (open === 2) score += checkerWeight * 11 * routePressure;
  });

  return score;
}

// Fraction of the remaining enemy army held behind the longest active prime.
// An incomplete fence against one tail checker is not an army-wide blockade.
export function blockingPrimeTargetFraction(state, color) {
  const opponent = opponentOf(color);
  let passed = 0, run = 0, trapped = 0, longest = 0, targets = 0;
  for (const point of pathFor(opponent)) {
    const stack = stackAt(state, point);
    if (stack?.color === color) {
      if (run === 0) trapped = passed;
      run++;
      if (trapped > 0 && (run > longest || run === longest && trapped > targets)) {
        longest = run; targets = trapped;
      }
    } else {
      run = 0;
      if (stack?.color === opponent) passed += Number(stack.count) || 0;
    }
  }
  return longest >= 3 && passed > 0 ? Math.min(1, targets / passed) : 0;
}

export function blockingPrimeRun(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(opponent);
  let longest = 0;
  let run = 0;
  let runStart = 0;

  path.forEach((point, index) => {
    if (colorAt(state, point) === color) {
      if (!run) runStart = index;
      run += 1;
      const trapped = path.slice(0, runStart).some(
        target => colorAt(state, target) === opponent,
      );
      if (trapped) longest = Math.max(longest, run);
      return;
    }
    run = 0;
  });
  return longest;
}

function strongestBlockingPrime(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(opponent);
  let best = null;
  let runStart = -1;
  let runLength = 0;

  const consider = () => {
    if (runStart < 0 || runLength < 4) return;
    const trapped = path.slice(0, runStart).reduce((total, point) => (
      total + countAt(state, point, opponent)
    ), 0);
    if (!trapped) return;
    const candidate = {
      start: runStart,
      length: runLength,
      trapped,
      points: path.slice(runStart, runStart + runLength),
    };
    const value = Math.min(6, runLength) ** 2 * Math.min(5, trapped);
    const bestValue = best
      ? Math.min(6, best.length) ** 2 * Math.min(5, best.trapped)
      : -1;
    if (value > bestValue) best = candidate;
  };

  path.forEach((point, index) => {
    if (colorAt(state, point) === color) {
      if (!runLength) runStart = index;
      runLength += 1;
      return;
    }
    consider();
    runStart = -1;
    runLength = 0;
  });
  consider();
  return best;
}

function blockingPrimeTiming(state, color) {
  const prime = strongestBlockingPrime(state, color);
  if (!prime) return null;
  const opponent = opponentOf(color);
  const opponentPath = pathFor(opponent);
  const anchors = new Set(prime.points.map(Number));
  let ownTiming = 0;
  let ownMovers = 0;
  let reserves = 0;
  let opponentTiming = 0;

  Object.entries(state.points || {}).forEach(([rawPoint, stack]) => {
    const point = Number(rawPoint);
    const count = Math.max(0, Number(stack?.count) || 0);
    if (!count) return;
    if (stack.color === color) {
      const anchor = anchors.has(point) ? 1 : 0;
      const movable = Math.max(0, count - anchor);
      const position = pathPos(color, point);
      if (anchor) reserves += movable;
      if (position >= 0) {
        ownMovers += movable;
        // Only pips that can be consumed while every blocking point remains
        // occupied count as timing.  Capping distant checkers prevents a head
        // tower from looking like unlimited safe waiting time.
        ownTiming += movable * Math.min(18, Math.max(0, 24 - position));
      }
      return;
    }
    if (stack.color !== opponent) return;
    const position = pathPos(opponent, point);
    if (position < 0) return;
    const waitingDistance = position < prime.start
      ? Math.max(0, prime.start - position - 1)
      : Math.max(0, 24 - position);
    opponentTiming += count * Math.min(18, waitingDistance);
  });

  return {
    ...prime,
    ownTiming,
    ownMovers,
    opponentTiming,
    reserves,
    margin: ownTiming - opponentTiming,
  };
}

// A prime is useful only while the blocking side has enough harmless moves to
// wait out the trapped side.  This 0..1 score deliberately separates the
// strength of a blockade from its durability, which the old attack heuristic
// treated as the same thing.
export function primeSustainability(state, color) {
  return planningMetricValue(computePrimeSustainability, state, color);
}
function computePrimeSustainability(state, color) {
  const timing = blockingPrimeTiming(state, color);
  if (!timing) return 1;
  const scale = 42 + Math.min(6, timing.length) * 7 + Math.min(5, timing.trapped) * 4;
  const timingScore = Math.max(0, Math.min(1, 0.5 + timing.margin / scale));
  const reserveScore = Math.max(0, Math.min(
    1,
    (timing.reserves * 1.6 + timing.ownTiming / 24)
      / Math.max(4, Math.min(6, timing.length) * 1.5),
  ));
  return Math.max(0, Math.min(1, timingScore * 0.68 + reserveScore * 0.32));
}

// Risk grows when a powerful prime has no spare checkers and the opponent has
// more waiting time.  It is intentionally zero when there is no active
// four-point blockade, so normal racing positions are unaffected.
export function primeCrunchRisk(state, color) {
  return planningMetricValue(computePrimeCrunchRisk, state, color);
}
function computePrimeCrunchRisk(state, color) {
  const timing = blockingPrimeTiming(state, color);
  if (!timing) return 0;
  const runStrength = Math.max(0.25, Math.min(1, (Math.min(6, timing.length) - 3) / 3));
  const trappedPressure = Math.min(2.2, 0.65 + Math.sqrt(timing.trapped) * 0.42);
  const timingDeficit = Math.max(0, -timing.margin) / 30;
  const reserveDeficit = timing.margin < 0
    ? Math.max(0, 2 - timing.reserves) * 0.3
    : 0;
  return runStrength * trappedPressure * (timingDeficit + reserveDeficit);
}

function longestColorRun(state, points, color) {
  let longest = 0;
  let run = 0;
  points.forEach((point) => {
    if (colorAt(state, point) === color) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  });
  return longest;
}

export function stuckRisk(state, color) {
  const opponent = opponentOf(color);
  const path = pathFor(color);
  let risk = 0;

  Object.entries(state.points || {}).forEach(([point, stack]) => {
    if (stack.color !== color) return;
    const pos = pathPos(color, Number(point));
    if (pos < 0 || pos >= 18) return;
    let legalExits = 0;
    let progress = 0;
    for (let die = 1; die <= 6; die += 1) {
      const target = path[pos + die];
      if (!target) continue;
      const targetStack = stackAt(state, target);
      if (targetStack?.color === opponent) continue;
      legalExits += 1;
      progress += die;
    }

    const distancePressure = Math.max(0, 12 - pos) / 3;
    const count = Number(stack.count) || 0;
    if (!legalExits) risk += count * (60 + distancePressure * 22);
    else if (legalExits === 1) risk += count * (18 + distancePressure * 8);
    risk -= count * progress * 0.35;
  });

  return risk + opponentTrapRisk(state, color) * 0.72;
}

export function tempoValue(before, after, color) {
  const pipGain = pipsFor(before, color) - pipsFor(after, color);
  const offGain = offCount(after, color) - offCount(before, color);
  const homeGain = homeBoardCount(after, color) - homeBoardCount(before, color);
  const headGain = headCheckers(before, color) - headCheckers(after, color);
  return pipGain + offGain * 18 + Math.max(0, homeGain) * 2 + Math.max(0, headGain) * 5;
}

export function phasePressure(state, color) {
  const opponent = opponentOf(color);
  return 1
    + offCount(state, opponent) * 0.45
    + (homeReady(state, opponent) ? 1.6 : 0)
    + Math.max(0, 6 - outsideHomeCount(state, color)) * 0.22;
}
