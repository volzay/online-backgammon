'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const builder = require('./build-long-bot-engine');
const ROOT = path.join(__dirname, '..');
const OPTIMIZED_RULES = '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623';
const ORIGINAL_LEARNING_POLICY = 'fcdc849c54cb2c12ba4fac25d6b8f4d623e70589674fd77bdb08b16381d46aa1';
const HISTORICAL_COMPATIBLE_RELEASE = 'f86ffd7312a574935eaa4dc158aee777336762cd22e701143fa732d86f7a05f2';
// The clear-final-race and start-zone analytical policies intentionally change
// choices. Neither may learn from a previous policy's evidence by alias.
const CLEAR_FINAL_RACE_POLICY = '5cc8ff5d3120c3afd257e7cd1a17827814ef3896b20c316f778a6863d12768a0';
const START_ZONE_ANALYSIS_POLICY = '68d4a4f645374a29af252518d4391ddebe7ea200973aeb3852446be2e54a251d';
const SEPARATED_RACE_POLICY = '5b13ec7702cf503c2fee59c3b5b99ca5de630060eb6df03732ab6de4b221a605';
const OPENING_SUPPORT_POLICY = '944b8a98e0e1d75e54ad6a1f89dd915570332ecf06cf29ad1f51ff3307fd4bc3';
const FIRST_ENTRY_FENCE_DEFENSE_POLICY = 'd3065eed7070f4fa763065b58f010bb5823b6830d6fb6f8a6bc3fc692056a109';
const CONTACT_FENCE_DEFENSE_POLICY = '91355600fc8e60029a6093941996c462a73785ba6ffc90318ec4b596de4e7dac';
const QUARTER_GEOMETRY_POLICY = 'd33a1c6219a986aee5e64312d233fa38db5aeb86e84aa13e6cd3578918d38306';
const ADAPTIVE_COUNTERPLAY_POLICY = '1aebb4b1b4ef8cf9fe02f86748d8dc3a9f41376710ac74b475f3b30011821946';
const BOARD_MODEL_LEARNING_POLICY = '2eac358adb59616fd96c7fe84fad43ef252d010906d6f6d7c69ac46c92c207b2';
const LIVE_TRANSFER_POLICY = '7a263bcd3a44b7248b1b369e18dd552f1a5053e4f0772561f13c9a95e56abfa7';
const TRAINING_LIBRARY_POLICY = 'db212e88d758f309b3ac3027c857acc55e8a415d1cdf4da3b5d753eea82be10b';
const HEAD_ESCAPE_POLICY = '1df51161ea08533712a1f392adc76a7116b4f20bf0e566c1ca244a9d46295f0a';
const CONTACT_DEFENSE_POLICY = '06611894f7abdfe158a431d564f05bf47772ff05b1a684f26bacb775b711578a';
const DEFENSIVE_TRANSFER_POLICY = 'd8cfc3442dd5c9e81a8f13bfe34052a86aa6df4bbf3fe9b7e3aca780161dece9';
const LEGAL_REPLY_POLICY = '9417fd02f1f6957e878c0376aa00dbf91d2c6e3065269d27a3b2846b52e3ff13';
const DEEP_LESSON_POLICY = '4f657d76f2d0e13d6ed2c09b123a52747140d76227a6703f7cb08cd03d4d8b98';
const HOME_FENCE_POLICY = 'ff395b4193f2a9b63741cf6ae44d320cc844576d7f26c8f873905c54898dc6b3';
const METRIC_REUSE_POLICY = '2cf2a28743ea7c8cbfaa111418fe04bef5604ad98aa419ac2eb6292a36cad888';
const RACE_BALANCE_POLICY = 'e6d29ccbe50e39cab1e6a4b79e9d7487f960f8ae2fe10ee2478f3714f4c8423d';
const RACE_BALANCE_SAFETY_POLICY = '1dbe3f84b75dce57245c658c81e86775aa27666c473710692ffcd1c10906c1ca';
const FENCE_ATTACK_POLICY = '70cabec12b48dce6a587e06906052e85dd7e24ff2ce7ea2b03cc1d7b441b9410';
const RESCUE_AWARE_POLICY = '5f1e5bf7a25fc5af558f2447db984eeaf3c1aa42db45d0cfcf42941a80477edb';
const CURRENT_LONG_BOT_POLICY = RESCUE_AWARE_POLICY;
const PREVIOUS_PRODUCTION_POLICY = '4aede916c0f3a219e84582d3a8277f50b1041d6b7ae541bff7b807c42c82f526';
const PREVIOUS_LIVE_DOUBLES_POLICY = '6109e41cae1c8711aed43c7e2f104d621beab314c0e6bcdf277901b2f0c4d690';
const PREVIOUS_TACTICAL_LIVE_POLICY = '6c8c2e58287d73f855e4bb5b34fcee4f1e4eec91bb4c2c927370f50ad781fe89';
const PREVIOUS_JSYS_HOME_PRIORITY_POLICY = '541f4c011df371fe8201de56edd189d49ab40c18bf216c2c4b3dc080cf0733aa';
const PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_POLICY = '904e7062dcb499ed120ab92d3818e1b77227d5df51c8dfdb55d05f238ba52d6a';
const PREVIOUS_LIVE_JSYS_POLICY = 'c64f47e25f0580f7a42f11c0adf01b42bf60739a4c925039ed33c4d7339049b9';

