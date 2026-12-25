'use strict';

/** Server-owned counterfactual outcomes, not heuristic scores. */
const crypto = require('node:crypto');
const { types } = require('node:util');
const {
  afterPositionKey,
  canonicalMoveKey,
  loadRuntime,
  stableStringify,
  stateFromSnapshot,
} = require('./generate-long-bot-shadow-replay');
const { createDiceStream } = require('./simulate-long-bot-regression');
const { CHECKPOINT_SCHEMA, createTerminalJournal } = require('./long-bot-terminal-journal');

const SCORE_SEMANTICS = 'long-paired-terminal-win-probability-v1';
const NATIVE_CACHE_VERSION = 'native-cold-v1';
const DURABLE_CHECKPOINT_PLY_INTERVAL = 4;
// Metadata irrelevance is audited for this exact implementation, not inferred
// merely because a future bundle calls itself v35.
// Earlier C31/C761 audits and their frozen reports remain historical provenance.
// The current self-escape gates consume only points/off-derived native features;
// no ignored history, score, clock, match or analysis metadata enters their keys.
// This explicit re-audit does not relabel any old cohort or artifact.
const AUDITED_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'fcdc849c54cb2c12ba4fac25d6b8f4d623e70589674fd77bdb08b16381d46aa1',
  gameBytesDigest: '769c571ad10cefa75a8c128aba5123df47684780fad1136a0ae98f3342f33e4b',
  runtimeBytesDigest: '6b503dce9c72d2bdec9180dfe63aa2252b71e8c69095eea13bd1345732940255',
});
// Performance-only re-audit: legal search omits archived history in scratch
// clones. Exact ordered rules/plans are checked in the history-search suite.
// Keep the original tuple and its namespaces unchanged; never mix its hashes
// with this regenerated bundle or relabel historical rollout evidence.
const HISTORY_FREE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '4aede916c0f3a219e84582d3a8277f50b1041d6b7ae541bff7b807c42c82f526',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'caef0f369bb9438ff3be7edd9c986dcf5ba5d967fe6233054d731673d5b43b0d',
});
// The ordinary/default dispatcher remains behavior-compatible; only an
// explicit live-worker option activates the bounded doubles frontier.
const OPTIMIZED_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '6109e41cae1c8711aed43c7e2f104d621beab314c0e6bcdf277901b2f0c4d690',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '953fd056d24e7491d54af9203c6cf3458cf0b959d4aff23773f134c3302a6187',
});
// Previous production policy: complete two-candidate live-doubles reply
// distributions plus the generated-sequence transition fast path. Keep the
// earlier tuples above immutable because their cache/evidence namespaces are
// historical artifacts, not aliases for this runtime.
const TACTICAL_LIVE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '6c8c2e58287d73f855e4bb5b34fcee4f1e4eec91bb4c2c927370f50ad781fe89',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'fe6e2d805d007e03a737c8c765c0d68786ad1820a55fa74212f3ddb0ead130a5',
});
// JSYS-DECV priority re-audit: complete double-sequence generation is reduced
// to the same bounded candidate/tactical envelope before scoring, and the
// pure-race home-entry gate consumes only canonical points/off-derived state.
// History, clocks, names and analysis metadata remain irrelevant to cache keys.
const PREVIOUS_JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '541f4c011df371fe8201de56edd189d49ab40c18bf216c2c4b3dc080cf0733aa',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'cc5a6eecd911d9a8413732ee3778f7a26945740c0f7793e1e7db4d3e204d921d',
});
// Final JSYS audit guard before the live-latency scope correction:
// malformed/incomplete positions cannot activate the opponent-home-ready race
// policy used by the exact archived game states.
const PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '904e7062dcb499ed120ab92d3818e1b77227d5df51c8dfdb55d05f238ba52d6a',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'c53a284754c7aa254e7b83064afc73d8aa63edce2993d0bd140dd7ee02fffb9a',
});
// Current JSYS policy: exhaustive doubles are limited to positions whose start
// zone is already clear. This preserves the reviewed late home-entry choices
// while keeping earlier contact turns inside the live planner budget.
const JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'c64f47e25f0580f7a42f11c0adf01b42bf60739a4c925039ed33c4d7339049b9',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '469d9d3a7a2cabe021a8c3c084549f8ac6d4b38f36eee1d4dde72ab0adcad87c',
});
// The f86 learning release changes only the minimum for already confirmed,
// exact server-causal observations. With frozen empty experience, it makes no
// different choice and reads no metadata omitted by canonicalNativeState.
// Keep the c64f tuple above as a distinct historical cache namespace.
const CAUSAL_TRANSFER_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'f86ffd7312a574935eaa4dc158aee777336762cd22e701143fa732d86f7a05f2',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'b02547a941ec58878d8bfc0ef7a51438e2164eac069da4719458bb1124c70bd9',
});
// The new clear-final-race gate reads only canonical points/off and game
// geometry. Keep its cache namespace distinct from every earlier policy; the
// cold planner's metadata independence is checked with a real archived race
// position in tests/long-bot-native-cohort-cache.test.js.
const CLEAR_FINAL_RACE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '5cc8ff5d3120c3afd257e7cd1a17827814ef3896b20c316f778a6863d12768a0',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'baf9e0b949af53604a744dce9ac2c760af2114afb758fcf8076fc4441d78bab9',
});
// D3FM coverage adds an analytical reservation using only canonical board,
// dice and off counts. Keep the previous cold-cache namespace immutable.
const THREATENED_START_ZONE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '68d4a4f645374a29af252518d4391ddebe7ea200973aeb3852446be2e54a251d',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'd7852ca2fccee86d0a9b9f2bae2c31d712eeaf41abc726a621d0224fd962a681',
});
// Remaining-route separation is a new strategy, not an alias for v39-era
// decisions or learned evidence. Preserve every older cache namespace.
const SEPARATED_RACE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '5b13ec7702cf503c2fee59c3b5b99ca5de630060eb6df03732ab6de4b221a605',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '33f6861711beec59ea9eb03b073736f36822d6af3b96e088ef350d931a3be9df',
});
// Opening support reads only canonical points/off/winner/variant. Its native
// metadata-independence test covers an active 2-5-6 decision. This is a new
// strategy identity; all historical tuples and namespaces remain unchanged.
const OPENING_SUPPORT_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '944b8a98e0e1d75e54ad6a1f89dd915570332ecf06cf29ad1f51ff3307fd4bc3',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'dfc49fd55f9e40145a871ed7e08fdeee907f5774c32c416086fbf4379f2db457',
});
// The first-entry guard compares reply scores and board-only metrics. The
// widened separated-race proof still reads only points, bar and borne-off.
const FIRST_ENTRY_FENCE_DEFENSE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'd3065eed7070f4fa763065b58f010bb5823b6830d6fb6f8a6bc3fc692056a109',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'ca07b2cff8fbc3fa85c2bb56c0bab5e18c8543e08d4968647597bab69086c40b',
});
// The contact-fence reference uses the canonical board and dice only.
const CONTACT_FENCE_DEFENSE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '91355600fc8e60029a6093941996c462a73785ba6ffc90318ec4b596de4e7dac',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '9fe48c54a6dc8c1d91c9566b604c92cef2af65703d9a226323ed219797a1ae5e',
});
// Quarter geometry is derived only from canonical board/off counts. Its exact
// source tuple receives a separate namespace; old audited tuples stay intact.
const QUARTER_GEOMETRY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'd33a1c6219a986aee5e64312d233fa38db5aeb86e84aa13e6cd3578918d38306',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'ce5d1150655fd642e77f04488819eb5003b63413b712ed962144d6adf1a65bf3',
});
// Adaptive assessment reads canonical board, turn, dice and result only.
// Preserve all historical cache namespaces and bind this policy separately.
const ADAPTIVE_COUNTERPLAY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '1aebb4b1b4ef8cf9fe02f86748d8dc3a9f41376710ac74b475f3b30011821946',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'cb0902f60ece78841a400b1448662183de2312f42ddfb7c7dc4eaa294d558a69',
});
// Exact-position board advice reads only canonical rules state. Cold
// continuations contain no advice; the metadata-independence tests audit this
// new tuple separately without relabelling historical caches or evidence.
const BOARD_MODEL_LEARNING_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '2eac358adb59616fd96c7fe84fad43ef252d010906d6f6d7c69ac46c92c207b2',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '91228846724b92af4ca25ecbf9f16fb05257f6605c83150bcfc46832faa61fd8',
});
// Advice transfer changes learned choices; cold continuations still depend only
// on canonical state and the exact audited native runtime.
const LIVE_TRANSFER_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '7a263bcd3a44b7248b1b369e18dd552f1a5053e4f0772561f13c9a95e56abfa7',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'eaef5de3e3125b41d6fc8b9b229416a70d94986ad327039c646a74cd44bd1389',
});
// The library safety guard affects model overrides only. Cold continuations
// remain canonical; this independently pinned tuple has no historical alias.
const TRAINING_LIBRARY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'db212e88d758f309b3ac3027c857acc55e8a415d1cdf4da3b5d753eea82be10b',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '1a1b19b954230e7b21c7a1a5b3c829937e6922e04690d51a02a3010cdd99a7e9',
});
// The head-exit guard changes model overrides only. Empty-experience native
// continuations keep their own newly audited namespace; all old tuples stay.
const HEAD_ESCAPE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '1df51161ea08533712a1f392adc76a7116b4f20bf0e566c1ca244a9d46295f0a',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'dc1402ccf10a0faf97e601335cd081d1b190ec3636f13b35b39f0d0ffb8da3f1',
});
// Contact defense changes choices and has its own immutable cold-cache tuple.
// Canonical board/dice/off remain the complete planner input.
const CONTACT_DEFENSE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '06611894f7abdfe158a431d564f05bf47772ff05b1a684f26bacb775b711578a',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '01f998d2ce337a25af782ec7090bd7301905286d0c60daa41b95387c2b3c753b',
});
// Legacy transfer requires the original board's defensive context. The cold
// cache keeps a distinct source tuple; every published predecessor stays pinned.
const DEFENSIVE_TRANSFER_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'd8cfc3442dd5c9e81a8f13bfe34052a86aa6df4bbf3fe9b7e3aca780161dece9',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'f570c3051b8e6e469d5c66030573597f04aa218aa4a8613028fb538a5161a6cd',
});
// Mandatory legal replies have a distinct cold-cache identity. Published
// predecessor tuples and their completed statistical cohorts stay unchanged.
const LEGAL_REPLY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '9417fd02f1f6957e878c0376aa00dbf91d2c6e3065269d27a3b2846b52e3ff13',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'e5e8e9d8e0fa11912c186e1e40864f78381cdcfaea26504264ff467757b04920',
});
// Deep lesson comparisons have their own immutable cache identity. Older
// policy cohorts and terminal evidence keep their original namespaces.
const DEEP_LESSON_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '4f657d76f2d0e13d6ed2c09b123a52747140d76227a6703f7cb08cd03d4d8b98',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '727523ba3ee8f966efe1dd63138d5831671f38e1e3d5b8f41336bfa82fb6150d',
});
// Home and fence defense comparisons have their own immutable cache identity. Older
// policy cohorts and terminal evidence keep their original namespaces.
const HOME_FENCE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'ff395b4193f2a9b63741cf6ae44d320cc844576d7f26c8f873905c54898dc6b3',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '4e11e72fab2809d6a1037e226c6b0a0d3e53f7ddfb27bf6690aeddee8870783e',
});
// Scoped metric reuse comparisons have their own immutable cache identity. Older
// policy cohorts and terminal evidence keep their original namespaces.
const METRIC_REUSE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '2cf2a28743ea7c8cbfaa111418fe04bef5604ad98aa419ac2eb6292a36cad888',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'e557b7a4c5c3d7a9707ba84c88ebc5b7f92f00de90ce82d8a4b384f1c8b60cff',
});
// Race and contact balance comparisons use their own immutable cache identity.
// Historical terminal evidence remains bound to its original policy.
const RACE_BALANCE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: 'e6d29ccbe50e39cab1e6a4b79e9d7487f960f8ae2fe10ee2478f3714f4c8423d',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: 'fc0e0f0665fc28325bf1b42de924bfe305becc1a2e0edca7bc0848a688795466',
});
// Safe home-progress comparisons retain laggard and route-distribution guards.
// Earlier candidate and terminal evidence keep their original namespaces.
const RACE_BALANCE_SAFETY_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '1dbe3f84b75dce57245c658c81e86775aa27666c473710692ffcd1c10906c1ca',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '8254ce72f3552238d1a7c88824882d11dbeee482b9a607d1b8bcfb33ff1f535f',
});
// Fence candidates have a separate native cache. Model transfer does not
// authorize historical rollouts or terminal outcomes under this policy.
const FENCE_ATTACK_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '70cabec12b48dce6a587e06906052e85dd7e24ff2ce7ea2b03cc1d7b441b9410',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '041c4fdf4e59239fbc251c77e1c06265156aa824e7da431d0f9496065b84d546',
});
// The rescue-aware policy has its own native cache, without reusing terminal evidence.
const RESCUE_AWARE_NATIVE_CACHE_POLICY = Object.freeze({
  policyImplementationId: '5f1e5bf7a25fc5af558f2447db984eeaf3c1aa42db45d0cfcf42941a80477edb',
  gameBytesDigest: '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  runtimeBytesDigest: '68f5eba3d5dca6216f905e6764c410f631be05c4bc98aa21fb4e40ba8e46cb21',
});
const AUDITED_NATIVE_CACHE_POLICIES = Object.freeze([
  AUDITED_NATIVE_CACHE_POLICY,
  HISTORY_FREE_NATIVE_CACHE_POLICY,
  OPTIMIZED_NATIVE_CACHE_POLICY,
  TACTICAL_LIVE_NATIVE_CACHE_POLICY,
  PREVIOUS_JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY,
  PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY,
  JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY,
  CAUSAL_TRANSFER_NATIVE_CACHE_POLICY,
  CLEAR_FINAL_RACE_NATIVE_CACHE_POLICY,
  THREATENED_START_ZONE_NATIVE_CACHE_POLICY,
  SEPARATED_RACE_NATIVE_CACHE_POLICY,
  OPENING_SUPPORT_NATIVE_CACHE_POLICY,
  FIRST_ENTRY_FENCE_DEFENSE_NATIVE_CACHE_POLICY,
  CONTACT_FENCE_DEFENSE_NATIVE_CACHE_POLICY,
  QUARTER_GEOMETRY_NATIVE_CACHE_POLICY,
  ADAPTIVE_COUNTERPLAY_NATIVE_CACHE_POLICY,
  BOARD_MODEL_LEARNING_NATIVE_CACHE_POLICY,
  LIVE_TRANSFER_NATIVE_CACHE_POLICY,
  TRAINING_LIBRARY_NATIVE_CACHE_POLICY,
  HEAD_ESCAPE_NATIVE_CACHE_POLICY,
  CONTACT_DEFENSE_NATIVE_CACHE_POLICY,
  DEFENSIVE_TRANSFER_NATIVE_CACHE_POLICY,
  LEGAL_REPLY_NATIVE_CACHE_POLICY,
  DEEP_LESSON_NATIVE_CACHE_POLICY,
  HOME_FENCE_NATIVE_CACHE_POLICY,
  METRIC_REUSE_NATIVE_CACHE_POLICY,
  RACE_BALANCE_NATIVE_CACHE_POLICY,
  RACE_BALANCE_SAFETY_NATIVE_CACHE_POLICY,
  FENCE_ATTACK_NATIVE_CACHE_POLICY,
  RESCUE_AWARE_NATIVE_CACHE_POLICY,
]);
const DEFAULT_ROLLOUT_LIMITS = Object.freeze({
  samples: 32,
  minSamples: 32,
  maxUniquePositions: 24,
  maxPlies: 320,
  maxElapsedMs: 300000,
  familywiseAlpha: 0.05,
  minRegretLcb: 0.08,
  cacheMode: NATIVE_CACHE_VERSION,
  cacheMaxEntries: 4096,
  cacheMaxBytes: 8388608,
  // Static ranking spends one node per candidate before tactical replies. Two
  // complete 21-roll reply distributions therefore require 24 + (2 * 21)
  // nodes. Keep this continuation policy explicit so rollouts never compare
  // candidates using truncated tactical samples.
  policy: Object.freeze({ strategyProfile: 'v25', maxCandidates: 24,
    maxTacticalCandidates: 2, analysisNodeBudget: 66 }),
});

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function nativeData(value, seen = new Set(), budget = { nodes: 20000 }, depth = 0) {
  if (--budget.nodes < 0 || depth > 24) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || types.isProxy(value) || seen.has(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (types.isProxy(prototype)) return false;
  if (prototype !== null) {
    const constructor = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
    const expected = Array.isArray(value) ? 'function Array() { [native code] }' : 'function Object() { [native code] }';
    if (typeof constructor !== 'function' || Function.prototype.toString.call(constructor) !== expected) return false;
    if (!Array.isArray(value) && Object.getPrototypeOf(prototype) !== null) return false;
  }
  if ('toJSON' in value) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Array.isArray(value) && Object.keys(value).length !== value.length) return false;
  seen.add(value);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== 'string' || key === 'toJSON') return false;
    if (Array.isArray(value) && key === 'length') continue;
    const descriptor = descriptors[key];
    if (!descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')
      || !nativeData(descriptor.value, seen, budget, depth + 1)) return false;
  }
  seen.delete(value);
  return true;
}

