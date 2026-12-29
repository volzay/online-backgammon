const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");
const buildLongBotEngine = require("./build-long-bot-engine");
const buildShortBotEngine = require("./build-short-bot-engine");
const buildFairDiceCrypto = require("./build-fair-dice-crypto");
const buildLongNeuralV2PublicModel = require("./build-long-neural-v2-public-model");
const { verifyLongBotLearningCompatibility } = require("./verify-long-bot-learning-compatibility");
const fairDiceBuildConfig = require("./fair-dice-build-config");
// Validate pins before replacing dist or regenerating any assets.
const FAIR_DICE_CONFIG = fairDiceBuildConfig();

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const DEFAULT_SUPABASE_URL = "https://api.201-51-7-193.sslip.io";
const DEFAULT_ADMIN_API_URL = "https://api.201-51-7-193.2a03-6f00-a--ae1e.sslip.io";
const DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_kWyPnUGXGMJ0afLvIdRNNr_j7tZjhXC";
const DEFAULT_SITE_BASE_URL = "https://volzay.github.io/online-backgammon";
const DEFAULT_ADMIN_EMAILS = "volzay@yandex.ru,openthedoorcap@gmail.com";
const BUILD_VERSION = (process.env.GITHUB_SHA || Date.now().toString(36)).slice(0, 12);

const STATIC_FILES = [
  "manifest.json",
  "index.html",
  "login.html",
  "register.html",
  "rules.html",
  "room.html",
  "settings.html",
  "match-review.html",
  "match-review.css",
  "match-review-source.js",
  "match-review-replay.js",
  "match-review-analysis.js",
  "match-review-board.js",
  "match-review.js",
  "homegate.html",
  "verify-game.html",
  "styles.css",
  "onboarding.css",
  "room.css",
  "live-effects.css",
  "live-effects.js",
  "live-nardy.js",
  ...["palms", "sun", "dusk", "beach", "tower", "lights", "arch", "liner"].flatMap(scene =>
    ["", "-small", "-thumb"].map(suffix => "board-photos/" + scene + suffix + ".webp")
  ),
  "lobby.css",
  "register.css",
  "lobby-long.webp",
  "lobby-short.webp",
  "lobby-dice-3d.webp",
  "homegate.css",
  "verify-game.css",
  "roll-verification.css",
  "ultrabot/index.html",
  "ultrabot/styles.css",
  "ultrabot/match.js",
  "experiments/ultrabot/player-test.js",
  "experiments/ultrabot/worker.js",
  "experiments/ultrabot/fast-rules.js",
  "experiments/ultrabot/fast-inference.js",
  "app.js",
  "onboarding.js",
  "practice-guide.js",
  "runtime-config.js",
  "supabase-client.js",
  "auth-client.js",
  "rooms-client.js",
  "game-invitations.js",
  "game.js",
  "opening-turn.js",
  "individual-opening.js",
  "doubling-cube.js",
  "game-controller.js",
  "fair-dice.js",
  "fair-dice-crypto.js",
  "game-verifier.js",
  "roll-proof-transfer.js",
  "verify-game-ui.js",
  "verify-presence.js",
  "roll-verification-ui.js",
  "roll-timing.js",
  "long-bot-engine.js",
  "short-bot-engine.js",
  "short-bot-wildbg-client.js",
  "short-bot-wildbg-worker.js",
  "strong-bot.js",
  "long-bot-worker-client.js",
  "long-bot-worker.js",
  "lib/long-bot-neural.js",
  "lib/long-bot-neural-v2.js",
  "vendor/long-neural/model-v2.js",
  "long-neural-bot.js",
  "bot.js",
  "board-engine.js",
  "dice-engine.js",
  "dice-webgl.js",
  "sound.js",
  "rating.js",
  "admin-room-data.js",
  "long-bot-paired-results.json",
  "homegate.js",
  "vendor/wildbg/wildbg_wasm_browser.js",
  "vendor/wildbg/wildbg_wasm_bg.wasm",
  "vendor/wildbg/LICENSE-MIT",
  "vendor/wildbg/LICENSE-APACHE",
  "vendor/wildbg/NOTICE.md",
];