const SELF_BOUND_POLICIES = Object.freeze([
  RESCUE_AWARE_POLICY, FENCE_ATTACK_POLICY, RACE_BALANCE_SAFETY_POLICY, RACE_BALANCE_POLICY, METRIC_REUSE_POLICY, HOME_FENCE_POLICY, DEEP_LESSON_POLICY, LEGAL_REPLY_POLICY, DEFENSIVE_TRANSFER_POLICY, CONTACT_DEFENSE_POLICY, HEAD_ESCAPE_POLICY, TRAINING_LIBRARY_POLICY, LIVE_TRANSFER_POLICY, BOARD_MODEL_LEARNING_POLICY, ADAPTIVE_COUNTERPLAY_POLICY, QUARTER_GEOMETRY_POLICY,
  CONTACT_FENCE_DEFENSE_POLICY, FIRST_ENTRY_FENCE_DEFENSE_POLICY, OPENING_SUPPORT_POLICY, SEPARATED_RACE_POLICY,
  START_ZONE_ANALYSIS_POLICY, CLEAR_FINAL_RACE_POLICY,
]);

function verifyLongBotLearningCompatibility({ sourceEntries = builder.readPolicySourceEntries(),
  engineSource = fs.readFileSync(path.join(ROOT, 'long-bot-engine.js'), 'utf8') } = {}) {
  const gameSource = new Map(sourceEntries).get('game.js');
  const failure = () => { throw new Error('Published v35 policy must preserve audited causal learning provenance'); };
  if (!gameSource || createHash('sha256').update(gameSource).digest('hex') !== OPTIMIZED_RULES
    || engineSource !== builder.renderLongBotBundle(sourceEntries)) failure();
  const actualPolicy = builder.policyImplementationId(sourceEntries);
  if (!SELF_BOUND_POLICIES.includes(actualPolicy) && actualPolicy !== HISTORICAL_COMPATIBLE_RELEASE) failure();
  const context = vm.createContext({ window: {} });
  vm.runInContext(gameSource.toString('utf8'), context, { timeout: 3000 });
  vm.runInContext(engineSource, context, { timeout: 3000 });
  const engine = context.window.NarduLongBotEngine;
  const compatibility = engine?.learningCompatibility;
  if (engine?.version !== 'long-analytic-v35' || engine.policyImplementationId !== actualPolicy) failure();
  if (SELF_BOUND_POLICIES.includes(actualPolicy)) {
    if (builder.learningCompatibility(sourceEntries) !== null
      || compatibility !== null
      || engine.learningPolicyImplementationId !== actualPolicy
      || engine.acceptsLearningPolicyImplementationId?.(actualPolicy) !== true
      || [ORIGINAL_LEARNING_POLICY, HISTORICAL_COMPATIBLE_RELEASE,
        PREVIOUS_PRODUCTION_POLICY, PREVIOUS_LIVE_DOUBLES_POLICY,
        PREVIOUS_TACTICAL_LIVE_POLICY, PREVIOUS_JSYS_HOME_PRIORITY_POLICY,
        PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_POLICY, PREVIOUS_LIVE_JSYS_POLICY,
        ...SELF_BOUND_POLICIES, '0'.repeat(64)].filter(id => id !== actualPolicy)
        .some(id => engine.acceptsLearningPolicyImplementationId?.(id) !== false)) failure();
    return { required: true, policyImplementationId: actualPolicy,
      learningPolicyImplementationId: actualPolicy, historicalAlias: false };
  }
  if (actualPolicy !== HISTORICAL_COMPATIBLE_RELEASE
    || !compatibility || !Object.isFrozen(compatibility)
    || compatibility.schema !== 'long-v35-history-free-learning-compat-v1'
    || compatibility.policyImplementationId !== actualPolicy
    || compatibility.learningPolicyImplementationId !== ORIGINAL_LEARNING_POLICY
    || !Object.isFrozen(compatibility.compatiblePolicyImplementationIds)
    || !compatibility.compatiblePolicyImplementationIds.includes(PREVIOUS_PRODUCTION_POLICY)
    || !compatibility.compatiblePolicyImplementationIds.includes(PREVIOUS_LIVE_DOUBLES_POLICY)
    || !compatibility.compatiblePolicyImplementationIds.includes(PREVIOUS_TACTICAL_LIVE_POLICY)
    || !compatibility.compatiblePolicyImplementationIds.includes(PREVIOUS_JSYS_HOME_PRIORITY_POLICY)
    || !compatibility.compatiblePolicyImplementationIds.includes(PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_POLICY)
    || !compatibility.compatiblePolicyImplementationIds.includes(PREVIOUS_LIVE_JSYS_POLICY)
    || engine.acceptsLearningPolicyImplementationId?.(ORIGINAL_LEARNING_POLICY) !== true
    || engine.acceptsLearningPolicyImplementationId?.(PREVIOUS_PRODUCTION_POLICY) !== true
    || engine.acceptsLearningPolicyImplementationId?.(PREVIOUS_LIVE_DOUBLES_POLICY) !== true
    || engine.acceptsLearningPolicyImplementationId?.(PREVIOUS_TACTICAL_LIVE_POLICY) !== true
    || engine.acceptsLearningPolicyImplementationId?.(PREVIOUS_JSYS_HOME_PRIORITY_POLICY) !== true
    || engine.acceptsLearningPolicyImplementationId?.(PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_POLICY) !== true
    || engine.acceptsLearningPolicyImplementationId?.(PREVIOUS_LIVE_JSYS_POLICY) !== true
    || engine.acceptsLearningPolicyImplementationId?.(actualPolicy) !== true
    || engine.acceptsLearningPolicyImplementationId?.('0'.repeat(64)) !== false) failure();
  return { required: true, policyImplementationId: actualPolicy,
    learningPolicyImplementationId: ORIGINAL_LEARNING_POLICY, historicalAlias: true };
}
module.exports = { verifyLongBotLearningCompatibility, OPTIMIZED_RULES,
  ORIGINAL_LEARNING_POLICY, HISTORICAL_COMPATIBLE_RELEASE, CLEAR_FINAL_RACE_POLICY,
  START_ZONE_ANALYSIS_POLICY, SEPARATED_RACE_POLICY, OPENING_SUPPORT_POLICY, FIRST_ENTRY_FENCE_DEFENSE_POLICY,
  CONTACT_FENCE_DEFENSE_POLICY, QUARTER_GEOMETRY_POLICY, ADAPTIVE_COUNTERPLAY_POLICY, CURRENT_LONG_BOT_POLICY };