function canonicalNativeState(state) {
  if (!nativeData(state) || !state || state.variant !== 'long' || !['move', 'roll'].includes(state.phase)
    || !['white', 'dark'].includes(state.turn) || state.winner !== null || state.resultType !== null) return null;
  const allowed = new Set(['variant', 'phase', 'turn', 'winner', 'resultType', 'points', 'off', 'bar', 'dice', 'rolled',
    'firstMoveDone', 'headPlayedThisTurn', 'turnMoves', 'score', 'history', 'startedAt', 'finishedAt',
    'turnClock', 'matchScore', 'openingRoll', 'analysis']);
  if (Object.keys(state).some(key => !allowed.has(key)) || !state.points || Array.isArray(state.points)
    || Object.keys(state.points).some(key => !/^(?:[1-9]|1[0-9]|2[0-4])$/.test(key))) return null;
  const totals = { white: 0, dark: 0 };
  const points = Array.from({ length: 24 }, (_, index) => {
    const stack = state.points[index + 1];
    if (stack === undefined) return null;
    if (stack === null) return undefined;
    if (typeof stack !== 'object' || Array.isArray(stack)) return undefined;
    if (!['white', 'dark'].includes(stack.color) || !Number.isSafeInteger(stack.count) || stack.count < 1 || stack.count > 15
      || Object.keys(stack).some(key => !['color', 'count'].includes(key))) return undefined;
    totals[stack.color] += stack.count;
    return [stack.color, stack.count];
  });
  if (points.includes(undefined)) return null;
  for (const color of ['white', 'dark']) {
    if (state.bar?.[color] !== 0 || !Number.isSafeInteger(state.off?.[color]) || state.off[color] < 0
      || state.off[color] > 15 || totals[color] + state.off[color] !== 15
      || typeof state.firstMoveDone?.[color] !== 'boolean' || typeof state.headPlayedThisTurn?.[color] !== 'boolean') return null;
  }
  const validDice = dice => Array.isArray(dice) && dice.length <= 4 && dice.every(die => Number.isSafeInteger(die) && die >= 1 && die <= 6);
  if (!validDice(state.dice) || !validDice(state.rolled) || !Array.isArray(state.turnMoves) || state.turnMoves.length > 4) return null;
  if (state.rolled.length === 4 && !state.rolled.every(die => die === state.rolled[0])) return null;
  if (Object.prototype.hasOwnProperty.call(state, 'history') && !Array.isArray(state.history)) return null;
  for (const key of ['score', 'turnClock', 'matchScore']) {
    if (Object.prototype.hasOwnProperty.call(state, key) && (!state[key] || typeof state[key] !== 'object' || Array.isArray(state[key]))) return null;
  }
  const moves = state.turnMoves.map(move => {
    if (!move || typeof move !== 'object' || Array.isArray(move) || !['white', 'dark'].includes(move.color) || !Number.isSafeInteger(move.from) || move.from < 1 || move.from > 24
      || !Number.isSafeInteger(move.to) || move.to < 0 || move.to > 24 || !Number.isSafeInteger(move.die)
      || move.die < 1 || move.die > 6 || typeof move.bearOff !== 'boolean'
      || Object.keys(move).some(key => !['color', 'from', 'to', 'die', 'bearOff'].includes(key))) return undefined;
    return [move.color, move.from, move.to, move.die, move.bearOff];
  });
  if (moves.includes(undefined)) return null;
  return stableStringify({ variant: state.variant, phase: state.phase, turn: state.turn, winner: state.winner,
    resultType: state.resultType, points, off: [state.off.white, state.off.dark], bar: [state.bar.white, state.bar.dark],
    dice: state.dice, rolled: state.rolled, firstMoveDone: [state.firstMoveDone.white, state.firstMoveDone.dark],
    headPlayedThisTurn: [state.headPlayedThisTurn.white, state.headPlayedThisTurn.dark], turnMoves: moves });
}