function copyFile(file) {
  const source = path.join(ROOT, file);
  if (!fs.existsSync(source)) return;
  const target = path.join(DIST, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (file === "long-bot-paired-results.json") {
    // The local experiment may predate the current strategy. Only ship the
    // aggregate result, never the source journals or per-game details.
    const report = JSON.parse(fs.readFileSync(source, "utf8"));
    if (report.policyId !== verifiedPolicy.policyImplementationId) return;
    const fields = ["version", "engineVersion", "policyId", "experienceSize", "fingerprint", "opponent",
      "budget", "seed", "seeds", "pairsPerSeed", "pairs", "withExperience", "withoutExperience", "wins", "points", "winsOnlyWith",
      "opponentPoints", "winsOnlyWithout", "changedPairs", "decisions", "changedDecisions", "generatedAt"];
    fs.writeFileSync(target, JSON.stringify(report, fields, 2) + "\n");
    return;
  }
  fs.copyFileSync(source, target);
}

function versionStaticAssets() {
  const htmlFiles = STATIC_FILES.filter(file => file.endsWith(".html"));
  const assetFiles = STATIC_FILES.filter(file => file.endsWith(".js") || file.endsWith(".css"));
  if (!assetFiles.length) return;
  htmlFiles.forEach(file => {
    const target = path.join(DIST, file);
    if (!fs.existsSync(target)) return;
    const assets = assetFiles.map(asset => path.posix.relative(path.posix.dirname(file), asset))
      .map(file => file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const assetPattern = new RegExp(`(src|href)="(${assets.join("|")})(?:\\?v=[^"]*)?"`, "g");
    const html = fs.readFileSync(target, "utf8").replace(assetPattern, `$1="$2?v=${BUILD_VERSION}"`);
    fs.writeFileSync(target, html);
  });
}

function writeRuntimeConfig() {
  const portalUrl = process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const config = {
    supabaseUrl: portalUrl,
    adminApiUrl: process.env.ADMIN_API_URL
      || (portalUrl === DEFAULT_SUPABASE_URL ? DEFAULT_ADMIN_API_URL : ""),
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY,
    siteBaseUrl: process.env.SITE_BASE_URL || DEFAULT_SITE_BASE_URL,
    adminEmails: process.env.ADMIN_EMAILS || DEFAULT_ADMIN_EMAILS,
    deployTarget: "github-pages",
    ...FAIR_DICE_CONFIG,
  };
  const body = `window.NARDU_ENV = ${JSON.stringify(config, null, 2)};\n`;
  fs.writeFileSync(path.join(DIST, "runtime-config.js"), body);
}

buildLongBotEngine();
// Never publish a performance-only rules change that drops existing lessons.
// This preserves actual source identity and checks the explicit learning alias.
const verifiedPolicy = verifyLongBotLearningCompatibility();
buildShortBotEngine();
buildFairDiceCrypto();
buildLongNeuralV2PublicModel();
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });
STATIC_FILES.forEach(copyFile);
const verifierPath = path.join(DIST, "verify-game.html");
const verifierHtml = fs.readFileSync(verifierPath, "utf8");
fs.writeFileSync(verifierPath, verifierHtml.replace("</head>", '  <script src="verify-presence.js" defer></script>\n</head>'));
buildSync({
  entryPoints: [path.join(ROOT, "lib", "verify-presence.mjs")],
  outfile: path.join(DIST, "verify-presence.js"),
  bundle: true, platform: "browser", target: "es2022", minify: true, legalComments: "eof",
});
versionStaticAssets();
writeRuntimeConfig();
fs.writeFileSync(path.join(DIST, ".nojekyll"), "");
console.log(`GitHub Pages build written to ${path.relative(ROOT, DIST)}/`);
