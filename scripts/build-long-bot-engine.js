const fs = require("fs");
const path = require("path");
const { randomUUID, createHash } = require("crypto");

const ROOT = path.join(__dirname, "..");
const OUTPUT = path.join(ROOT, "long-bot-engine.js");
const SOURCES = [
  "bot-engine/long/metrics.ts",
  "bot-engine/long/evaluator.ts",
  "bot-engine/long/analysis.ts",
  "bot-engine/long/engine.ts",
  "bot-engine/long/nardu-game-adapter.ts",
  "bot-engine/long/browser.ts",
];
// An explicit learning alias, never a rewrite of the actual source-derived ID.
// Every source digest is reviewed and pinned, including the compatibility
// wrapper itself. A one-byte change anywhere removes the alias.
const HISTORY_FREE_LEARNING_SOURCES = Object.freeze({
  'bot-engine/long/metrics.ts': '8b9f767c67c07071f9deae7c43928f32aab35510f7b8477541ade18efd222d31',
  'bot-engine/long/evaluator.ts': '60174f290cb93994c6ef871f40e1df537aba760197740317d8a7aaf996efbab6',
  'bot-engine/long/analysis.ts': '3b375ae2403a15fae1224e72d9c19b683101215e2c4d2f3cd0ea63eada2e4fe0',
  'bot-engine/long/engine.ts': 'f920632e9a62045831f3fab9e326b65386c0c00c7f93c5ee1b8cff7d796f423f',
  'bot-engine/long/nardu-game-adapter.ts': 'ded05d6d4a39d1e4df201a1da634141911f04f9e2935ac694ea489e3c4647c0e',
  'bot-engine/long/browser.ts': '6962608b7327e7fe12f6a79f0935c04995693859fd91a88f9a6d701579da9213',
  'game.js': '6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
  'strong-bot.js': '96d05e36acbf4591cfbb40509f2e9a1d84e1720f1736c0cc905c745db1c10951',
});
const HISTORICAL_LEARNING_POLICY_ID = 'fcdc849c54cb2c12ba4fac25d6b8f4d623e70589674fd77bdb08b16381d46aa1';
const PREVIOUS_PRODUCTION_POLICY_ID = '4aede916c0f3a219e84582d3a8277f50b1041d6b7ae541bff7b807c42c82f526';
const PREVIOUS_LIVE_DOUBLES_POLICY_ID = '6109e41cae1c8711aed43c7e2f104d621beab314c0e6bcdf277901b2f0c4d690';
const PREVIOUS_TACTICAL_LIVE_POLICY_ID = '6c8c2e58287d73f855e4bb5b34fcee4f1e4eec91bb4c2c927370f50ad781fe89';
const PREVIOUS_JSYS_HOME_PRIORITY_POLICY_ID = '541f4c011df371fe8201de56edd189d49ab40c18bf216c2c4b3dc080cf0733aa';
const PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_POLICY_ID = '904e7062dcb499ed120ab92d3818e1b77227d5df51c8dfdb55d05f238ba52d6a';
const PREVIOUS_LIVE_JSYS_POLICY_ID = 'c64f47e25f0580f7a42f11c0adf01b42bf60739a4c925039ed33c4d7339049b9';