// Checkpoints are keys only, never passed back to the planner/rules. Excluding
// growing history here keeps suffix scratch memory bounded linearly in plies.
function nativeCacheCheckpoint(state) {
  if (canonicalNativeState(state) === null) return null;
  const checkpoint = {};
  for (const key of ['variant', 'phase', 'turn', 'winner', 'resultType', 'points', 'off', 'bar', 'dice', 'rolled',
    'firstMoveDone', 'headPlayedThisTurn', 'turnMoves']) checkpoint[key] = state[key];
  return clone(checkpoint);
}

function durableRolloutCheckpointState(state) {
  if (canonicalNativeState(state) === null) return null;
  const checkpoint = clone(state);
  checkpoint.history = [];
  delete checkpoint.analysis;
  return checkpoint;
}

function resumeTerminalRollout(checkpoint, afterState, seeds, limits) {
  if (checkpoint === undefined || checkpoint === null) {
    return { state: clone(afterState), plies: 0, rolls: { white: 0, dark: 0 } };
  }
  const exact = ['schema', 'sampleIndex', 'candidateId', 'seeds', 'plies', 'rolls', 'state',
    'stateHash', 'manifestId', 'checkpointHash'];
  if (!nativeData(checkpoint) || !checkpoint || Array.isArray(checkpoint)
    || stableStringify(Object.keys(checkpoint).sort()) !== stableStringify(exact.sort())
    || checkpoint.schema !== CHECKPOINT_SCHEMA
    || !/^[0-9a-f]{64}$/.test(String(checkpoint.manifestId || ''))
    || !/^[0-9a-f]{64}$/.test(String(checkpoint.checkpointHash || ''))
    || !/^[0-9a-f]{64}$/.test(String(checkpoint.stateHash || ''))
    || stableStringify(checkpoint.seeds) !== stableStringify(seeds)
    || !Number.isSafeInteger(checkpoint.plies) || checkpoint.plies < 1 || checkpoint.plies >= limits.maxPlies
    || !checkpoint.rolls || Object.keys(checkpoint.rolls).sort().join(',') !== 'dark,white'
    || !['white', 'dark'].every(color => Number.isSafeInteger(checkpoint.rolls[color])
      && checkpoint.rolls[color] >= 0 && checkpoint.rolls[color] <= limits.maxPlies)
    || checkpoint.rolls.white + checkpoint.rolls.dark !== checkpoint.plies
    || canonicalNativeState(checkpoint.state) === null
    || digest(stableStringify(checkpoint.state)) !== checkpoint.stateHash
    || checkpoint.state.phase !== 'roll' || checkpoint.state.winner !== null
    || checkpoint.state.resultType !== null || checkpoint.state.dice.length !== 0
    || checkpoint.state.rolled.length !== 0 || checkpoint.state.turnMoves.length !== 0
    || checkpoint.state.headPlayedThisTurn.white !== false
    || checkpoint.state.headPlayedThisTurn.dark !== false) {
    throw new Error('Authenticated terminal rollout checkpoint is invalid');
  }
  return { state: clone(checkpoint.state), plies: checkpoint.plies, rolls: clone(checkpoint.rolls) };
}

function createNativeColdCohortCache(runtime, limits, attestation = {}, hashKey = digest) {
  const stats = { mode: limits.cacheMode, version: NATIVE_CACHE_VERSION, enabled: false, bypassReason: '',
    namespaceFingerprint: null, planHits: 0, planMisses: 0, suffixHits: 0, suffixMisses: 0, evictions: 0, entries: 0, bytes: 0 };
  const entries = new Map();
  const experience = () => runtime.engine.experienceReplaySnapshot?.();
  let initialExperience;
  try { initialExperience = experience(); } catch { /* Bypass uninspectable experience. */ }
  const canonicalCold = value => nativeData(value) && value?.size === 0 && Array.isArray(value.patterns) && value.patterns.length === 0;
  const auditedPolicy = AUDITED_NATIVE_CACHE_POLICIES.find(policy => Object.entries(policy)
    .every(([key, value]) => (key === 'policyImplementationId' ? runtime.engine[key] : runtime[key]) === value));
  if (limits.cacheMode !== NATIVE_CACHE_VERSION) stats.bypassReason = 'cache-off';
  else if (!nativeData(limits.policy) || !nativeData(attestation) || !attestation || Array.isArray(attestation)) stats.bypassReason = 'native-namespace-invalid';
  else if (!Number.isSafeInteger(limits.cacheMaxEntries) || limits.cacheMaxEntries < 1 || limits.cacheMaxEntries > 4096
    || !Number.isSafeInteger(limits.cacheMaxBytes) || limits.cacheMaxBytes < 1 || limits.cacheMaxBytes > 33554432) stats.bypassReason = 'cache-caps-invalid';
  else if (!auditedPolicy) stats.bypassReason = 'native-implementation-not-audited';
  else if (Object.keys(attestation).length && (attestation.policyImplementationId !== runtime.engine.policyImplementationId
    || attestation.gameBytesDigest !== runtime.gameBytesDigest || attestation.runtimeBytesDigest !== runtime.runtimeBytesDigest
    || typeof attestation.runtimeDigest !== 'string' || !/^[0-9a-f]{64}$/.test(attestation.runtimeDigest))) stats.bypassReason = 'native-attestation-mismatch';
  else if (!canonicalCold(initialExperience)) stats.bypassReason = 'experience-not-cold';
  else {
    stats.enabled = true;
    stats.namespaceFingerprint = digest(stableStringify({ version: NATIVE_CACHE_VERSION, ...auditedPolicy,
      workerRuntimeDigest: attestation.runtimeDigest || null, policy: limits.policy, experience: initialExperience,
      node: process.versions.node, v8: process.versions.v8 }));
  }
  const initialCanonical = canonicalCold(initialExperience) ? stableStringify(initialExperience) : null;
  const identity = () => stableStringify({ policyImplementationId: runtime.engine.policyImplementationId,
    gameBytesDigest: runtime.gameBytesDigest, runtimeBytesDigest: runtime.runtimeBytesDigest,
    policy: limits.policy, cacheMode: limits.cacheMode, cacheMaxEntries: limits.cacheMaxEntries,
    cacheMaxBytes: limits.cacheMaxBytes, attestation });
  const initialIdentity = stats.enabled ? identity() : null;
  const planImplementation = runtime.engine.plan;
  const ruleImplementations = ['applyRoll', 'applyMove', 'hasAnyMoves', 'endTurn'].map(key => runtime.game[key]);
  function disable(reason) {
    stats.enabled = false; stats.bypassReason = reason; entries.clear(); stats.entries = 0; stats.bytes = 0;
    return false;
  }
  function guard() {
    if (!stats.enabled) return false;
    if (!nativeData(limits.policy) || !nativeData(attestation) || identity() !== initialIdentity
      || runtime.engine.plan !== planImplementation
      || ['applyRoll', 'applyMove', 'hasAnyMoves', 'endTurn'].some((key, index) => runtime.game[key] !== ruleImplementations[index])) {
      return disable('native-identity-drift');
    }
    let current;
    try { current = experience(); } catch { current = null; }
    if (!canonicalCold(current) || stableStringify(current) !== initialCanonical) {
      return disable('experience-drift');
    }
    return true;
  }
  function canonical(kind, state, cursor) {
    if (!guard()) return null;
    const stateKey = canonicalNativeState(state);
    if (stateKey === null) return null;
    if (kind === 'suffix' && (!nativeData(cursor) || !cursor || !['white', 'dark'].every(color => Number.isSafeInteger(cursor.seeds?.[color])
      && cursor.seeds[color] > 0 && cursor.seeds[color] <= 0xffffffff && Number.isSafeInteger(cursor.rolls?.[color]) && cursor.rolls[color] >= 0))) return null;
    return `${stats.namespaceFingerprint}\0${kind}\0${stateKey}\0${kind === 'suffix' ? stableStringify(cursor) : ''}`;
  }
  function get(kind, state, cursor) {
    const preimage = canonical(kind, state, cursor);
    if (preimage === null) return null;
    const key = hashKey(preimage), entry = entries.get(key);
    if (!entry || entry.preimage !== preimage) { stats[`${kind}Misses`] += 1; return null; }
    entries.delete(key); entries.set(key, entry); stats[`${kind}Hits`] += 1;
    return clone(entry.value);
  }
  function put(kind, state, cursor, value) {
    const preimage = canonical(kind, state, cursor);
    if (preimage === null || !nativeData(value)) return;
    const key = hashKey(preimage), bytes = Buffer.byteLength(preimage) + Buffer.byteLength(stableStringify(value));
    if (bytes > limits.cacheMaxBytes) return;
    if (entries.has(key)) { stats.bytes -= entries.get(key).bytes; entries.delete(key); }
    while (entries.size >= limits.cacheMaxEntries || stats.bytes + bytes > limits.cacheMaxBytes) {
      const oldest = entries.keys().next().value; stats.bytes -= entries.get(oldest).bytes; entries.delete(oldest); stats.evictions += 1;
    }
    entries.set(key, { preimage, value: clone(value), bytes }); stats.bytes += bytes; stats.entries = entries.size;
  }
  return { observation: () => ({ ...stats }), enabled: guard,
    getPlan: state => get('plan', state), putValidatedPlan: (state, plan) => {
      if (nativeData(plan) && Array.isArray(plan) && plan.length <= 4 && plan.every(move => move
        && Number.isSafeInteger(move.from) && move.from >= 1 && move.from <= 24
        && Number.isSafeInteger(move.die) && move.die >= 1 && move.die <= 6
        && Object.keys(move).every(key => ['from', 'die'].includes(key)))) put('plan', state, null, plan);
    },
    getSuffix: (state, cursor) => get('suffix', state, cursor),
    putTerminalSuffix: (state, cursor, terminal) => {
      if (terminal?.complete === true && ['white', 'dark'].includes(terminal.winner)
        && Number.isSafeInteger(terminal.plies) && terminal.plies > 0) put('suffix', state, cursor, { winner: terminal.winner, plies: terminal.plies });
    } };
}