function writeOutputAtomically(output, contents, fileSystem = fs) {
  const temporaryOutput = `${output}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fileSystem.writeFileSync(temporaryOutput, contents);
    fileSystem.renameSync(temporaryOutput, output);
  } finally {
    try {
      fileSystem.unlinkSync(temporaryOutput);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

function stripModuleSyntax(source) {
  return source
    .replace(/^import\s+type[\s\S]*?;\s*$/gm, "")
    .replace(/^import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];\s*$/gm, "")
    .replace(/^export\s+(?=(const|function|class))/gm, "")
    .replace(/^export\s+\{[^}]+\};?\s*$/gm, "");
}

function readPolicySourceEntries(root = ROOT) {
  return [...SOURCES, 'game.js', 'strong-bot.js'].map(file => [file, fs.readFileSync(path.join(root, file))]);
}

function policyImplementationId(entries = readPolicySourceEntries()) {
  const hash = createHash('sha256');
  hash.update('nardu/long-bot-policy-implementation/v1\0');
  for (const [name, bytes] of entries) {
    hash.update(name.replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(bytes);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function learningCompatibility(entries = readPolicySourceEntries()) {
  const names = [...SOURCES, 'game.js', 'strong-bot.js'];
  if (entries.length !== names.length || entries.some(([name, bytes], index) => name !== names[index]
    || createHash('sha256').update(bytes).digest('hex') !== HISTORY_FREE_LEARNING_SOURCES[name])) return null;
  return Object.freeze({ schema: 'long-v35-history-free-learning-compat-v1',
    policyImplementationId: policyImplementationId(entries), learningPolicyImplementationId: HISTORICAL_LEARNING_POLICY_ID,
    compatiblePolicyImplementationIds: Object.freeze([
      HISTORICAL_LEARNING_POLICY_ID,
      PREVIOUS_PRODUCTION_POLICY_ID,
      PREVIOUS_LIVE_DOUBLES_POLICY_ID,
      PREVIOUS_TACTICAL_LIVE_POLICY_ID,
      PREVIOUS_JSYS_HOME_PRIORITY_POLICY_ID,
      PREVIOUS_COMPLETE_JSYS_HOME_PRIORITY_POLICY_ID,
      PREVIOUS_LIVE_JSYS_POLICY_ID,
    ]),
    sourceFingerprints: Object.freeze(Object.fromEntries(names.map(name => [name, `sha256:${HISTORY_FREE_LEARNING_SOURCES[name]}`]))) });
}

function renderLongBotBundle(sourceEntries = readPolicySourceEntries()) {
  const sourceBytes = new Map(sourceEntries);
  const implementationId = policyImplementationId(sourceEntries);
  const compatibility = learningCompatibility(sourceEntries);
  const boardCompatibility = boardModelCompatibility(sourceEntries);
  const compatibilityLine = compatibility
    ? `\n  const NARDU_LONG_BOT_LEARNING_COMPATIBILITY = Object.freeze({ ...${JSON.stringify(compatibility)}, compatiblePolicyImplementationIds: Object.freeze(${JSON.stringify(compatibility.compatiblePolicyImplementationIds)}), sourceFingerprints: Object.freeze(${JSON.stringify(compatibility.sourceFingerprints)}) });`
    : '';
  const boardCompatibilityLine = boardCompatibility
    ? `\n  const NARDU_LONG_BOT_BOARD_MODEL_COMPATIBILITY = Object.freeze(${JSON.stringify(boardCompatibility)});` : '';
  const body = SOURCES
    .map(file => {
      return `\n/* ${file} */\n${stripModuleSyntax(sourceBytes.get(file).toString('utf8'))}`;
    })
    .join("\n");

  return `/* generated from bot-engine/long/*.ts */\n(function () {\n  'use strict';\n  const NARDU_LONG_BOT_POLICY_IMPLEMENTATION_ID = '${implementationId}';${compatibilityLine}${boardCompatibilityLine}\n${body}\n}());\n`;
}

// This alias authorizes board-model advice only. It never accepts old causal
// evidence or changes its policy ID. Any source/rules/dispatch change revokes it.
const BOARD_MODEL_TRANSFER_POLICY = "db212e88d758f309b3ac3027c857acc55e8a415d1cdf4da3b5d753eea82be10b";
const BOARD_MODEL_HEAD_ESCAPE_POLICY = "1df51161ea08533712a1f392adc76a7116b4f20bf0e566c1ca244a9d46295f0a";
function boardModelCompatibility(entries = readPolicySourceEntries()) {
  const id = policyImplementationId(entries);
  const contactDefensePolicy = '06611894f7abdfe158a431d564f05bf47772ff05b1a684f26bacb775b711578a';
  const legalRepliesPolicy = '9417fd02f1f6957e878c0376aa00dbf91d2c6e3065269d27a3b2846b52e3ff13';
  const deepLessonPolicy = '4f657d76f2d0e13d6ed2c09b123a52747140d76227a6703f7cb08cd03d4d8b98';
  const homeFencePolicy = 'ff395b4193f2a9b63741cf6ae44d320cc844576d7f26c8f873905c54898dc6b3';
  const metricReusePolicy = '2cf2a28743ea7c8cbfaa111418fe04bef5604ad98aa419ac2eb6292a36cad888';
  const raceBalancePolicy = 'e6d29ccbe50e39cab1e6a4b79e9d7487f960f8ae2fe10ee2478f3714f4c8423d';
  const raceBalanceSafetyPolicy = '1dbe3f84b75dce57245c658c81e86775aa27666c473710692ffcd1c10906c1ca';
  const fenceAttackPolicy = '70cabec12b48dce6a587e06906052e85dd7e24ff2ce7ea2b03cc1d7b441b9410';
  const rescueAwarePolicy = '5f1e5bf7a25fc5af558f2447db984eeaf3c1aa42db45d0cfcf42941a80477edb';
  const fenceAttackGuard = id === fenceAttackPolicy || id === rescueAwarePolicy;
  const raceBalanceGuard = id === raceBalancePolicy || id === raceBalanceSafetyPolicy || fenceAttackGuard;
  const legalReplyGuard = id === legalRepliesPolicy || id === deepLessonPolicy || id === homeFencePolicy || id === metricReusePolicy || raceBalanceGuard;
  const defensiveTransferPolicy = 'd8cfc3442dd5c9e81a8f13bfe34052a86aa6df4bbf3fe9b7e3aca780161dece9';
  if (!legalReplyGuard && id !== defensiveTransferPolicy && id !== BOARD_MODEL_TRANSFER_POLICY && id !== BOARD_MODEL_HEAD_ESCAPE_POLICY && id !== contactDefensePolicy) return null;
  return { schema:'long-board-model-transfer-compat-v1', policyImplementationId:id,
    sourcePolicyImplementationId:'2eac358adb59616fd96c7fe84fad43ef252d010906d6f6d7c69ac46c92c207b2',
    sourceBundleSha256:'91228846724b92af4ca25ecbf9f16fb05257f6605c83150bcfc46832faa61fd8',
    sourceRulesSha256:'6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623',
    previousPlayingPolicyImplementationId:'7a263bcd3a44b7248b1b369e18dd552f1a5053e4f0772561f13c9a95e56abfa7',
    previousBundleSha256:'eaef5de3e3125b41d6fc8b9b229416a70d94986ad327039c646a74cd44bd1389',
    ...(id === BOARD_MODEL_HEAD_ESCAPE_POLICY || id === contactDefensePolicy || id === defensiveTransferPolicy || legalReplyGuard ? {
      immediatePredecessorPlayingPolicyImplementationId:BOARD_MODEL_TRANSFER_POLICY,
      immediatePredecessorBundleSha256:'1a1b19b954230e7b21c7a1a5b3c829937e6922e04690d51a02a3010cdd99a7e9',
      headEscapeGuard:'preserve-release-when-gateway-worsens-v1',
    } : {}),
    ...(id === contactDefensePolicy || id === defensiveTransferPolicy || legalReplyGuard ? {
      headEscapePlayingPolicyImplementationId:BOARD_MODEL_HEAD_ESCAPE_POLICY,
      headEscapeBundleSha256:'dc1402ccf10a0faf97e601335cd081d1b190ec3636f13b35b39f0d0ffb8da3f1',
      contactDefenseGuard:'preserve-bridges-and-last-head-anchor-v1',
    } : {}),
    ...(id === defensiveTransferPolicy || legalReplyGuard ? { contactDefensePlayingPolicyImplementationId:contactDefensePolicy,
      contactDefenseBundleSha256:'01f998d2ce337a25af782ec7090bd7301905286d0c60daa41b95387c2b3c753b',
      defensiveTransferGuard:'match-source-board-defense-context-v1' } : {}),
    ...(legalReplyGuard ? { defensiveTransferPlayingPolicyImplementationId:defensiveTransferPolicy,
      defensiveTransferBundleSha256:'f570c3051b8e6e469d5c66030573597f04aa218aa4a8613028fb538a5161a6cd',
      legalReplyGuard:'mandatory-legal-primary-and-continuation-replies-v1' } : {}),
    ...(id === deepLessonPolicy || id === homeFencePolicy || id === metricReusePolicy || raceBalanceGuard ? { legalRepliesPlayingPolicyImplementationId:legalRepliesPolicy,
      legalRepliesBundleSha256:'e5e8e9d8e0fa11912c186e1e40864f78381cdcfaea26504264ff467757b04920',
      modelLessonDeepGuard:'bounded-recovery-continuation-v1' } : {}),
    ...(id === homeFencePolicy || id === metricReusePolicy || raceBalanceGuard ? { deepLessonPlayingPolicyImplementationId:deepLessonPolicy,
      deepLessonBundleSha256:'727523ba3ee8f966efe1dd63138d5831671f38e1e3d5b8f41336bfa82fb6150d',
      homeFenceGuard:'rear-army-support-and-reserved-fence-replies-v1' } : {}),
    ...(raceBalanceGuard ? { metricReusePlayingPolicyImplementationId:metricReusePolicy,
      metricReuseBundleSha256:'e557b7a4c5c3d7a9707ba84c88ebc5b7f92f00de90ce82d8a4b384f1c8b60cff',
      neutralHomeProgressGuard:'complete-noninferior-replies-and-reachable-defense-v1' } : {}),
    ...(fenceAttackGuard ? { raceBalanceSafetyPlayingPolicyImplementationId:raceBalanceSafetyPolicy,
      raceBalanceSafetyBundleSha256:'8254ce72f3552238d1a7c88824882d11dbeee482b9a607d1b8bcfb33ff1f535f',
    } : {}),
    ...(id === rescueAwarePolicy ? { fenceAttackPlayingPolicyImplementationId:fenceAttackPolicy,
      fenceAttackBundleSha256:'041c4fdf4e59239fbc251c77e1c06265156aa824e7da431d0f9496065b84d546',
    } : {}),
    scope:'model-advice-only-with-fresh-dice-comparison', terminalEvidenceAlias:false };
}

function buildLongBotEngine() {
  writeOutputAtomically(OUTPUT, renderLongBotBundle());
  console.log(`Long bot engine written to ${path.relative(ROOT, OUTPUT)}`);
}

if (require.main === module) buildLongBotEngine();

module.exports = buildLongBotEngine;
module.exports.writeOutputAtomically = writeOutputAtomically;
module.exports.readPolicySourceEntries = readPolicySourceEntries;
module.exports.policyImplementationId = policyImplementationId;
module.exports.learningCompatibility = learningCompatibility;
module.exports.boardModelCompatibility = boardModelCompatibility;
module.exports.HISTORY_FREE_LEARNING_SOURCES = HISTORY_FREE_LEARNING_SOURCES;
module.exports.SOURCES = Object.freeze([...SOURCES]);
module.exports.renderLongBotBundle = renderLongBotBundle;