// Retain only validated native cold caches across resumable slices. The
// namespace, exact VM object and the existing drift guards all must match.
// Rules, policy decisions, fixed dice streams and terminal contracts stay
// unchanged; the same deterministic work need not be repeated after a slice.
function createProcessNativeCacheProvider(createCache, maxScopes = 2) {
  if (typeof createCache !== 'function' || !Number.isInteger(maxScopes)
    || maxScopes < 1 || maxScopes > 2) throw new Error('Invalid native cache scope bound');
  const scopes = new Map();
  return function processNativeCache(runtime, limits, attestation = {}) {
    const fresh = createCache(runtime, limits, attestation);
    const key = fresh.observation().namespaceFingerprint;
    if (!key || !fresh.enabled()) return fresh;
    const previous = scopes.get(key);
    if (previous?.runtime === runtime && previous.cache.enabled()) {
      scopes.delete(key); scopes.set(key, previous);
      return previous.cache;
    }
    scopes.delete(key); scopes.set(key, { runtime, cache: fresh });
    while (scopes.size > maxScopes) scopes.delete(scopes.keys().next().value);
    return fresh;
  };
}
const processNativeColdCohortCache = createProcessNativeCacheProvider(createNativeColdCohortCache);

function derivePairedSeeds(stateId, sampleIndex) {
  const seed = color => {
    for (let counter = 0; counter < 100; counter += 1) {
      const bytes = crypto.createHash('sha256')
        .update('nardu/long-causal-rollout/dice/v1\0')
        .update(stateId).update('\0').update(String(sampleIndex))
        .update('\0').update(color).update('\0').update(String(counter)).digest();
      const value = bytes.readUInt32BE(0);
      if (value !== 0) return value;
    }
    throw new Error('Unable to derive a nonzero rollout seed');
  };
  return { white: seed('white'), dark: seed('dark') };
}

function simultaneousHoeffding(wins, samples, candidates, alpha = 0.05) {
  if (!Number.isInteger(wins) || !Number.isInteger(samples) || samples < 1 || wins < 0 || wins > samples) {
    throw new Error('Invalid terminal rollout counts');
  }
  // Each marginal one-sided event receives alpha/(2*K). The union bound
  // remains valid when candidate outcomes share the same future dice.
  const epsilon = Math.sqrt(Math.log(2 * Math.max(1, candidates) / alpha) / (2 * samples));
  const rate = wins / samples;
  return {
    lower: Math.max(0, rate - epsilon),
    upper: Math.min(1, rate + epsilon),
    epsilon,
    method: 'hoeffding-union-bound-v1',
  };
}

function applyCompleteAction(runtime, decision, candidate) {
  const state = stateFromSnapshot(decision.stateSnapshotV2);
  for (const move of candidate.moves || []) {
    if (!runtime.game.applyMove(state, Number(move.from), Number(move.die), { autoEnd: false })) {
      throw new Error('Counterfactual action is illegal');
    }
    if (state.winner) break;
  }
  if (afterPositionKey(state) !== afterPositionKey(candidate)) {
    throw new Error('Counterfactual action after-state mismatch');
  }
  if (!state.winner && runtime.game.hasAnyMoves(state)) {
    throw new Error('Counterfactual action did not consume every required move');
  }
  if (!state.winner) runtime.game.endTurn(state);
  return state;
}

function playTerminalRollout(runtime, afterState, botColor, seeds, limits, startedAt, metadata = {}) {
  const resumed = resumeTerminalRollout(metadata.resumeCheckpoint, afterState, seeds, limits);
  const state = resumed.state;
  const streams = {
    white: createDiceStream(seeds.white),
    dark: createDiceStream(seeds.dark),
  };
  let plies = resumed.plies;
  let lastSavedPly = resumed.plies;
  let pendingCheckpoint = null;
  const rolls = resumed.rolls;
  for (const color of ['white', 'dark']) {
    for (let index = 0; index < rolls[color]; index += 1) streams[color].roll();
  }
  const visited = [];
  const cache = metadata.nativeCache;
  // Winner/total-plies is the ONLY rollout result contract. Under the exact
  // audited native cold policy, durable history is write-only telemetry and
  // does not feed rules/features. Do not project it on custom/unknown paths.
  const projectHistory = metadata.nativeHistoryProjection === true && cache?.enabled();
  const expired = () => Date.now() - startedAt > limits.maxElapsedMs;
  function flushCheckpoint() {
    if (!pendingCheckpoint) return;
    metadata.saveCheckpoint(pendingCheckpoint);
    lastSavedPly = pendingCheckpoint.plies;
    pendingCheckpoint = null;
  }
  function timedOut() {
    flushCheckpoint();
    return { complete: false, reason: 'rollout-time-limit' };
  }
  function sealVisited(winner, totalPlies) {
    for (const entry of visited) cache.putTerminalSuffix(entry.state, entry.cursor,
      { complete: true, winner, plies: totalPlies - entry.plies });
  }
  while (!state.winner && plies < limits.maxPlies) {
    if (projectHistory && cache.enabled()) state.history = [];
    if (expired()) return timedOut();
    if (cache?.enabled() && state.phase === 'roll') {
      const cursor = { seeds: { ...seeds }, rolls: { ...rolls } };
      if (expired()) return timedOut();
      const terminal = cache.getSuffix(state, cursor);
      if (expired()) return timedOut();
      if (terminal && terminal.plies <= limits.maxPlies - plies) {
        sealVisited(terminal.winner, plies + terminal.plies);
        return { complete: true, winner: terminal.winner, botWon: terminal.winner === botColor, plies: plies + terminal.plies };
      }
      const checkpoint = nativeCacheCheckpoint(state);
      if (checkpoint) visited.push({ state: checkpoint, cursor, plies });
    }
    plies += 1;
    if (state.phase === 'roll') { rolls[state.turn] += 1; runtime.game.applyRoll(state, streams[state.turn].roll()); }
    if (state.phase !== 'move') return { complete: false, reason: 'rollout-phase-invalid' };
    const beforePlan = cache?.enabled() ? nativeCacheCheckpoint(state) : null;
    if (expired()) return timedOut();
    const cachedPlan = beforePlan ? cache.getPlan(state) : null;
    if (expired()) return timedOut();
    const plan = cachedPlan || runtime.engine.plan(state, limits.policy);
    let appliedPlanMoves = 0;
    for (const move of Array.isArray(plan) ? plan : []) {
      if (!runtime.game.applyMove(state, move.from, move.die, { autoEnd: false })) {
        return { complete: false, reason: 'rollout-policy-illegal' };
      }
      appliedPlanMoves += 1;
      if (state.winner) break;
    }
    if (!state.winner && runtime.game.hasAnyMoves(state)) {
      return { complete: false, reason: 'rollout-policy-incomplete' };
    }
    if (beforePlan && !cachedPlan && Array.isArray(plan) && appliedPlanMoves === plan.length) cache.putValidatedPlan(beforePlan, plan);
    if (!state.winner) runtime.game.endTurn(state);
    if (!state.winner && plies < limits.maxPlies && typeof metadata.saveCheckpoint === 'function') {
      const durableState = durableRolloutCheckpointState(state);
      if (!durableState || durableState.phase !== 'roll') {
        return { complete: false, reason: 'rollout-checkpoint-state-invalid' };
      }
      // The next iteration can expire after applying the next roll. Preserve
      // the last completed roll boundary for a final cooperative flush.
      pendingCheckpoint = { state: durableState, plies, rolls: { ...rolls } };
      if (lastSavedPly === 0 || plies - lastSavedPly >= DURABLE_CHECKPOINT_PLY_INTERVAL) flushCheckpoint();
    }
  }
  if (!state.winner) return { complete: false, reason: 'rollout-ply-limit' };
  sealVisited(state.winner, plies);
  return {
    complete: true,
    winner: state.winner,
    botWon: state.winner === botColor,
    plies,
  };
}

function normalizedLimits(options = {}) {
  const source = options.rolloutLimits || {};
  const positive = (value, fallback, maximum) => (
    Number.isInteger(value) && value > 0 ? Math.min(value, maximum) : fallback
  );
  return {
    samples: positive(source.samples, DEFAULT_ROLLOUT_LIMITS.samples, 128),
    minSamples: positive(source.minSamples, DEFAULT_ROLLOUT_LIMITS.minSamples, 128),
    maxUniquePositions: positive(source.maxUniquePositions, DEFAULT_ROLLOUT_LIMITS.maxUniquePositions, 256),
    maxPlies: positive(source.maxPlies, DEFAULT_ROLLOUT_LIMITS.maxPlies, 600),
    maxElapsedMs: positive(source.maxElapsedMs, DEFAULT_ROLLOUT_LIMITS.maxElapsedMs, 3600000),
    familywiseAlpha: typeof source.familywiseAlpha === 'number' && source.familywiseAlpha > 0 && source.familywiseAlpha <= 0.05
      ? source.familywiseAlpha : DEFAULT_ROLLOUT_LIMITS.familywiseAlpha,
    minRegretLcb: typeof source.minRegretLcb === 'number' && source.minRegretLcb >= 0.08
      ? source.minRegretLcb : DEFAULT_ROLLOUT_LIMITS.minRegretLcb,
    cacheMode: source.cacheMode === undefined ? DEFAULT_ROLLOUT_LIMITS.cacheMode
      : source.cacheMode === NATIVE_CACHE_VERSION ? NATIVE_CACHE_VERSION : 'off',
    cacheMaxEntries: source.cacheMaxEntries === undefined ? DEFAULT_ROLLOUT_LIMITS.cacheMaxEntries
      : Number.isSafeInteger(source.cacheMaxEntries) && source.cacheMaxEntries >= 1 && source.cacheMaxEntries <= 4096
        ? source.cacheMaxEntries : 0,
    cacheMaxBytes: source.cacheMaxBytes === undefined ? DEFAULT_ROLLOUT_LIMITS.cacheMaxBytes
      : Number.isSafeInteger(source.cacheMaxBytes) && source.cacheMaxBytes >= 1 && source.cacheMaxBytes <= 33554432
        ? source.cacheMaxBytes : 0,
    policy: {
      strategyProfile: 'v25',
      maxCandidates: positive(source.policy?.maxCandidates, DEFAULT_ROLLOUT_LIMITS.policy.maxCandidates, 128),
      maxTacticalCandidates: positive(source.policy?.maxTacticalCandidates,
        DEFAULT_ROLLOUT_LIMITS.policy.maxTacticalCandidates, 4),
      analysisNodeBudget: positive(source.policy?.analysisNodeBudget, DEFAULT_ROLLOUT_LIMITS.policy.analysisNodeBudget, 480),
    },
  };
}

function validatePairedOutcomeEvidence(rollout, decision, legalCandidates) {
  const coverage = rollout?.coverage;
  const samples = coverage?.samplesPerCandidate;
  const candidates = Array.isArray(rollout?.candidates) ? rollout.candidates : [];
  const legalKeys = new Set((legalCandidates || []).map(afterPositionKey));
  if (
    rollout?.ok !== true || rollout?.outcomeUsed !== false
    || rollout.scoreSemantics !== SCORE_SEMANTICS
    || coverage?.complete !== true || coverage?.commonDiceStreams !== true
    || coverage?.frozenPolicy !== true || coverage?.confidenceBoundsComplete !== true
    || coverage?.confidenceMethod !== 'hoeffding-union-bound-v1'
    || !Number.isInteger(samples) || samples < 32 || samples > 128
    || candidates.length !== legalKeys.size || candidates.length < 2
    || coverage.candidateCount !== candidates.length
    || coverage.terminalOutcomes !== candidates.length * samples
    || !/^[0-9a-f]{64}$/.test(String(rollout.seedFingerprint || ''))
    || !/^[0-9a-f]{64}$/.test(String(rollout.policyFingerprint || ''))
    || !(rollout.limits?.familywiseAlpha > 0 && rollout.limits.familywiseAlpha <= 0.05)
  ) return 'rollout-evidence-contract-invalid';
  const seen = new Set();
  for (const candidate of candidates) {
    const key = afterPositionKey(candidate);
    if (!legalKeys.has(key) || seen.has(key)) return 'rollout-candidate-coverage-incomplete';
    seen.add(key);
    if (
      candidate.rolloutSamples !== samples
      || !Number.isInteger(candidate.rolloutWins)
      || candidate.rolloutWins < 0 || candidate.rolloutWins > samples
      || !/^[0-9a-f]{64}$/.test(String(candidate.outcomeFingerprint || ''))
    ) return 'rollout-counts-invalid';
    const bounds = simultaneousHoeffding(
      candidate.rolloutWins, samples, candidates.length, rollout.limits.familywiseAlpha,
    );
    if (
      Math.abs(candidate.policyScore - candidate.rolloutWins / samples) > 1e-12
      || Math.abs(candidate.policyScoreLcb - bounds.lower) > 1e-12
      || Math.abs(candidate.policyScoreUcb - bounds.upper) > 1e-12
      || ![candidate.policyScore, candidate.policyScoreLcb, candidate.policyScoreUcb].every(Number.isFinite)
    ) return 'rollout-bounds-invalid';
  }
  const selected = candidates.find(candidate => (
    afterPositionKey(candidate) === afterPositionKey(decision.selected)
    && canonicalMoveKey(candidate.moves) === canonicalMoveKey(decision.selected.moves)
  ));
  if (!selected) return 'rollout-exact-selected-action-missing';
  const recommended = [...candidates].sort((left, right) => (
    right.policyScore - left.policyScore || afterPositionKey(left).localeCompare(afterPositionKey(right))
    || canonicalMoveKey(left.moves).localeCompare(canonicalMoveKey(right.moves))
  ))[0];
  if (
    afterPositionKey(recommended) !== rollout.recommendationPositionKey
    || Math.abs(rollout.regret - (recommended.policyScore - selected.policyScore)) > 1e-12
    || Math.abs(rollout.regretLcb - (recommended.policyScoreLcb - selected.policyScoreUcb)) > 1e-12
    || !Number.isFinite(rollout.regret) || !Number.isFinite(rollout.regretLcb)
  ) return 'rollout-recommendation-contract-invalid';
  return '';
}

function failure(reason, details = {}) {
  return { ok: false, reason, outcomeUsed: false, ...details };
}

async function generatePairedPolicyOutcomes(decision, legalCandidates, options = {}) {
  const limits = normalizedLimits(options);
  if (limits.samples < limits.minSamples || limits.minSamples < 32) {
    return failure('rollout-sample-gate');
  }
  const candidates = [...(Array.isArray(legalCandidates) ? legalCandidates : [])]
    .sort((left, right) => afterPositionKey(left).localeCompare(afterPositionKey(right)));
  if (candidates.length < 2) return failure('rollout-alternatives-missing');
  if (candidates.length > limits.maxUniquePositions) return failure('rollout-position-limit');
  const uniqueKeys = new Set(candidates.map(afterPositionKey));
  if (uniqueKeys.size !== candidates.length || uniqueKeys.has('')) {
    return failure('rollout-candidate-identity-invalid');
  }
  const stateId = digest(`nardu/long-causal-rollout/state/v1\0${stableStringify(decision.stateSnapshotV2)}`);
  const selectedKey = afterPositionKey(decision.selected);
  const selected = candidates.find(candidate => afterPositionKey(candidate) === selectedKey);
  if (!selected) return failure('rollout-selected-candidate-missing');
  const runtime = options.runtime || loadRuntime(options);
  if (options.trustedOfflineTerminalJournal !== undefined && (options.runtime || options.outcomeRunner
    || !options.terminalJournalBindings || !nativeData(options.terminalJournalBindings))) {
    return failure('terminal-journal-requires-verified-native-offline-bindings');
  }
  runtime.engine.setExperience([], 'server-causal-rollout');
  // Advertised native fingerprints are not authority on an injected adapter.
  const bypass = options.runtime || options.outcomeRunner ? 'custom-runtime-or-runner' : '';
  const nativeCache = bypass ? null : processNativeColdCohortCache(runtime, limits, options.nativeCacheAttestation || {});
  const cacheObservation = () => nativeCache ? nativeCache.observation() : {
    mode: limits.cacheMode, version: NATIVE_CACHE_VERSION, enabled: false, bypassReason: bypass,
    namespaceFingerprint: null, planHits: 0, planMisses: 0, suffixHits: 0, suffixMisses: 0,
    evictions: 0, entries: 0, bytes: 0,
  };
  // The slice budget belongs to NEW terminal simulation, not authenticated
  // journal recovery. Opening a large durable cohort and replaying its saved
  // prefix are bounded I/O, but charging them can make every retry expire at
  // the same active checkpoint forever. Start this clock lazily at the first
  // unfinished slot reached after the saved prefix.
  let startedAt = null;
  const accumulators = candidates.map(candidate => ({
    candidate,
    afterState: applyCompleteAction(runtime, decision, candidate),
    outcomes: [],
    wins: 0,
  }));
  const seedsBySample = [];
  const seenSeeds = new Set();
  // Commit all fixed dice streams before the first outcome. Resume cannot
  // choose a subset after observing wins, or turn an old slot into a new seed.
  for (let sample = 0; sample < limits.samples; sample += 1) {
    const seeds = derivePairedSeeds(stateId, sample);
    for (const color of ['white', 'dark']) {
      if (seenSeeds.has(seeds[color])) return failure('rollout-dice-seed-collision');
      seenSeeds.add(seeds[color]);
    }
    seedsBySample.push(seeds);
  }
  const candidateIds = candidates.map(candidate => digest(afterPositionKey(candidate)));
  if (new Set(candidateIds).size !== candidates.length) return failure('rollout-candidate-digest-collision');
  const botColor = decision.color || decision.stateSnapshotV2.turn;
  const journal = options.trustedOfflineTerminalJournal === undefined ? null : createTerminalJournal({
    directory: options.trustedOfflineTerminalJournal.directory,
    manifest: {
      schema: 'long-bot-terminal-cohort-manifest-v1', sampleCount: limits.samples,
      candidateIds, seedsBySample, botColor, maxPlies: limits.maxPlies,
      bindings: {
        ...options.terminalJournalBindings,
        orderedStateCanonical: stableStringify(decision.stateSnapshotV2),
        selectedOrderedMoveKey: canonicalMoveKey(decision.selected.moves),
        selectedAfterPositionKey: selectedKey,
        completeOrderedLegalSet: candidates.map((candidate, index) => ({
          candidateId: candidateIds[index], afterPositionKey: afterPositionKey(candidate),
          orderedMoveKey: canonicalMoveKey(candidate.moves),
        })),
        rolloutLimits: limits,
      },
    },
  });
  let resumedTerminalOutcomes = 0;
  const journalObservation = () => journal ? { ...journal.observation(), resumedTerminalOutcomes } : null;
  let completedTerminalOutcomes = 0;
  const requiredTerminalOutcomes = candidates.length * limits.samples;
  try {
    for (let sample = 0; sample < limits.samples; sample += 1) {
      const seeds = seedsBySample[sample];
      for (const [currentCandidateIndex, accumulator] of accumulators.entries()) {
        const candidateId = candidateIds[currentCandidateIndex];
        const saved = journal?.lookup(sample, candidateId, seeds);
        // Authenticated terminal endpoints are already-completed work. Replay
        // their bounded metadata even after this slice's compute deadline so
        // we always reach the one active checkpoint (or first unfinished
        // slot). Otherwise a timeout while scanning an earlier saved slot can
        // report a cursor that contradicts the later authenticated checkpoint
        // and make a normal resume fail closed in PostgreSQL.
        if (!saved && startedAt === null) startedAt = Date.now();
        if (!saved && Date.now() - startedAt > limits.maxElapsedMs) return failure('rollout-time-limit', {
          coverage: { complete: false, sample, evaluatedCandidates: accumulator.outcomes.length,
            completedTerminalOutcomes, requiredTerminalOutcomes, samplesPerCandidate: limits.samples,
            candidateCount: candidates.length, currentCandidateIndex },
          cacheObservation: cacheObservation(),
          ...(journal ? { terminalJournalObservation: journalObservation() } : {}),
        });
        if (saved) journal?.clearCheckpoint(sample, candidateId, seeds);
        const resumeCheckpoint = saved ? null : journal?.lookupCheckpoint(sample, candidateId, seeds);
        const runner = options.outcomeRunner || playTerminalRollout;
        const outcome = saved ? { ...saved, botWon: saved.winner === botColor } : await runner(
          runtime, accumulator.afterState, botColor,
          seeds, limits, startedAt, { sample, candidate: accumulator.candidate, nativeCache,
            nativeHistoryProjection: !bypass && nativeCache?.enabled() === true,
            ...(journal ? { resumeCheckpoint,
              saveCheckpoint: checkpoint => journal.saveCheckpoint({
                sampleIndex: sample, candidateId, seeds, ...checkpoint,
              }) } : {}) },
        );
        if (
          !outcome?.complete
          || !['white', 'dark'].includes(outcome.winner)
          || typeof outcome.botWon !== 'boolean'
          || outcome.botWon !== (outcome.winner === botColor)
        ) return failure(outcome?.reason || 'rollout-terminal-outcome-incomplete', {
          // Completed endpoints are diagnostics, NOT partial eligible evidence.
          coverage: { complete: false, sample, evaluatedCandidates: accumulator.outcomes.length,
            completedTerminalOutcomes, requiredTerminalOutcomes, samplesPerCandidate: limits.samples,
            candidateCount: candidates.length, currentCandidateIndex },
          cacheObservation: cacheObservation(),
          ...(journal ? { terminalJournalObservation: journalObservation() } : {}),
        });
        if (saved) resumedTerminalOutcomes += 1;
        else if (journal) journal.commit({ sampleIndex: sample, candidateId,
          seeds, winner: outcome.winner, plies: outcome.plies, complete: true });
        accumulator.outcomes.push(outcome.botWon ? 1 : 0);
        completedTerminalOutcomes += 1;
        if (outcome.botWon) accumulator.wins += 1;
      }
    }
    const scores = accumulators.map(accumulator => {
      const interval = simultaneousHoeffding(
        accumulator.wins, limits.samples, candidates.length, limits.familywiseAlpha,
      );
      return {
        ...accumulator.candidate,
        policyScore: accumulator.wins / limits.samples,
        policyScoreLcb: interval.lower,
        policyScoreUcb: interval.upper,
        rolloutWins: accumulator.wins,
        rolloutSamples: limits.samples,
        outcomeFingerprint: digest(accumulator.outcomes.join('')),
      };
    });
    const ranked = [...scores].sort((left, right) => (
      right.policyScore - left.policyScore
      || afterPositionKey(left).localeCompare(afterPositionKey(right))
      || canonicalMoveKey(left.moves).localeCompare(canonicalMoveKey(right.moves))
    ));
    const recommendation = ranked[0];
    const selectedScore = scores.find(candidate => afterPositionKey(candidate) === selectedKey);
    const regret = recommendation.policyScore - selectedScore.policyScore;
    const regretLcb = recommendation.policyScoreLcb - selectedScore.policyScoreUcb;
    return {
      ok: true,
      scoreSemantics: SCORE_SEMANTICS,
      recommendation,
      recommendationPositionKey: afterPositionKey(recommendation),
      selected: selectedScore,
      regret,
      regretLcb,
      eligible: regretLcb > limits.minRegretLcb,
      limits,
      coverage: {
        complete: true,
        candidateCount: scores.length,
        samplesPerCandidate: limits.samples,
        terminalOutcomes: scores.length * limits.samples,
        completedTerminalOutcomes,
        requiredTerminalOutcomes,
        commonDiceStreams: true,
        frozenPolicy: true,
        confidenceBoundsComplete: true,
        confidenceMethod: 'hoeffding-union-bound-v1',
      },
      seedFingerprint: digest(stableStringify(seedsBySample)),
      policyFingerprint: digest(stableStringify(limits.policy)),
      candidates: scores,
      outcomeUsed: false,
      cacheObservation: cacheObservation(),
      ...(journal ? { terminalJournalObservation: journalObservation() } : {}),
    };
  } finally {
    journal?.close();
  }
}

module.exports = {
  AUDITED_NATIVE_CACHE_POLICY,
  HISTORY_FREE_NATIVE_CACHE_POLICY,
  OPTIMIZED_NATIVE_CACHE_POLICY,
  TACTICAL_LIVE_NATIVE_CACHE_POLICY,
  PREVIOUS_JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY,
  PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY,
  JSYS_HOME_PRIORITY_NATIVE_CACHE_POLICY,
  CAUSAL_TRANSFER_NATIVE_CACHE_POLICY,
  CLEAR_FINAL_RACE_NATIVE_CACHE_POLICY,
  THREATENED_START_ZONE_NATIVE_CACHE_POLICY,
  SEPARATED_RACE_NATIVE_CACHE_POLICY,
  OPENING_SUPPORT_NATIVE_CACHE_POLICY,
  FIRST_ENTRY_FENCE_DEFENSE_NATIVE_CACHE_POLICY,
  CONTACT_FENCE_DEFENSE_NATIVE_CACHE_POLICY,
  QUARTER_GEOMETRY_NATIVE_CACHE_POLICY,
  AUDITED_NATIVE_CACHE_POLICIES,
  ADAPTIVE_COUNTERPLAY_NATIVE_CACHE_POLICY,
  BOARD_MODEL_LEARNING_NATIVE_CACHE_POLICY,
  LIVE_TRANSFER_NATIVE_CACHE_POLICY,
  TRAINING_LIBRARY_NATIVE_CACHE_POLICY,
  HEAD_ESCAPE_NATIVE_CACHE_POLICY,
  CONTACT_DEFENSE_NATIVE_CACHE_POLICY,
  DEFENSIVE_TRANSFER_NATIVE_CACHE_POLICY,
  LEGAL_REPLY_NATIVE_CACHE_POLICY,
  DEEP_LESSON_NATIVE_CACHE_POLICY,
  HOME_FENCE_NATIVE_CACHE_POLICY,
  METRIC_REUSE_NATIVE_CACHE_POLICY,
  RACE_BALANCE_NATIVE_CACHE_POLICY,
  RACE_BALANCE_SAFETY_NATIVE_CACHE_POLICY,
  FENCE_ATTACK_NATIVE_CACHE_POLICY,
  RESCUE_AWARE_NATIVE_CACHE_POLICY,
  DEFAULT_ROLLOUT_LIMITS,
  NATIVE_CACHE_VERSION,
  SCORE_SEMANTICS,
  applyCompleteAction,
  derivePairedSeeds,
  canonicalNativeState,
  createNativeColdCohortCache,
  createProcessNativeCacheProvider,
  generatePairedPolicyOutcomes,
  normalizedLimits,
  playTerminalRollout,
  simultaneousHoeffding,
  validatePairedOutcomeEvidence,
};
