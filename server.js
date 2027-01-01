const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");
const { isDeepStrictEqual } = require("node:util");
const Cube = require("./doubling-cube");
const { rules, validateNewGame, validateTransition, normalizeCappedFinish } = require("./lib/fair-dice-rules");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 4177);
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const ADMIN_CONFIG_PATH = path.join(DATA_DIR, "admin.json");
const ADMIN_STATE_PATH = path.join(DATA_DIR, "admin-state.json");
const AUTH_STATE_PATH = path.join(DATA_DIR, "auth-users.json");
const MAIL_OUTBOX_PATH = path.join(DATA_DIR, "mail-outbox.json");
const DEFAULT_ADMIN_LOGIN = process.env.ADMIN_LOGIN || "admin";
const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "adM)in27-05!26";
const ADMIN_COOKIE_NAME = "nardy_admin";
const ADMIN_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const ACCOUNT_COOKIE_NAME = "nardy_user";
const ACCOUNT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const configuredArchiveHours = Number(process.env.ADMIN_ARCHIVE_HOURS || 96);
const ADMIN_ARCHIVE_HOURS = Number.isFinite(configuredArchiveHours) && configuredArchiveHours > 0
  ? configuredArchiveHours
  : 96;
const ADMIN_ARCHIVE_TTL_MS = ADMIN_ARCHIVE_HOURS * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const DEFAULT_RATING = 1000;
const MAX_JSON_BODY_BYTES = 8 * 1024 * 1024;
const NEURAL_BOT_DIFFICULTY = "hard-neuro";
const NEURAL_BOT_RATING = 1500;
const NEURAL_TEACHER_GUARD_SCHEMA = "long-neural-hard-teacher-guard-v1";
const NEURAL_TEACHER_POLICY_IMPLEMENTATION_ID = "4aede916c0f3a219e84582d3a8277f50b1041d6b7ae541bff7b807c42c82f526";
const NEURAL_BOT_POLICY_OPTIONS = Object.freeze({
  maxCandidates: 32,
  replyTopCandidates: 2,
  replyCandidates: 4,
  replyWeight: 0.35,
});
const NEURAL_BOT_DEVELOPMENT_EVALUATION = Object.freeze({
  reportFingerprint: "sha256:4323d15452f7541de410ff828af46c50b0d2e6cd1933fc0f87807d17f53ad98e",
  protocolFingerprint: "sha256:4ecdda3b0bc8563bd4d6b5737f144633e495c07cf50ab99a554bc3e554139565",
  purpose: "development-validation",
  requestedGames: 6,
  completedGames: 5,
  wins: 3,
  censoredOrNotRunGames: 1,
  complete: false,
  strongPoolMilestonePassed: false,
  scope: "predeclared-offline-opponent-pool-not-human-or-production-win-rate",
});
const LEGACY_NEURAL_BOT_METADATA = Object.freeze({
  id: "hard-neuro-448-v1",
  name: "Сложный бот-нейро",
  variant: "long",
  mode: "experimental-frozen",
  modelFingerprint: "sha256:4254bfa9f4afccbeb73657f11e37ff39a7fcd9162e7887f1aae28eaa7fbe0155",
  inferenceCodeFingerprint: "sha256:a46b184302d4b9bb2f8477d6f454b0cd2ceff0f06ff933d4ea59f28ae8976e3e",
  rulesFingerprint: "sha256:769c571ad10cefa75a8c128aba5123df47684780fad1136a0ae98f3342f33e4b",
  runtimeRulesFingerprint: "sha256:6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623",
  rulesCompatibility: "history-free-rule-search-v1",
  trainingGames: 448,
  trainingSteps: 35147,
  inputSize: 127,
  hiddenSize: 32,
  maxCandidates: 16,
  epsilon: 0,
});
const NEURAL_BOT_METADATA = Object.freeze({
  id: "hard-neuro-search-v2-32games-v1",
  name: "Сложный бот-нейро",
  variant: "long",
  mode: "experimental-player-testing-frozen",
  releaseChannel: "experimental-player-testing",
  modelFingerprint: "sha256:6484d2e9e489c63c0844b98a4bbcf616a62e48ce0f162c546fd66eb951f09c5e",
  coreInferenceCodeFingerprint: "sha256:a46b184302d4b9bb2f8477d6f454b0cd2ceff0f06ff933d4ea59f28ae8976e3e",
  searchPolicyCodeFingerprint: "sha256:022664ae69e55f4b659b9755c63a0c82718db4972c53a52213ca75dfee361d81",
  rulesFingerprint: "sha256:6561996b3d148e0a10a972347474c7be4332a891437e3d6565d36020f7520623",
  policySchema: "long-neural-search-v2",
  policyOptions: NEURAL_BOT_POLICY_OPTIONS,
  historicalWarmStartModelFingerprint: "sha256:4254bfa9f4afccbeb73657f11e37ff39a7fcd9162e7887f1aae28eaa7fbe0155",
  historicalWarmStartGames: 448,
  historicalWarmStartUpdates: 35147,
  v2CompletedTrainingGames: 32,
  v2TrainingUpdates: 3893,
  modelTrainingSteps: 39040,
  inputSize: 127,
  hiddenSize: 32,
  trainingArtifactFingerprint: "sha256:1885fced2b223f12eb22bfb1db6f4e7448175841031ed5f5b21a3a79216b7bc9",
  benchmarkProtocolFingerprint: "sha256:4ecdda3b0bc8563bd4d6b5737f144633e495c07cf50ab99a554bc3e554139565",
  developmentEvaluation: NEURAL_BOT_DEVELOPMENT_EVALUATION,
  strengthGatePassed: false,
  productionEligible: false,
  playerTestingEnabled: true,
  onlineLearning: false,
  noHumanOrProductionWinRateClaim: true,
});
const MAX_VOICE_DATA_URL_CHARS = 6 * 1024 * 1024;
const GUEST_PROOF_DOMAIN = "nardu/guest/v1";
const GUEST_PUBLIC_ID_RE = /^guest:sha256:[0-9a-f]{64}$/;
const GUEST_PROOF_RE = /^gproof:[0-9a-f]{64}$/;
const RATING_TIERS = [
  { name: "Diamond", min: 2100 },
  { name: "Platinum", min: 1800 },
  { name: "Gold", min: 1500 },
  { name: "Silver", min: 1200 },
  { name: "Bronze", min: 0 },
];
const rooms = [];
const adminState = loadAdminState();
const authState = loadAuthState();
const NETWORK_GRACE_MS = Number(process.env.NETWORK_GRACE_MS || 120000);
const PRESENCE_STALE_MS = Number(process.env.PRESENCE_STALE_MS || 8000);

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function resolveRequestPath(requestUrl) {
  const url = new URL(requestUrl, `http://${HOST}:${PORT}`);
  const decodedPath = decodeURIComponent(url.pathname);
  const requestedPath = decodedPath === "/" ? "/index.html" : decodedPath;
  const normalizedPath = path.normalize(requestedPath).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(ROOT, normalizedPath);

  if (!path.extname(filePath)) {
    filePath += ".html";
  }

  return filePath;
}

function send(res, statusCode, body, contentType = "text/plain; charset=utf-8", headers = {}) {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(body);
}

function sendJson(res, statusCode, payload, headers = {}) {
  send(res, statusCode, JSON.stringify(payload), "application/json; charset=utf-8", headers);
}

function loadAdminState() {
  const fallback = { tokens: [], audit: [], archive: [], users: [] };
  if (!fs.existsSync(ADMIN_STATE_PATH)) return fallback;
  try {
    const saved = JSON.parse(fs.readFileSync(ADMIN_STATE_PATH, "utf8"));
    return {
      tokens: [],
      audit: Array.isArray(saved.audit) ? saved.audit : [],
      archive: Array.isArray(saved.archive) ? saved.archive : [],
      users: Array.isArray(saved.users) ? saved.users : [],
    };
  } catch {
    return fallback;
  }
}

function saveAdminState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(ADMIN_STATE_PATH, JSON.stringify({
    users: adminState.users,
    audit: adminState.audit.slice(0, 500),
    archive: adminState.archive,
    updatedAt: now(),
  }, null, 2));
}

function loadAuthState() {
  const fallback = { users: [], passwordResets: [], sessions: [] };
  if (!fs.existsSync(AUTH_STATE_PATH)) return fallback;
  try {
    const saved = JSON.parse(fs.readFileSync(AUTH_STATE_PATH, "utf8"));
    return {
      users: Array.isArray(saved.users) ? saved.users : [],
      passwordResets: Array.isArray(saved.passwordResets) ? saved.passwordResets : [],
      sessions: Array.isArray(saved.sessions) ? saved.sessions : [],
    };
  } catch {
    return fallback;
  }
}

function saveAuthState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const nowMs = Date.now();
  authState.passwordResets = authState.passwordResets.filter(item => Date.parse(item.expiresAt) > nowMs && !item.usedAt);
  authState.sessions = authState.sessions
    .filter(item => item?.tokenHash && authState.users.some(user => user.id === item.userId) && Date.parse(item.expiresAt) > nowMs)
    .slice(-5000);
  fs.writeFileSync(AUTH_STATE_PATH, JSON.stringify({
    users: authState.users,
    passwordResets: authState.passwordResets,
    sessions: authState.sessions,
    updatedAt: now(),
  }, null, 2));
}

function loadMailOutbox() {
  if (!fs.existsSync(MAIL_OUTBOX_PATH)) return [];
  try {
    const saved = JSON.parse(fs.readFileSync(MAIL_OUTBOX_PATH, "utf8"));
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveMailOutbox(messages) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(MAIL_OUTBOX_PATH, JSON.stringify(messages.slice(-300), null, 2));
}

function queueMail({ to, subject, text, type }) {
  const outbox = loadMailOutbox();
  const message = {
    id: id("mail"),
    to,
    subject,
    text,
    type,
    delivery: "local-outbox",
    createdAt: now(),
  };
  outbox.push(message);
  saveMailOutbox(outbox);
  return message;
}

function now() {
  return new Date().toISOString();
}

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

function constantTimeStringEqual(left, right) {
  const leftHash = Buffer.from(sha256(left), "hex");
  const rightHash = Buffer.from(sha256(right), "hex");
  return crypto.timingSafeEqual(leftHash, rightHash);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(String(password || ""), salt, 120000, 32, "sha256").toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const attempt = crypto.pbkdf2Sync(String(password || ""), salt, 120000, 32, "sha256");
  const original = Buffer.from(hash, "hex");
  return original.length === attempt.length && crypto.timingSafeEqual(original, attempt);
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").filter(Boolean).map(item => {
    const [key, ...value] = item.trim().split("=");
    return [key, decodeURIComponent(value.join("="))];
  }));
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return String(raw || req.socket.remoteAddress || "unknown").split(",")[0].trim().replace(/^::ffff:/, "");
}

function loadAdminCredentials() {
  const credentials = {
    login: DEFAULT_ADMIN_LOGIN,
    password: DEFAULT_ADMIN_PASSWORD,
    passwordHash: "",
  };
  if (!fs.existsSync(ADMIN_CONFIG_PATH)) return credentials;
  try {
    const config = JSON.parse(fs.readFileSync(ADMIN_CONFIG_PATH, "utf8"));
    if (String(config.login || "").trim()) credentials.login = String(config.login).trim();
    if (typeof config.password === "string") credentials.password = config.password;
    if (typeof config.passwordHash === "string") credentials.passwordHash = config.passwordHash;
  } catch {
    return credentials;
  }
  return credentials;
}

function saveAdminCredentials(credentials) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(ADMIN_CONFIG_PATH, JSON.stringify({
    login: credentials.login || DEFAULT_ADMIN_LOGIN,
    passwordHash: credentials.passwordHash,
    updatedAt: now(),
  }, null, 2));
}

function adminPasswordConfigured() {
  const credentials = loadAdminCredentials();
  return Boolean(credentials.passwordHash || credentials.password);
}

function verifyAdminPassword(password, credentials) {
  if (credentials.passwordHash) {
    try {
      return verifyPassword(password, credentials.passwordHash);
    } catch {
      return false;
    }
  }
  if (credentials.password) return constantTimeStringEqual(password, credentials.password);
  return false;
}

function archiveExpiryMs(entry) {
  const archivedMs = Date.parse(entry?.archivedAt || entry?.session?.archivedAt || "");
  if (Number.isFinite(archivedMs)) return archivedMs + ADMIN_ARCHIVE_TTL_MS;
  const expiresMs = Date.parse(entry?.expiresAt || "");
  if (Number.isFinite(expiresMs)) return expiresMs;
  return Date.now() + ADMIN_ARCHIVE_TTL_MS;
}

function archiveExpiresAt(entry) {
  return new Date(archiveExpiryMs(entry)).toISOString();
}

function normalizeArchiveEntry(entry) {
  const expiresAt = archiveExpiresAt(entry);
  const changed = entry.expiresAt !== expiresAt;
  entry.expiresAt = expiresAt;
  if (entry.session) entry.session.archivedAt ||= entry.archivedAt || "";
  return { entry, changed };
}

function ensureAdminState() {
  const nowMs = Date.now();
  const beforeArchive = adminState.archive.length;
  const beforeAudit = adminState.audit.length;
  let archiveChanged = false;
  adminState.tokens = adminState.tokens.filter(item => Date.parse(item.expiresAt) > nowMs);
  adminState.archive = adminState.archive
    .map(item => {
      const normalized = normalizeArchiveEntry(item);
      archiveChanged ||= normalized.changed;
      return normalized.entry;
    })
    .filter(item => archiveExpiryMs(item) > nowMs);
  adminState.audit = adminState.audit.slice(0, 500);
  if (archiveChanged || adminState.archive.length !== beforeArchive || adminState.audit.length !== beforeAudit) saveAdminState();
}

function addAdminAudit(req, action, details = {}) {
  adminState.audit.unshift({ id: id("audit"), action, ip: clientIp(req), at: now(), ...details });
  adminState.audit = adminState.audit.slice(0, 500);
  saveAdminState();
}

function requireAdmin(req) {
  ensureAdminState();
  const token = parseCookies(req)[ADMIN_COOKIE_NAME];
  if (!token) return null;
  const adminToken = adminState.tokens.find(item => item.token === token && Date.parse(item.expiresAt) > Date.now());
  return adminToken ? { login: adminToken.login, token } : null;
}

function publicRoom(room, includePassword = false, viewerGuestId = "") {
  if (!room) return null;
  const normalizedViewerGuestId = normalizeGuestUserId(viewerGuestId);
  const visibleHostUserId = room.hostRegistered
    ? (room.hostUserId || "")
    : (normalizedViewerGuestId && normalizeGuestUserId(room.hostUserId) === normalizedViewerGuestId
      ? (room.hostUserId || "")
      : "");
  const visibleGuestUserId = room.guestRegistered
    ? (room.guestUserId || "")
    : (normalizedViewerGuestId && normalizeGuestUserId(room.guestUserId) === normalizedViewerGuestId
      ? (room.guestUserId || "")
      : "");
  const spectatorCount = activeSpectatorCount(room);
  const safe = {
    id: room.id,
    code: room.code,
    hostUserId: visibleHostUserId,
    hostName: room.hostName,
    hostRating: room.hostRegistered ? normalizeRating(room.hostRating) : null,
    hostTier: room.hostRegistered ? ratingTierFor(room.hostRating) : "",
    hostRegistered: Boolean(room.hostRegistered),
    hostRatingEligible: Boolean(room.hostRegistered),
    guestUserId: visibleGuestUserId,
    guestName: room.guestName || "",
    guestRating: room.guestRegistered ? normalizeRating(room.guestRating) : null,
    guestTier: room.guestRegistered ? ratingTierFor(room.guestRating) : "",
    guestRegistered: Boolean(room.guestRegistered),
    guestRatingEligible: Boolean(room.guestRegistered),
    opponent: room.opponent === "bot" ? "bot" : "player",
    botDifficulty: room.opponent === "bot" ? String(room.botDifficulty || room.gameState?.botDifficulty || "") : "",
    playerColor: room.opponent === "bot"
      ? (room.gameState?.analysis?.playerColor === "dark" ? "dark" : "white")
      : "",
    variant: room.variant,
    rollMode: room.rollMode === "manual" ? "manual" : "auto",
    doublingCube: room.doublingCube === true,
    matchTarget: room.matchTarget === undefined ? 5 : room.matchTarget,
    matchClockSeconds: room.matchClockSeconds || 0,
    gameInitialized: Boolean(room.gameState),
    access: room.access,
    status: room.status,
    allowSpectators: Boolean(room.allowSpectators),
    spectators: spectatorCount,
    createdAt: room.createdAt,
    joinedAt: room.joinedAt || "",
  };
  if (includePassword) safe.password = room.password || "";
  return safe;
}

function activeSpectatorCount(room) {
  const nowMs = Date.now();
  room.spectators ||= {};
  Object.entries(room.spectators).forEach(([id, item]) => {
    if (!item?.lastSeen || nowMs - Number(item.lastSeen) > 45000) delete room.spectators[id];
  });
  return Object.keys(room.spectators).length;
}

function publicChatMessage(message) {
  return {
    id: message.id,
    roomCode: message.roomCode,
    senderId: message.senderId,
    senderName: message.senderName,
    color: message.color,
    text: message.text,
    kind: message.kind || "text",
    audioData: message.audioData || "",
    mimeType: message.mimeType || "",
    duration: Number(message.duration || 0),
    at: message.at,
  };
}

function normalizeChatText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200);
}

function validVoiceDataUrl(value) {
  return typeof value === "string"
    && value.startsWith("data:audio/")
    && value.length <= MAX_VOICE_DATA_URL_CHARS;
}

function normalizePlayerName(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32)
    .toLowerCase();
}

function normalizeEmail(value) {
  return String(value || "").replace(/\s+/g, "").trim().toLowerCase();
}

function normalizeNickname(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || ""));
}

function ratingTierFor(rating) {
  const value = Number(rating);
  if (!Number.isFinite(value)) return "Bronze";
  return RATING_TIERS.find(tier => value >= tier.min)?.name || "Bronze";
}

function normalizeRating(value) {
  const rating = Math.round(Number(value));
  return Number.isFinite(rating) && rating > 0 ? rating : DEFAULT_RATING;
}

function assignRegisteredRating(user, rating = user?.rating) {
  if (!user) return null;
  user.rating = normalizeRating(rating);
  user.tier = ratingTierFor(user.rating);
  user.ratingEligible = true;
  return user;
}

function registeredRoomProfile({ name, userId, ratingEligible }) {
  const idValue = String(userId || "").trim();
  const nameValue = normalizePlayerName(name);
  if (ratingEligible === false) return null;
  const user = authState.users.find(item => (
    (idValue && item.id === idValue)
    || (nameValue && normalizePlayerName(item.nickname) === nameValue)
  )) || null;
  return user ? assignRegisteredRating(user) : null;
}

function normalizeGuestUserId(value) {
  const guestId = String(value || "").trim();
  return GUEST_PUBLIC_ID_RE.test(guestId) ? guestId : "";
}

function guestIdentityFromProof(value) {
  const proof = String(value || "").trim();
  if (!GUEST_PROOF_RE.test(proof)) return "";
  return `guest:sha256:${sha256(`${GUEST_PROOF_DOMAIN}:${proof}`)}`;
}

function requestGuestUserId(req) {
  const declaredGuestId = normalizeGuestUserId(req?.headers?.["x-guest-id"]);
  const provenGuestId = guestIdentityFromProof(req?.headers?.["x-guest-proof"]);
  if (!declaredGuestId || !provenGuestId) return "";
  return constantTimeStringEqual(declaredGuestId, provenGuestId) ? declaredGuestId : "";
}

function publicRoomForRequest(req, room, includePassword = false) {
  return publicRoom(room, includePassword, requestGuestUserId(req));
}

function roomActorFromRequest(req, body = {}, role = "host") {
  const accountSession = accountSessionFromRequest(req);
  if (accountSession?.user) {
    const user = assignRegisteredRating(accountSession.user);
    return {
      accountSession,
      id: user.id,
      name: user.nickname,
      rating: normalizeRating(user.rating),
      registered: true,
      user,
    };
  }

  const nameField = role === "guest" ? "guestName" : "hostName";
  const idField = role === "guest" ? "guestUserId" : "hostUserId";
  const ratingField = role === "guest" ? "guestRating" : "hostRating";
  const eligibleField = role === "guest" ? "guestRatingEligible" : "hostRatingEligible";
  const registeredField = role === "guest" ? "guestRegistered" : "hostRegistered";
  const requestedName = String(body[nameField] || (role === "guest" ? "Соперник" : "Гость")).trim().slice(0, 32)
    || (role === "guest" ? "Соперник" : "Гость");
  const requestedId = String(body[idField] || "").trim();
  const guestId = normalizeGuestUserId(requestedId);
  const requestGuestId = requestGuestUserId(req);
  const ratingClaimed = body[ratingField] !== undefined
    && body[ratingField] !== null
    && String(body[ratingField]).trim() !== "";
  const registeredIdentityClaim = Boolean(findAccountUser({
    nickname: requestedName,
    userId: requestedId,
  }));
  const claimsRegisteredIdentity = body[eligibleField] === true
    || body[registeredField] === true
    || ratingClaimed
    || (requestedId && !guestId)
    || registeredIdentityClaim;

  if (claimsRegisteredIdentity) {
    return {
      error: "Сессия аккаунта истекла. Войдите в аккаунт заново.",
      status: 401,
    };
  }
  if (!guestId || requestGuestId !== guestId) {
    return {
      error: "Не удалось подтвердить гостевую сессию.",
      status: 401,
    };
  }
  return {
    accountSession: null,
    id: guestId,
    name: requestedName,
    rating: null,
    registered: false,
    user: null,
  };
}

function publicUser(user) {
  assignRegisteredRating(user);
  return {
    id: user.id,
    name: user.nickname,
    nickname: user.nickname,
    email: user.email,
    createdAt: user.createdAt || null,
    rating: user.rating,
    tier: user.tier,
    ratingEligible: true,
    history: Array.isArray(user.ratingHistory) ? user.ratingHistory.slice(0, 100) : [],
    guest: false,
  };
}

function accountUserRef(user) {
  if (!user) return null;
  assignRegisteredRating(user);
  return {
    id: user.id,
    nickname: user.nickname,
    name: user.nickname,
    email: user.email,
    rating: user.rating,
    tier: user.tier,
  };
}

function ensureAccountData(user) {
  if (!user) return null;
  assignRegisteredRating(user);
  user.ratingHistory = Array.isArray(user.ratingHistory) ? user.ratingHistory : [];
  user.friends = Array.isArray(user.friends) ? user.friends : [];
  user.friendRequests = Array.isArray(user.friendRequests) ? user.friendRequests : [];
  user.friendMessages = Array.isArray(user.friendMessages) ? user.friendMessages : [];
  user.friends = user.friends
    .map(friend => {
      const friendUser = authState.users.find(item => item.id === friend.userId) || findAuthUserByNickname(friend.nickname);
      if (!friendUser || friendUser.id === user.id) return null;
      return {
        userId: friendUser.id,
        nickname: friendUser.nickname,
        addedAt: friend.addedAt || now(),
      };
    })
    .filter(Boolean)
    .filter((friend, index, all) => all.findIndex(item => item.userId === friend.userId) === index);
  user.friendRequests = user.friendRequests
    .map(request => {
      const fromUser = authState.users.find(item => item.id === request.fromUserId) || findAuthUserByNickname(request.fromName);
      const toUser = authState.users.find(item => item.id === request.toUserId) || findAuthUserByNickname(request.toName);
      if (!fromUser || !toUser || fromUser.id === toUser.id) return null;
      const status = ["pending", "accepted", "declined", "cancelled"].includes(request.status) ? request.status : "pending";
      return {
        id: request.id || id("frq"),
        fromUserId: fromUser.id,
        fromName: fromUser.nickname,
        toUserId: toUser.id,
        toName: toUser.nickname,
        status,
        createdAt: request.createdAt || now(),
        respondedAt: request.respondedAt || "",
        cancelledAt: request.cancelledAt || "",
      };
    })
    .filter(Boolean)
    .filter((request, index, all) => all.findIndex(item => item.id === request.id) === index)
    .slice(-500);
  user.friendMessages = user.friendMessages
    .filter(message => message && message.id && message.threadId && message.text)
    .slice(-500);
  return user;
}

function findAccountUser({ userId = "", nickname = "", email = "" } = {}) {
  const idValue = String(userId || "").trim();
  const emailValue = normalizeEmail(email);
  const nicknameValue = normalizePlayerName(nickname);
  return authState.users.find(user => (
    (idValue && user.id === idValue)
    || (emailValue && normalizeEmail(user.email) === emailValue)
    || (nicknameValue && normalizePlayerName(user.nickname) === nicknameValue)
  )) || null;
}

function accountCookie(req, token, maxAgeSeconds) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const secure = forwardedProto === "https" || Boolean(req.socket.encrypted);
  return `${ACCOUNT_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

function createAccountSession(req, user) {
  const token = crypto.randomBytes(32).toString("base64url");
  const session = {
    id: id("ses"),
    tokenHash: sha256(token),
    userId: user.id,
    createdAt: now(),
    expiresAt: new Date(Date.now() + ACCOUNT_TOKEN_TTL_MS).toISOString(),
    ip: clientIp(req),
  };
  authState.sessions.push(session);
  return { token, session };
}

function accountSessionFromRequest(req) {
  const token = parseCookies(req)[ACCOUNT_COOKIE_NAME];
  if (!token) return null;
  const tokenHash = sha256(token);
  const session = authState.sessions.find(item => item.tokenHash === tokenHash && Date.parse(item.expiresAt) > Date.now());
  if (!session) return null;
  const user = authState.users.find(item => item.id === session.userId);
  return user ? { user, session, token } : null;
}

// A guest tab may still send the previous account's cookie. Never use it for private messages.
function privateAccountSession(req) {
  return requestGuestUserId(req) ? null : accountSessionFromRequest(req);
}

function accountSessionHeaders(req, token) {
  return {
    "Set-Cookie": accountCookie(req, token, Math.floor(ACCOUNT_TOKEN_TTL_MS / 1000)),
    "Cache-Control": "no-store",
  };
}

function friendSummaryFor(user, friendUser) {
  ensureAccountData(user);
  ensureAccountData(friendUser);
  const messages = user.friendMessages.filter(message => (
    message.fromUserId === friendUser.id || message.toUserId === friendUser.id
  ));
  const latest = messages.sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null;
  const unread = messages.filter(message => message.fromUserId === friendUser.id && !message.readAt).length;
  return {
    ...accountUserRef(friendUser),
    addedAt: user.friends.find(friend => friend.userId === friendUser.id)?.addedAt || "",
    lastMessage: latest ? {
      id: latest.id,
      text: latest.text,
      at: latest.at,
      own: latest.fromUserId === user.id,
    } : null,
    unread,
  };
}

function accountFriendRequestCopy(request, fromUser, toUser) {
  return {
    id: request.id,
    fromUserId: fromUser.id,
    fromName: fromUser.nickname,
    toUserId: toUser.id,
    toName: toUser.nickname,
    status: request.status || "pending",
    createdAt: request.createdAt || now(),
    respondedAt: request.respondedAt || "",
    cancelledAt: request.cancelledAt || "",
  };
}

function syncFriendRequestCopies(request) {
  const fromUser = authState.users.find(item => item.id === request.fromUserId);
  const toUser = authState.users.find(item => item.id === request.toUserId);
  if (!fromUser || !toUser) return null;
  const copy = accountFriendRequestCopy(request, fromUser, toUser);
  [fromUser, toUser].forEach(holder => {
    holder.friendRequests = Array.isArray(holder.friendRequests) ? holder.friendRequests : [];
    const index = holder.friendRequests.findIndex(item => item.id === copy.id);
    if (index >= 0) {
      holder.friendRequests[index] = copy;
    } else {
      holder.friendRequests.unshift(copy);
    }
    holder.friendRequests = holder.friendRequests.slice(0, 500);
  });
  return copy;
}

function friendRequestSummaryFor(viewer, request) {
  const fromUser = authState.users.find(item => item.id === request.fromUserId);
  const toUser = authState.users.find(item => item.id === request.toUserId);
  if (!fromUser || !toUser) return null;
  const otherUser = request.fromUserId === viewer.id ? toUser : fromUser;
  return {
    id: request.id,
    status: request.status,
    direction: request.fromUserId === viewer.id ? "outgoing" : "incoming",
    createdAt: request.createdAt || "",
    respondedAt: request.respondedAt || "",
    cancelledAt: request.cancelledAt || "",
    player: accountUserRef(otherUser),
    from: accountUserRef(fromUser),
    to: accountUserRef(toUser),
  };
}

function publicFriendRequestsFor(user) {
  ensureAccountData(user);
  const active = user.friendRequests
    .filter(request => request.status !== "cancelled")
    .map(request => friendRequestSummaryFor(user, request))
    .filter(Boolean)
    .sort((a, b) => String(b.respondedAt || b.createdAt).localeCompare(String(a.respondedAt || a.createdAt)));
  return {
    incoming: active
      .filter(request => request.direction === "incoming" && request.status === "pending")
      .slice(0, 20),
    outgoing: active
      .filter(request => request.direction === "outgoing" && ["pending", "accepted", "declined"].includes(request.status))
      .slice(0, 20),
  };
}

function friendRelationship(user, otherUser) {
  ensureAccountData(user);
  if (user.friends.some(friend => friend.userId === otherUser.id)) return "friend";
  const request = user.friendRequests.find(item => (
    item.status === "pending"
    && ((item.fromUserId === user.id && item.toUserId === otherUser.id)
      || (item.fromUserId === otherUser.id && item.toUserId === user.id))
  ));
  if (!request) return "";
  return request.fromUserId === user.id ? "outgoing" : "incoming";
}

function publicAccountProfile(user) {
  ensureAccountData(user);
  const friends = user.friends
    .map(friend => authState.users.find(item => item.id === friend.userId))
    .filter(Boolean)
    .map(friendUser => friendSummaryFor(user, friendUser))
    .sort((a, b) => String(b.lastMessage?.at || b.addedAt).localeCompare(String(a.lastMessage?.at || a.addedAt)));
  const games = user.ratingHistory
    .slice(0, 100)
    .map(entry => ({
      resultKey: entry.resultKey,
      reviewVersion: entry.reviewVersion,
      variant: entry.variant,
      roomCode: entry.roomCode,
      cube: entry.cube,
      cubeMode: entry.cubeMode,
      openingDiceMode: entry.openingDiceMode,
      startedAt: entry.startedAt,
      ts: Number(entry.ts || Date.parse(entry.finishedAt || "") || Date.now()),
      at: entry.finishedAt || (entry.ts ? new Date(Number(entry.ts)).toISOString() : ""),
      opponent: entry.opponent || "",
      opponentRating: Number.isFinite(Number(entry.opponentRating)) ? Number(entry.opponentRating) : null,
      didWin: Boolean(entry.didWin),
      mode: entry.mode || "",
      resultType: entry.resultType || "",
      score: entry.score || null,
      history: Array.isArray(entry.history) ? entry.history.slice(0, 5000) : [],
      delta: Number(entry.delta || 0),
      ratingAfter: Number(entry.ratingAfter || user.rating),
      tierAfter: entry.tierAfter || user.tier,
    }));
  return {
    user: publicUser(user),
    games,
    stats: {
      gamesPlayed: games.length,
      wins: games.filter(game => game.didWin).length,
      losses: games.filter(game => !game.didWin).length,
      mars: games.filter(game => game.resultType === "mars").length,
      koks: games.filter(game => game.resultType === "koks").length,
    },
    friends,
    friendRequests: publicFriendRequestsFor(user),
  };
}

function normalizeFriendTarget(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 64);
}

function addMutualFriend(user, friendUser) {
  ensureAccountData(user);
  ensureAccountData(friendUser);
  if (user.id === friendUser.id) {
    return { ok: false, message: "Нельзя добавить себя в друзья." };
  }
  const addedAt = now();
  if (!user.friends.some(friend => friend.userId === friendUser.id)) {
    user.friends.unshift({ userId: friendUser.id, nickname: friendUser.nickname, addedAt });
  }
  if (!friendUser.friends.some(friend => friend.userId === user.id)) {
    friendUser.friends.unshift({ userId: user.id, nickname: user.nickname, addedAt });
  }
  return { ok: true };
}

function findPendingFriendRequestBetween(user, friendUser) {
  ensureAccountData(user);
  return user.friendRequests.find(request => (
    request.status === "pending"
    && ((request.fromUserId === user.id && request.toUserId === friendUser.id)
      || (request.fromUserId === friendUser.id && request.toUserId === user.id))
  )) || null;
}

function createFriendRequest(user, friendUser) {
  ensureAccountData(user);
  ensureAccountData(friendUser);
  if (user.id === friendUser.id) {
    return { ok: false, status: "self", message: "Нельзя добавить себя в друзья." };
  }
  if (user.friends.some(friend => friend.userId === friendUser.id)) {
    return { ok: false, status: "friends", message: "Игрок уже у вас в друзьях." };
  }
  const existing = findPendingFriendRequestBetween(user, friendUser);
  if (existing) {
    if (existing.toUserId === user.id) {
      return acceptFriendRequest(user, existing.id);
    }
    return { ok: true, status: "pending", message: "Заявка уже отправлена." };
  }
  const request = {
    id: id("frq"),
    fromUserId: user.id,
    fromName: user.nickname,
    toUserId: friendUser.id,
    toName: friendUser.nickname,
    status: "pending",
    createdAt: now(),
    respondedAt: "",
    cancelledAt: "",
  };
  syncFriendRequestCopies(request);
  return { ok: true, status: "pending", message: "Заявка отправлена." };
}

function acceptFriendRequest(user, requestId) {
  ensureAccountData(user);
  const request = user.friendRequests.find(item => item.id === requestId && item.toUserId === user.id && item.status === "pending");
  if (!request) {
    return { ok: false, status: "missing", message: "Заявка не найдена или уже обработана." };
  }
  const friendUser = authState.users.find(item => item.id === request.fromUserId);
  if (!friendUser) {
    return { ok: false, status: "missing", message: "Игрок не найден." };
  }
  addMutualFriend(user, friendUser);
  request.status = "accepted";
  request.respondedAt = now();
  syncFriendRequestCopies(request);
  return { ok: true, status: "accepted", message: "Заявка принята." };
}

function declineFriendRequest(user, requestId) {
  ensureAccountData(user);
  const request = user.friendRequests.find(item => item.id === requestId && item.toUserId === user.id && item.status === "pending");
  if (!request) {
    return { ok: false, status: "missing", message: "Заявка не найдена или уже обработана." };
  }
  request.status = "declined";
  request.respondedAt = now();
  syncFriendRequestCopies(request);
  return { ok: true, status: "declined", message: "Заявка отклонена." };
}

function cancelFriendRequest(user, requestId) {
  ensureAccountData(user);
  const request = user.friendRequests.find(item => item.id === requestId && item.fromUserId === user.id && item.status === "pending");
  if (!request) {
    return { ok: false, status: "missing", message: "Заявка не найдена или уже обработана." };
  }
  request.status = "cancelled";
  request.cancelledAt = now();
  syncFriendRequestCopies(request);
  return { ok: true, status: "cancelled", message: "Заявка отменена." };
}

function removeMutualFriend(user, friendUser) {
  ensureAccountData(user);
  ensureAccountData(friendUser);
  user.friends = user.friends.filter(friend => friend.userId !== friendUser.id);
  friendUser.friends = friendUser.friends.filter(friend => friend.userId !== user.id);
}

function accountThreadId(a, b) {
  return [String(a || ""), String(b || "")].sort().join(":");
}

function publicFriendMessage(message, viewerId) {
  return {
    id: message.id,
    threadId: message.threadId,
    fromUserId: message.fromUserId,
    fromName: message.fromName,
    toUserId: message.toUserId,
    toName: message.toName,
    text: message.text,
    kind: message.kind || "text",
    audioData: message.audioData || "",
    mimeType: message.mimeType || "",
    duration: Number(message.duration || 0),
    at: message.at,
    own: message.fromUserId === viewerId,
    readAt: message.readAt || null,
  };
}

function findAuthUserByNickname(nickname) {
  const key = normalizePlayerName(nickname);
  return authState.users.find(user => normalizePlayerName(user.nickname) === key) || null;
}

function findAuthUserByEmail(email) {
  const key = normalizeEmail(email);
  return authState.users.find(user => normalizeEmail(user.email) === key) || null;
}

function findAuthUserByIdentifier(identifier) {
  const value = String(identifier || "").trim();
  return value.includes("@") ? findAuthUserByEmail(value) : findAuthUserByNickname(value);
}

function validateAccountInput({ nickname, email, password }) {
  const cleanNickname = normalizeNickname(nickname);
  const cleanEmail = normalizeEmail(email);
  const cleanPassword = String(password || "");
  if (cleanNickname.length < 3 || cleanNickname.length > 20) {
    return { ok: false, message: "Никнейм должен быть от 3 до 20 символов." };
  }
  if (!/^[\p{L}\p{N}_ -]+$/u.test(cleanNickname)) {
    return { ok: false, message: "Никнейм может содержать буквы, цифры, пробел, дефис и подчёркивание." };
  }
  if (!isValidEmail(cleanEmail)) {
    return { ok: false, message: "Введите корректный email." };
  }
  if (cleanPassword.length < 6) {
    return { ok: false, message: "Пароль должен быть не короче 6 символов." };
  }
  return { ok: true, nickname: cleanNickname, email: cleanEmail, password: cleanPassword };
}

function sendRegistrationEmail(user) {
  return queueMail({
    to: user.email,
    subject: "Online Backgammon registration",
    type: "registration",
    text: `Congratulations, you've registered on the online backgammon portal under the nickname ${user.nickname}. We wish you a pleasant game!`,
  });
}

function createPasswordReset(user) {
  const code = String(crypto.randomInt(100000, 1000000));
  const reset = {
    id: id("rst"),
    userId: user.id,
    email: user.email,
    codeHash: sha256(code),
    createdAt: now(),
    expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString(),
  };
  authState.passwordResets = authState.passwordResets.filter(item => item.userId !== user.id && Date.parse(item.expiresAt) > Date.now() && !item.usedAt);
  authState.passwordResets.push(reset);
  queueMail({
    to: user.email,
    subject: "Online Backgammon password recovery",
    type: "password-recovery",
    text: `Password recovery code for ${user.nickname}: ${code}. The code is valid for 30 minutes.`,
  });
  saveAuthState();
  return reset;
}

function adminUserKey(value) {
  return normalizePlayerName(value);
}

function findAdminUser(value) {
  const key = decodeURIComponent(String(value || ""));
  const normalized = adminUserKey(key);
  hydrateAdminUsersFromRooms();
  return adminState.users.find(user => user.id === key || adminUserKey(user.name) === normalized) || null;
}

function touchAdminUser({ name, email = "", rating = null, tier = "", registered = false, ratingEligible = false, ip = "", source = "room" } = {}) {
  const cleanName = String(name || "").replace(/\s+/g, " ").trim().slice(0, 32);
  const key = adminUserKey(cleanName);
  if (!key) return null;
  const canRate = Boolean(registered || ratingEligible || email);
  const cleanRating = canRate ? normalizeRating(rating) : null;
  let user = adminState.users.find(item => adminUserKey(item.name) === key);
  if (!user) {
    user = {
      id: `ply_${sha256(key).slice(0, 16)}`,
      name: cleanName,
      email: normalizeEmail(email),
      rating: cleanRating,
      tier: canRate ? ratingTierFor(cleanRating) : "",
      ratingEligible: canRate,
      source: canRate ? "account" : source,
      firstSeenAt: now(),
      createdAt: now(),
      gamesPlayed: 0,
      gamesWon: 0,
      banHistory: [],
    };
    adminState.users.push(user);
  }
  user.name = cleanName;
  if (email) {
    user.email = normalizeEmail(email);
    user.source = "account";
    user.ratingEligible = true;
  } else if (!user.source) {
    user.source = source;
  }
  if (canRate || user.ratingEligible) {
    user.rating = normalizeRating(rating ?? user.rating);
    user.tier = ratingTierFor(user.rating);
    user.ratingEligible = true;
  } else {
    user.rating = null;
    user.tier = "";
    user.ratingEligible = false;
  }
  user.lastSeenAt = now();
  if (ip) user.ip = ip;
  return user;
}

function hydrateAdminUsersFromRooms() {
  authState.users.forEach(user => {
    assignRegisteredRating(user);
    touchAdminUser({ name: user.nickname, email: user.email, rating: user.rating, tier: user.tier, registered: true, source: "account" });
  });
  rooms.forEach(room => {
    touchAdminUser({ name: room.hostName, rating: room.hostRating, registered: room.hostRegistered, ratingEligible: room.hostRatingEligible, source: room.hostRegistered ? "account" : "guest" });
    if (room.guestName) touchAdminUser({ name: room.guestName, rating: room.guestRating, registered: room.guestRegistered, ratingEligible: room.guestRatingEligible, source: room.guestRegistered ? "account" : "guest" });
  });
}

function isAdminUserBanned(name) {
  const user = findAdminUser(name);
  return Boolean(user?.bannedAt);
}

function roomHasAdminUser(room, user) {
  const key = adminUserKey(user?.name);
  if (!key) return false;
  return adminUserKey(room.hostName) === key || adminUserKey(room.guestName) === key;
}

function setAdminUserPassword(user, password) {
  const cleanPassword = String(password || "").trim();
  if (cleanPassword.length < 4) return { ok: false, message: "Пароль должен быть не короче 4 символов." };
  user.passwordHash = hashPassword(cleanPassword);
  user.passwordChangedAt = now();
  const authUser = findAuthUserByNickname(user.name);
  if (authUser) {
    authUser.passwordHash = user.passwordHash;
    authUser.passwordChangedAt = user.passwordChangedAt;
    saveAuthState();
  }
  return { ok: true };
}

function banAdminUser(user, adminLogin, reason = "") {
  const at = now();
  const cleanReason = String(reason || "").replace(/\s+/g, " ").trim().slice(0, 240);
  user.bannedAt = at;
  user.bannedBy = adminLogin;
  user.banReason = cleanReason;
  user.banHistory ||= [];
  user.banHistory.push({ action: "ban", by: adminLogin, reason: cleanReason, at });
  user.banHistory = user.banHistory.slice(-50);
  [...rooms].forEach(room => {
    if (roomHasAdminUser(room, user)) closeRoomByAdmin(room, adminLogin, cleanReason || "Игрок заблокирован администратором");
  });
  return { at, reason: user.banReason };
}

function unbanAdminUser(user, adminLogin) {
  if (!user.bannedAt) return false;
  const at = now();
  user.banHistory ||= [];
  user.banHistory.push({ action: "unban", by: adminLogin, at });
  user.banHistory = user.banHistory.slice(-50);
  delete user.bannedAt;
  delete user.bannedBy;
  delete user.banReason;
  return true;
}

function deleteAdminUser(user, adminLogin) {
  [...rooms].forEach(room => {
    if (roomHasAdminUser(room, user)) closeRoomByAdmin(room, adminLogin, "Аккаунт удалён администратором");
  });
  adminState.users = adminState.users.filter(item => item.id !== user.id);
  const removedAuthIds = authState.users
    .filter(item => normalizePlayerName(item.nickname) === normalizePlayerName(user.name))
    .map(item => item.id);
  authState.users = authState.users.filter(item => !removedAuthIds.includes(item.id));
  authState.passwordResets = authState.passwordResets.filter(item => !removedAuthIds.includes(item.userId));
  saveAuthState();
}

function isBotAnalysisRoom(room) {
  return Boolean(room && (
    room.opponent === "bot"
    || room.gameState?.mode === "bot"
    || room.gameState?.opponent === "bot"
    || room.gameState?.analysis?.mode === "bot"
    || room.gameState?.analysis?.opponent === "bot"
  ));
}

function isNeuralBotState(state) {
  return state?.botDifficulty === NEURAL_BOT_DIFFICULTY
    || state?.analysis?.difficulty === NEURAL_BOT_DIFFICULTY;
}

function exactMetadata(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const actualKeys = Object.keys(value);
  const expectedKeys = Object.keys(expected);
  if (actualKeys.length !== expectedKeys.length || !expectedKeys.every(key => Object.hasOwn(value, key))) return false;
  return expectedKeys.every(key => {
    const actual = value[key];
    const wanted = expected[key];
    if (wanted && typeof wanted === "object") return exactMetadata(actual, wanted);
    return actual === wanted;
  });
}

function neuralBotMetadata(state) {
  const metadata = state?.analysis?.neuralModel;
  if (metadata == null) return null;
  if (exactMetadata(metadata, NEURAL_BOT_METADATA)) return NEURAL_BOT_METADATA;
  if (exactMetadata(metadata, LEGACY_NEURAL_BOT_METADATA)) return LEGACY_NEURAL_BOT_METADATA;
  return false;
}

function canonicalNeuralBotState(state, metadata = NEURAL_BOT_METADATA) {
  state.mode = "bot";
  state.opponent = "bot";
  state.variant = "long";
  state.botDifficulty = NEURAL_BOT_DIFFICULTY;
  state.analysis = {
    ...(state.analysis || {}),
    mode: "bot",
    opponent: "bot",
    difficulty: NEURAL_BOT_DIFFICULTY,
    botName: metadata.name,
    neuralModel: deepClone(metadata),
  };
  return state;
}

function requireNeuralTeacherGuard(state, metadata) {
  if (metadata !== NEURAL_BOT_METADATA) return;
  if (state?.analysis?.neuralExecutionPolicy !== NEURAL_TEACHER_GUARD_SCHEMA
    || state?.analysis?.neuralTeacherPolicyImplementationId
      !== NEURAL_TEACHER_POLICY_IMPLEMENTATION_ID) {
    const error = new Error("Обновите страницу: для этой партии требуется защитная стратегия сложного бота.");
    error.status = 409;
    throw error;
  }
}

function isRoomActiveForPlayer(room, playerName, playerUserId = "") {
  const name = normalizePlayerName(playerName);
  const userId = String(playerUserId || "").trim();
  if ((!name && !userId) || !["waiting", "joined"].includes(room.status)) return false;
  const left = room.leftPlayers || {};
  const isHost = (userId
    ? String(room.hostUserId || "") === userId
    : !room.hostUserId && name && normalizePlayerName(room.hostName) === name
  ) && left.white !== true;
  const isGuest = (userId
    ? String(room.guestUserId || "") === userId
    : !room.guestUserId && name && normalizePlayerName(room.guestName) === name
  ) && left.dark !== true;
  return isHost || isGuest;
}

function findActiveRoomForPlayer(playerName, playerUserId = "", excludeCode = "") {
  const excluded = String(excludeCode || "").trim().toUpperCase();
  return rooms.find(room => (
    (!excluded || room.code !== excluded)
    && isRoomActiveForPlayer(room, playerName, playerUserId)
  )) || null;
}

function requestOwnsRoomHost(req, room) {
  if (!room) return false;
  if (room.hostRegistered) {
    const accountSession = accountSessionFromRequest(req);
    if (!accountSession?.user) return false;
    if (room.hostUserId) return room.hostUserId === accountSession.user.id;
    return normalizePlayerName(room.hostName) === normalizePlayerName(accountSession.user.nickname);
  }
  const guestId = requestGuestUserId(req);
  return Boolean(guestId && normalizeGuestUserId(room.hostUserId) === guestId);
}

function accountRoomColor(room, userId) {
  if (!userId) return "";
  if (room.hostUserId === userId) return "white";
  if (room.guestUserId === userId) return "dark";
  return "";
}

function requestRoomParticipantColor(req, room) {
  if (!room) return "";
  const accountSession = accountSessionFromRequest(req);
  if (accountSession?.user?.id) return accountRoomColor(room, accountSession.user.id);
  const guestId = requestGuestUserId(req);
  if (!guestId) return "";
  if (normalizeGuestUserId(room.hostUserId) === guestId) return "white";
  if (normalizeGuestUserId(room.guestUserId) === guestId) return "dark";
  return "";
}

function requestCanAccessBotRoom(req, room, ownerToken = "") {
  if (!isBotAnalysisRoom(room) || !requestOwnsRoomHost(req, room)) return false;
  if (room.hostRegistered) return true;
  return room.botOwnerTokenHash === sha256(String(ownerToken || ""));
}

function opponentColor(color) {
  return color === "dark" ? "white" : "dark";
}

function ensurePresence(room) {
  room.presence ||= { white: null, dark: null };
  return room.presence;
}

function touchPresence(room, color, name) {
  const presence = ensurePresence(room);
  const now = Date.now();
  presence[color] = {
    ...(presence[color] || {}),
    color,
    name: String(name || "").slice(0, 32),
    lastSeen: now,
    disconnectedAt: null,
    deadlineAt: null,
  };
  room.presenceUpdatedAt = new Date(now).toISOString();
}

function networkLossMessage() {
  return "Соединение потеряно, игра принудительно завершена";
}

function clockAck(room, now = Date.now()) {
  return room.matchClockSeconds ? { matchClock: room.gameState?.matchClock, serverNowMs: now } : {};
}

function settleMatchClock(room, now = Date.now()) {
  if (!room.matchClockSeconds || room.status !== "joined" || room.gameState?.winner
    || !Cube.clockView(room.gameState, now)?.expired) return false;
  const next = deepClone(room.gameState);
  if (!Cube.syncMatchClock(room.gameState, next, now, room.matchClockSeconds)) return false;
  room.gameState = next;
  room.gameVersion = (room.gameVersion || 0) + 1;
  room.gameUpdatedAt = new Date(now).toISOString();
  archiveFinishedRoom(room);
  return true;
}

function forfeitRoom(room, loserColor, now, reason) {
  if (room.gameState?.phase === "over" || room.gameState?.winner) return false;
  const winnerColor = opponentColor(loserColor);
  const at = new Date(now).toISOString();
  const state = room.gameState && typeof room.gameState === "object"
    ? deepClone(room.gameState)
    : {
        points: {},
        off: { white: 0, dark: 0 },
        score: { white: 0, dark: 0 },
        history: [],
        matchScore: { white: 0, dark: 0, target: room.matchTarget === null ? -1 : room.matchTarget ?? 5, recordedWinner: null },
        variant: room.variant,
      };
  state.dice = [];
  state.rolled = [];
  state.winner = winnerColor;
  state.resultType = null;
  state.phase = "over";
  if (state.cube) state.cube.pending = null;
  state.finishedAt ||= now;
  if (reason === "network_loss") {
    state.networkLoss = { loserColor, winnerColor, message: networkLossMessage(), at };
  }
  state.history ||= [];
  state.history.unshift({
    ...(state.networkLoss ? { networkLoss: true, message: state.networkLoss.message } : { leave: true }),
    ...(room.matchSeries ? { matchForfeit: true } : {}),
    color: loserColor,
    winnerColor,
    at,
  });
  if (room.matchSeries) Cube.recordScore(state);
  Cube.syncMatchClock(room.gameState, state, now, room.matchClockSeconds);
  room.gameState = state;
  room.networkLoss = state.networkLoss;
  room.gameVersion = (room.gameVersion || 0) + 1;
  room.gameUpdatedAt = at;
  archiveFinishedRoom(room, reason);
  return true;
}

function updatePresenceStatus(room, now = Date.now()) {
  if (!room || room.status !== "joined") return;
  if (settleMatchClock(room, now) || isBotAnalysisRoom(room)) return;
  const presence = ensurePresence(room);
  ["white", "dark"].forEach(color => {
    const item = presence[color];
    if (!item?.lastSeen) return;
    const lostAt = item.lastSeen + PRESENCE_STALE_MS;
    if (now <= lostAt) return;
    item.disconnectedAt ||= lostAt;
    item.deadlineAt ||= item.disconnectedAt + NETWORK_GRACE_MS;
    if (now >= item.deadlineAt) forfeitRoom(room, color, now, "network_loss");
  });
}

function publicPresence(room, viewerColor) {
  const now = Date.now();
  updatePresenceStatus(room, now);
  const presence = ensurePresence(room);
  const opponent = opponentColor(viewerColor);
  const opponentPresence = presence[opponent] || null;
  const disconnected = Boolean(opponentPresence?.disconnectedAt);
  return {
    now,
    graceMs: NETWORK_GRACE_MS,
    staleMs: PRESENCE_STALE_MS,
    viewerColor,
    opponent: {
      color: opponent,
      name: opponentPresence?.name || "",
      online: isBotAnalysisRoom(room) || (Boolean(opponentPresence?.lastSeen) && !disconnected),
      disconnected,
      disconnectedAt: opponentPresence?.disconnectedAt || null,
      deadlineAt: opponentPresence?.deadlineAt || null,
      remainingMs: disconnected ? Math.max(0, (opponentPresence.deadlineAt || now) - now) : NETWORK_GRACE_MS,
    },
    networkLoss: room.networkLoss || room.gameState?.networkLoss || null,
    gameVersion: room.gameVersion || 0,
  };
}

function statusForAdmin(room) {
  if (room.closedByAdmin) return "closed";
  if (isFinalGameState(room.gameState) && !matchContinues(room)) return "closed";
  if (room.status === "joined") return "playing";
  return room.status || "waiting";
}

function adminPlayersForRoom(room) {
  const players = [];
  const hostColor = require("./admin-room-data.js").botPlayerColor(room.gameState || {}) === "dark" ? "dark" : "white";
  if (room.hostName) {
    const user = touchAdminUser({ name: room.hostName, rating: room.hostRating, registered: room.hostRegistered, ratingEligible: room.hostRatingEligible, source: room.hostRegistered ? "account" : "guest" });
    players.push({
      id: user?.id || `ply_${sha256(adminUserKey(room.hostName)).slice(0, 16)}`,
      name: room.hostName,
      color: hostColor,
      rating: room.hostRegistered ? normalizeRating(room.hostRating) : null,
      tier: room.hostRegistered ? ratingTierFor(room.hostRating) : "",
      ratingEligible: Boolean(room.hostRegistered),
    });
  }
  if (room.guestName) {
    const user = touchAdminUser({ name: room.guestName, rating: room.guestRating, registered: room.guestRegistered, ratingEligible: room.guestRatingEligible, source: room.guestRegistered ? "account" : "guest" });
    players.push({
      id: user?.id || `ply_${sha256(adminUserKey(room.guestName)).slice(0, 16)}`,
      name: room.guestName,
      color: hostColor === "white" ? "dark" : "white",
      rating: room.guestRegistered ? normalizeRating(room.guestRating) : null,
      tier: room.guestRegistered ? ratingTierFor(room.guestRating) : "",
      ratingEligible: Boolean(room.guestRegistered),
    });
  }
  return players;
}

function latestRoomEventAt(room) {
  const dates = [
    room.gameUpdatedAt,
    room.presenceUpdatedAt,
    room.joinedAt,
    room.lastLeftAt,
    room.closedByAdmin?.at,
    room.networkLoss?.at,
    room.gameState?.finishedAt ? new Date(room.gameState.finishedAt).toISOString() : "",
    room.gameState?.history?.[0]?.at,
    room.chat?.[room.chat.length - 1]?.at,
    room.createdAt,
  ].filter(Boolean);
  return dates.sort().at(-1) || now();
}

function rollStats(game) {
  return require("./admin-room-data.js").rollStats(game);
}

function adminSessionFromRoom(room) {
  const game = deepClone(room.gameState || {});
  game.history ||= [];
  game.chat = (room.chat || []).map(message => ({
    id: message.id,
    author: message.senderName,
    color: message.color,
    text: message.kind === "voice" ? "Голосовое сообщение" : message.text,
    kind: message.kind || "text",
    at: message.at,
  })).reverse();
  game.off ||= { white: 0, dark: 0 };
  game.borneOff = game.off;
  return {
    id: room.id,
    code: room.code,
    name: `${room.hostName || "Хост"}${room.guestName ? ` vs ${room.guestName}` : ""}`,
    variant: room.variant,
    status: statusForAdmin(room),
    privacy: room.access === "closed" ? "password" : "open",
    players: adminPlayersForRoom(room),
    createdAt: room.createdAt,
    updatedAt: latestRoomEventAt(room),
    joinedAt: room.joinedAt || null,
    closedByAdmin: room.closedByAdmin || null,
    game,
  };
}

function adminSessionSummary(session, archive = null) {
  const stats = rollStats(session.game);
  const winnerColor = session.game?.winner || null;
  // adminPlayersForRoom stores the host first and the guest second, regardless
  // of checker colour. Mark only the bot seat in the view of a saved session.
  const players = session.game?.mode === "bot" && session.players.length === 2
    ? [session.players[0], { ...session.players[1], bot: true }] : session.players;
  const winnerPlayer = winnerColor ? players.find(player => player.color === winnerColor) : null;
  return {
    id: session.id,
    archiveId: archive?.id || null,
    source: archive ? "archive" : "active",
    code: session.code,
    name: session.name,
    variant: session.variant,
    status: session.status,
    privacy: session.privacy,
    players,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt || session.createdAt,
    archivedAt: archive?.archivedAt || null,
    expiresAt: archive?.expiresAt || null,
    archiveReason: archive?.reason || null,
    adminCloseReason: session.closedByAdmin?.reason || archive?.adminReason || null,
    closedByAdmin: session.closedByAdmin || archive?.closedByAdmin || null,
    winner: winnerColor,
    winnerName: winnerPlayer?.name || null,
    winnerPlayer: winnerPlayer || null,
    resultType: session.game?.resultType || null,
    finishedAt: session.game?.finishedAt || null,
    borneOff: session.game?.borneOff || session.game?.off || { white: 0, dark: 0 },
    historyCount: session.game?.history?.length || 0,
    chatCount: session.game?.chat?.length || 0,
    ...stats,
  };
}

function isFinalGameState(gameState) {
  return Boolean(gameState && typeof gameState === "object" && (
    gameState.phase === "over"
    || gameState.winner
    || gameState.finishedAt
  ));
}

function checkerCountFor(gameState, color) {
  let total = 0;
  const points = gameState.points || {};
  for (const key of Object.keys(points)) {
    const stack = points[key];
    if (!stack || stack.color !== color) continue;
    const count = Number(stack.count);
    if (!Number.isInteger(count) || count < 0) return Number.NaN;
    total += count;
  }
  for (const area of ["off", "bar"]) {
    const count = Number(gameState[area]?.[color]);
    if (!Number.isInteger(count) || count < 0) return Number.NaN;
    total += count;
  }
  return total;
}

function validatePublishedGameState(gameState, previous = null) {
  try { Cube.assert(gameState); } catch { return "Некорректное состояние куба удвоения."; }
  if (
    !gameState
    || typeof gameState !== "object"
    || Array.isArray(gameState)
    || !gameState.points
    || typeof gameState.points !== "object"
    || Array.isArray(gameState.points)
  ) {
    return "Некорректное состояние партии.";
  }

  for (const [point, stack] of Object.entries(gameState.points)) {
    const pointNumber = Number(point);
    if (
      !Number.isInteger(pointNumber)
      || pointNumber < 1
      || pointNumber > 24
      || !stack
      || !["white", "dark"].includes(stack.color)
      || !Number.isInteger(Number(stack.count))
      || Number(stack.count) < 1
    ) {
      return "Некорректное состояние позиции.";
    }
  }

  for (const color of ["white", "dark"]) {
    if (checkerCountFor(gameState, color) !== 15) {
      return "Нарушение целостности доски.";
    }
  }

  if (gameState.winner && !["white", "dark"].includes(gameState.winner)) {
    return "Некорректно указан победитель.";
  }
  if (gameState.networkLoss || (Array.isArray(gameState.history)
    && gameState.history.some(event => event?.timeout || event?.matchTimeout || event?.networkLoss))) {
    return "Потерю связи и истечение времени фиксирует сервер.";
  }
  if (gameState.winner) {
    const borneOffWin = Number(gameState.off?.[gameState.winner]) === 15;
    const history = Array.isArray(gameState.history) ? gameState.history : [];
    const conceded = history[0]?.resign === true || history[0]?.leave === true;
    let cubeDrop = false;
    if (Cube.uses(gameState) && previous && history[0]?.cubeAction === 'drop') {
      try {
        const expected = JSON.parse(JSON.stringify(previous));
        if (!expected.winner) Cube.apply(expected, 'drop', history[0].color, history[0].at);
        cubeDrop = ['points','bar','off','dice','rolled','phase','turn','winner','resultType','history','cube']
          .every(key => isDeepStrictEqual(expected[key], gameState[key]));
      } catch { /* An unconfirmed offer cannot award a result. */ }
    }
    if (!borneOffWin && !conceded && !cubeDrop) {
      return "Победа не подтверждена позицией на доске.";
    }
  }
  return null;
}

// Local games lack the coordinator's signed roll receipts. The match policy,
// score, concessions, epoch and clock still belong to the server.
function acceptMatchState(room, state, actorColor, now) {
  const previous = room.gameState;
  delete state.matchClock;
  if (!room.matchSeries) return;
  if (state.variant !== room.variant || !Array.isArray(state.history)
    || (state.mode !== undefined && state.mode !== (room.opponent === "bot" ? "bot" : "remote"))
    || (room.status === "waiting" && state.phase !== "opening")
    || !["opening", "opening-result", "roll", "move", "over"].includes(state.phase)
    || (["roll", "move"].includes(state.phase) && !["white", "dark"].includes(state.turn))
    || (state.phase === "over") !== Boolean(state.winner) || (!state.winner && state.finishedAt)) {
    throw new Error("Invalid match state");
  }
  const options = { actorColor, matchTarget: room.matchTarget, botOwner: isBotAnalysisRoom(room) };
  normalizeCappedFinish(previous, state);
  if (previous?.winner) {
    validateNewGame(previous, state, { ...options, resetMatch: Cube.matchFinished(previous) });
  } else {
    const base = previous?.matchScore || { white: 0, dark: 0, target: room.matchTarget, recordedWinner: null };
    if (!previous && state.phase === "opening") {
      validateTransition(null, state, { ...options, allowInitial: true, diceRollMode: room.rollMode });
    }
    if (previous && (previous.startedAt !== state.startedAt
      || (["roll", "move"].includes(previous.phase) && ["opening", "opening-result"].includes(state.phase))
      || (options.botOwner && state.analysis?.playerColor !== previous.analysis?.playerColor))) {
      throw new Error("Cannot restart a live match");
    }
    if (room.doublingCube) {
      const expected = previous?.cube || Cube.initial(base);
      if (state.cube.crawford !== expected.crawford || state.cube.crawfordUsed !== expected.crawfordUsed) {
        throw new Error("Crawford rule changed");
      }
      if (!isDeepStrictEqual(state.cube, expected)) {
        if (!previous) throw new Error("Incorrect initial cube");
        validateTransition(previous, state, options);
      }
    }
    if (state.history.some(event => event?.resign || event?.leave || event?.gameResign
      || event?.matchResign || event?.matchForfeit)) {
      if (!previous || !state.winner) throw new Error("Unexpected concession");
      validateTransition(previous, state, options);
    } else if (state.winner && state.off[state.winner] === 15 && state.resultType !== rules.resultTypeFor(state, state.winner)) {
      throw new Error("Invalid result type");
    }
    const expected = { ...state, matchScore: { ...base } };
    if (state.winner) Cube.recordScore(expected);
    if (!isDeepStrictEqual(state.matchScore, base) && !isDeepStrictEqual(state.matchScore, expected.matchScore)) {
      throw new Error("Invalid match score");
    }
    state.matchScore = expected.matchScore;
  }
  Cube.syncMatchClock(previous, state, now, room.matchClockSeconds);
}

function archiveReasonForRoom(room) {
  const game = room.gameState || {};
  const latest = Array.isArray(game.history) ? game.history[0] : null;
  if (room.closedByAdmin || game.adminClosed) return "admin_closed";
  if (latest?.matchTimeout) return "timeout";
  if (room.networkLoss || game.networkLoss || latest?.networkLoss) return "network_loss";
  if (latest?.resign || latest?.cubeAction === "drop") return "resignation";
  if (latest?.leave) return "player_leave";
  return "finished";
}

function archiveRoom(room, reason = "snapshot", adminReason = "") {
  ensureAdminState();
  const archivedAt = now();
  const expiresAt = archiveExpiresAt({ archivedAt });
  const session = adminSessionFromRoom(room);
  session.status = "closed";
  session.archivedAt = archivedAt;
  const archiveId = `arc_${room.id}`;
  const entry = {
    id: archiveId,
    sessionId: room.id,
    code: room.code,
    reason,
    adminReason,
    archivedAt,
    expiresAt,
    closedByAdmin: session.closedByAdmin,
    session,
  };
  const existing = adminState.archive.find(item => item.id === archiveId || item.sessionId === room.id);
  if (existing) Object.assign(existing, entry);
  else adminState.archive.unshift(entry);
  adminState.archive = adminState.archive
    .map(item => normalizeArchiveEntry(item).entry)
    .filter(item => archiveExpiryMs(item) > Date.now())
    .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
  saveAdminState();
  return entry;
}

function matchContinues(room) {
  return room.matchSeries && Cube.betweenGames(room.gameState);
}

function archiveFinishedRoom(room, reason = archiveReasonForRoom(room)) {
  if (!room || !isFinalGameState(room.gameState)) return null;
  if (matchContinues(room)) {
    return archiveRoom({ ...room, id: room.id + "-" + room.gameState.startedAt }, reason);
  }
  room.status = "closed";
  return archiveRoom(room, reason);
}

function hasLegacyGuestIdentity(room) {
  if (!room || !["waiting", "joined"].includes(room.status)) return false;
  if (!room.hostRegistered && !normalizeGuestUserId(room.hostUserId)) return true;
  if (
    !isBotAnalysisRoom(room)
    && room.status === "joined"
    && room.guestName
    && !room.guestRegistered
    && !normalizeGuestUserId(room.guestUserId)
  ) {
    return true;
  }
  return false;
}

function closeLegacyGuestRooms() {
  for (let index = rooms.length - 1; index >= 0; index -= 1) {
    const room = rooms[index];
    if (!hasLegacyGuestIdentity(room)) continue;
    room.status = "closed";
    room.closedReason = "legacy_guest_credential_rotated";
    room.closedAt = now();
    archiveRoom(room, "legacy_guest_credential_rotated");
    rooms.splice(index, 1);
  }
}

function normalizeAdminCloseReason(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 240);
}

function closeRoomByAdmin(room, adminLogin, reason) {
  const cleanReason = normalizeAdminCloseReason(reason);
  const closedAt = now();
  room.closedByAdmin = { login: adminLogin, reason: cleanReason, at: closedAt };
  room.status = "closed";
  room.gameState ||= {
    points: {},
    off: { white: 0, dark: 0 },
    score: { white: 0, dark: 0 },
    history: [],
  };
  room.gameState.phase = "over";
  room.gameState.resultType = "admin_closed";
  room.gameState.dice = [];
  room.gameState.rolled = [];
  room.gameState.adminClosed = room.closedByAdmin;
  room.gameState.history ||= [];
  room.gameState.history.unshift({ adminClosed: true, by: adminLogin, reason: cleanReason, at: closedAt });
  room.gameVersion = (room.gameVersion || 0) + 1;
  room.gameUpdatedAt = closedAt;
  const archive = archiveRoom(room, "admin_closed", cleanReason);
  const index = rooms.findIndex(item => item.id === room.id);
  if (index !== -1) rooms.splice(index, 1);
  return archive;
}

function findAdminRoom(value) {
  const key = decodeURIComponent(String(value || ""));
  const active = rooms.find(room => room.id === key || room.code === key.toUpperCase());
  if (active) return { session: adminSessionFromRoom(active), room: active, archive: null };
  const archive = adminState.archive.find(item => item.id === key || item.sessionId === key || item.code === key.toUpperCase());
  return archive ? { session: archive.session, room: null, archive } : null;
}

function deleteAdminRoom(value) {
  const key = decodeURIComponent(String(value || ""));
  const activeIndex = rooms.findIndex(room => room.id === key || room.code === key.toUpperCase());
  if (activeIndex !== -1) {
    const [room] = rooms.splice(activeIndex, 1);
    return { code: room.code, sessionId: room.id, source: "active" };
  }
  const archiveIndex = adminState.archive.findIndex(item => item.id === key || item.sessionId === key || item.code === key.toUpperCase());
  if (archiveIndex !== -1) {
    const [archive] = adminState.archive.splice(archiveIndex, 1);
    return { code: archive.code || archive.session?.code || key, sessionId: archive.sessionId || archive.session?.id || key, archiveId: archive.id, source: "archive" };
  }
  return null;
}

function adminUserSummary(user) {
  const activeRooms = rooms.filter(room => roomHasAdminUser(room, user));
  const archiveRooms = adminState.archive.filter(item => (item.session?.players || []).some(player => adminUserKey(player.name) === adminUserKey(user.name)));
  const wins = archiveRooms.filter(item => item.session?.game?.winner && item.session.players.some(player => (
    adminUserKey(player.name) === adminUserKey(user.name) && player.color === item.session.game.winner
  )));
  return {
    id: user.id,
    name: user.name,
    email: user.email || "",
    ip: user.ip || "",
    source: user.source || "room",
    passwordState: user.passwordHash ? "set" : "client",
    createdAt: user.createdAt || user.firstSeenAt || now(),
    firstSeenAt: user.firstSeenAt || user.createdAt || now(),
    lastSeenAt: user.lastSeenAt || null,
    gamesPlayed: Number(user.gamesPlayed || archiveRooms.length),
    gamesWon: Number(user.gamesWon || wins.length),
    activeRooms: activeRooms.length,
    rating: user.ratingEligible ? normalizeRating(user.rating) : null,
    tier: user.ratingEligible ? ratingTierFor(user.rating) : "",
    ratingEligible: Boolean(user.ratingEligible),
    banned: Boolean(user.bannedAt),
    bannedAt: user.bannedAt || null,
    bannedBy: user.bannedBy || null,
    banReason: user.banReason || "",
    banHistory: Array.isArray(user.banHistory) ? user.banHistory.slice(-20) : [],
  };
}

function createRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  do {
    code = "";
    for (let i = 0; i < 4; i += 1) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  } while (rooms.some(room => room.code === code));
  return code;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > MAX_JSON_BODY_BYTES) {
        req.destroy();
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

async function handleAdminApi(req, res, url) {
  ensureAdminState();
  hydrateAdminUsersFromRooms();
  const pathname = url.pathname;
  const body = req.method === "GET" ? {} : await readJsonBody(req);

  if (pathname === "/api/admin/login" && req.method === "POST") {
    const credentials = loadAdminCredentials();
    if (!credentials.passwordHash && !credentials.password) {
      sendJson(res, 503, { error: "Админ-пароль не задан." });
      return;
    }
    const login = String(body.login || DEFAULT_ADMIN_LOGIN).trim();
    const password = String(body.password || "");
    if (login !== credentials.login || !verifyAdminPassword(password, credentials)) {
      addAdminAudit(req, "login_failed", { login });
      sendJson(res, 401, { error: "Неверный пароль администратора." });
      return;
    }
    const token = id("adm");
    const expiresAt = new Date(Date.now() + ADMIN_TOKEN_TTL_MS).toISOString();
    adminState.tokens.push({ token, login, createdAt: now(), expiresAt, ip: clientIp(req) });
    adminState.tokens = adminState.tokens.slice(-20);
    addAdminAudit(req, "login", { login });
    sendJson(res, 200, {
      admin: { login },
      retentionHours: Math.round(ADMIN_ARCHIVE_HOURS),
      tokenExpiresAt: expiresAt,
    }, {
      "Set-Cookie": `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ADMIN_TOKEN_TTL_MS / 1000)}`,
      "Cache-Control": "no-store",
    });
    return;
  }

  if (pathname === "/api/admin/me" && req.method === "GET") {
    const admin = requireAdmin(req);
    sendJson(res, 200, {
      admin: admin ? { login: admin.login } : null,
      configured: adminPasswordConfigured(),
      retentionHours: Math.round(ADMIN_ARCHIVE_HOURS),
    }, { "Cache-Control": "no-store" });
    return;
  }

  const admin = requireAdmin(req);
  if (!admin) {
    sendJson(res, 401, { error: "Нужен вход администратора." });
    return;
  }

  if (pathname === "/api/admin/password" && req.method === "POST") {
    const credentials = loadAdminCredentials();
    const currentPassword = String(body.currentPassword || "");
    const newPassword = String(body.newPassword || "").trim();
    if (!verifyAdminPassword(currentPassword, credentials)) {
      sendJson(res, 403, { error: "Текущий пароль администратора указан неверно." });
      return;
    }
    if (newPassword.length < 4) {
      sendJson(res, 400, { error: "Новый пароль должен быть не короче 4 символов." });
      return;
    }
    saveAdminCredentials({ login: credentials.login, passwordHash: hashPassword(newPassword) });
    adminState.tokens = adminState.tokens.filter(item => item.token === admin.token);
    addAdminAudit(req, "change_admin_password", { login: admin.login });
    sendJson(res, 200, { ok: true, admin: { login: credentials.login } });
    return;
  }

  if (pathname === "/api/admin/logout" && req.method === "POST") {
    adminState.tokens = adminState.tokens.filter(item => item.token !== admin.token);
    addAdminAudit(req, "logout", { login: admin.login });
    sendJson(res, 200, { ok: true }, {
      "Set-Cookie": `${ADMIN_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax`,
      "Cache-Control": "no-store",
    });
    return;
  }

  if (pathname === "/api/admin/sessions" && req.method === "GET") {
    rooms.forEach(room => archiveFinishedRoom(room));
    const active = rooms
      .filter(room => !(room.status === "closed" && isFinalGameState(room.gameState)))
      .map(room => adminSessionSummary(adminSessionFromRoom(room)))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const archive = adminState.archive
      .map(item => adminSessionSummary(item.session, item))
      .sort((a, b) => String(b.archivedAt).localeCompare(String(a.archivedAt)));
    sendJson(res, 200, {
      active,
      archive,
      audit: adminState.audit.slice(0, 50),
      retentionHours: Math.round(ADMIN_ARCHIVE_HOURS),
    }, { "Cache-Control": "no-store" });
    return;
  }

  if (pathname === "/api/admin/users" && req.method === "GET") {
    const users = adminState.users
      .map(adminUserSummary)
      .sort((a, b) => String(b.lastSeenAt || b.createdAt).localeCompare(String(a.lastSeenAt || a.createdAt)));
    sendJson(res, 200, { users }, { "Cache-Control": "no-store" });
    return;
  }

  const userMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)(?:\/(password|ban|unban))?$/);
  if (userMatch) {
    const user = findAdminUser(userMatch[1]);
    if (!user) {
      sendJson(res, 404, { error: "Игрок не найден." });
      return;
    }
    const action = userMatch[2] || "";

    if (action === "password" && req.method === "POST") {
      const result = setAdminUserPassword(user, body.password);
      if (!result.ok) {
        sendJson(res, 400, { error: result.message });
        return;
      }
      addAdminAudit(req, "reset_user_password", { login: admin.login, userId: user.id, name: user.name });
      saveAdminState();
      sendJson(res, 200, { user: adminUserSummary(user) });
      return;
    }

    if (action === "ban" && req.method === "POST") {
      const ban = banAdminUser(user, admin.login, body.reason);
      addAdminAudit(req, "ban_user", { login: admin.login, userId: user.id, name: user.name, reason: ban.reason });
      saveAdminState();
      sendJson(res, 200, { user: adminUserSummary(user) });
      return;
    }

    if (action === "unban" && req.method === "POST") {
      unbanAdminUser(user, admin.login);
      addAdminAudit(req, "unban_user", { login: admin.login, userId: user.id, name: user.name });
      saveAdminState();
      sendJson(res, 200, { user: adminUserSummary(user) });
      return;
    }

    if (!action && req.method === "DELETE") {
      const deleted = { id: user.id, name: user.name };
      deleteAdminUser(user, admin.login);
      addAdminAudit(req, "delete_user", { login: admin.login, userId: deleted.id, name: deleted.name });
      saveAdminState();
      sendJson(res, 200, { ok: true, deleted });
      return;
    }
  }

  const roomCloseMatch = pathname.match(/^\/api\/admin\/sessions\/([^/]+)\/close$/);
  if (roomCloseMatch && req.method === "POST") {
    const key = decodeURIComponent(String(roomCloseMatch[1] || ""));
    const room = rooms.find(item => item.id === key || item.code === key.toUpperCase());
    if (!room) {
      sendJson(res, 404, { error: "Активная комната не найдена." });
      return;
    }
    const reason = normalizeAdminCloseReason(body.reason);
    if (!reason) {
      sendJson(res, 400, { error: "Укажите причину закрытия комнаты." });
      return;
    }
    const archive = closeRoomByAdmin(room, admin.login, reason);
    addAdminAudit(req, "close_room", { login: admin.login, code: room.code, sessionId: room.id, reason });
    sendJson(res, 200, {
      ok: true,
      summary: adminSessionSummary(archive.session, archive),
      archive: { id: archive.id, reason: archive.reason, adminReason: archive.adminReason, archivedAt: archive.archivedAt, expiresAt: archive.expiresAt },
    });
    return;
  }

  const roomMatch = pathname.match(/^\/api\/admin\/sessions\/([^/]+)$/);
  if (roomMatch && req.method === "DELETE") {
    const deleted = deleteAdminRoom(roomMatch[1]);
    if (!deleted) {
      sendJson(res, 404, { error: "Комната не найдена." });
      return;
    }
    addAdminAudit(req, "delete_room", { login: admin.login, code: deleted.code, sessionId: deleted.sessionId, archiveId: deleted.archiveId || null, source: deleted.source });
    saveAdminState();
    sendJson(res, 200, { ok: true, deleted });
    return;
  }

  if (roomMatch && req.method === "GET") {
    const found = findAdminRoom(roomMatch[1]);
    if (!found) {
      sendJson(res, 404, { error: "Комната не найдена." });
      return;
    }
    addAdminAudit(req, "view_room", { login: admin.login, code: found.session.code, sessionId: found.session.id, source: found.archive ? "archive" : "active" });
    sendJson(res, 200, {
      summary: adminSessionSummary(found.session, found.archive),
      session: found.session,
      archive: found.archive ? { id: found.archive.id, reason: found.archive.reason, archivedAt: found.archive.archivedAt, expiresAt: found.archive.expiresAt } : null,
    }, { "Cache-Control": "no-store" });
    return;
  }

  sendJson(res, 404, { error: "Неизвестный admin API-маршрут." });
}

function roomRematchControl(room) {
  const startedAt = Number(room.gameState?.startedAt);
  const saved = room.rematchControl?.startedAt === startedAt ? room.rematchControl : null;
  const leftPlayers = { white: Boolean(saved?.leftPlayers?.white || room.leftPlayers?.white),
    dark: Boolean(saved?.leftPlayers?.dark || room.leftPlayers?.dark) };
  return { startedAt, available: !leftPlayers.white && !leftPlayers.dark,
    leftPlayers, rematch: saved?.rematch ?? room.gameState?.rematch ?? null };
}

async function handleApi(req, res, url) {
  const method = req.method;
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    closeLegacyGuestRooms();

    if (parts[0] === "api" && parts[1] === "admin") {
      await handleAdminApi(req, res, url);
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "api" && parts[1] === "register") {
      const body = await readJsonBody(req);
      const validation = validateAccountInput({
        nickname: body.nickname || body.name,
        email: body.email,
        password: body.password,
      });
      if (!validation.ok) {
        sendJson(res, 400, { error: validation.message });
        return;
      }
      if (findAuthUserByEmail(validation.email)) {
        sendJson(res, 409, { error: "На эту электронную почту уже зарегистрирован аккаунт." });
        return;
      }
      if (findAuthUserByNickname(validation.nickname)) {
        sendJson(res, 409, { error: "Такой никнейм уже занят." });
        return;
      }
      if (isAdminUserBanned(validation.nickname)) {
        sendJson(res, 403, { error: "Этот никнейм заблокирован администратором." });
        return;
      }
      const user = {
        id: id("usr"),
        nickname: validation.nickname,
        email: validation.email,
        passwordHash: hashPassword(validation.password),
        rating: DEFAULT_RATING,
        tier: ratingTierFor(DEFAULT_RATING),
        ratingEligible: true,
        ratingHistory: [],
        registrationIp: clientIp(req),
        lastIp: clientIp(req),
        createdAt: now(),
        lastSeenAt: now(),
      };
      assignRegisteredRating(user);
      authState.users.push(user);
      const accountSession = createAccountSession(req, user);
      touchAdminUser({ name: user.nickname, email: user.email, rating: user.rating, tier: user.tier, registered: true, ip: clientIp(req), source: "account" });
      sendRegistrationEmail(user);
      saveAuthState();
      saveAdminState();
      sendJson(res, 201, { user: publicUser(user), emailSent: true }, accountSessionHeaders(req, accountSession.token));
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "api" && parts[1] === "login") {
      const body = await readJsonBody(req);
      const identifier = String(body.identifier || body.nickname || body.email || "").trim();
      const password = String(body.password || "");
      const user = findAuthUserByIdentifier(identifier);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        sendJson(res, 401, { error: "Неверный никнейм/email или пароль." });
        return;
      }
      if (isAdminUserBanned(user.nickname)) {
        sendJson(res, 403, { error: "Этот аккаунт заблокирован администратором." });
        return;
      }
      user.lastIp = clientIp(req);
      user.lastSeenAt = now();
      assignRegisteredRating(user);
      const accountSession = createAccountSession(req, user);
      touchAdminUser({ name: user.nickname, email: user.email, rating: user.rating, tier: user.tier, registered: true, ip: clientIp(req), source: "account" });
      saveAuthState();
      saveAdminState();
      sendJson(res, 200, { user: publicUser(user) }, accountSessionHeaders(req, accountSession.token));
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "api" && parts[1] === "logout") {
      const accountSession = accountSessionFromRequest(req);
      if (accountSession) {
        authState.sessions = authState.sessions.filter(item => item.id !== accountSession.session.id);
        saveAuthState();
      }
      sendJson(res, 200, { ok: true }, {
        "Set-Cookie": accountCookie(req, "", 0),
        "Cache-Control": "no-store",
      });
      return;
    }

    if (method === "POST" && parts.length === 3 && parts[0] === "api" && parts[1] === "password-recovery" && parts[2] === "request") {
      const body = await readJsonBody(req);
      const email = normalizeEmail(body.email);
      const user = findAuthUserByEmail(email);
      if (user) createPasswordReset(user);
      sendJson(res, 200, {
        ok: true,
        message: "Если email зарегистрирован, на него отправлен код восстановления.",
      });
      return;
    }

    if (method === "POST" && parts.length === 3 && parts[0] === "api" && parts[1] === "password-recovery" && parts[2] === "reset") {
      const body = await readJsonBody(req);
      const email = normalizeEmail(body.email);
      const code = String(body.code || "").replace(/\s+/g, "");
      const password = String(body.password || "");
      const user = findAuthUserByEmail(email);
      if (!user || password.length < 6) {
        sendJson(res, 400, { error: "Проверьте email и новый пароль. Пароль должен быть не короче 6 символов." });
        return;
      }
      const reset = authState.passwordResets.find(item => (
        item.userId === user.id
        && !item.usedAt
        && Date.parse(item.expiresAt) > Date.now()
        && constantTimeStringEqual(item.codeHash, sha256(code))
      ));
      if (!reset) {
        sendJson(res, 400, { error: "Код восстановления неверный или истёк." });
        return;
      }
      user.passwordHash = hashPassword(password);
      user.passwordChangedAt = now();
      user.lastSeenAt = now();
      reset.usedAt = now();
      authState.sessions = authState.sessions.filter(item => item.userId !== user.id);
      const accountSession = createAccountSession(req, user);
      const adminUser = findAdminUser(user.nickname);
      if (adminUser) {
        adminUser.passwordHash = user.passwordHash;
        adminUser.passwordChangedAt = user.passwordChangedAt;
      }
      saveAuthState();
      saveAdminState();
      sendJson(res, 200, { ok: true, user: publicUser(user) }, accountSessionHeaders(req, accountSession.token));
      return;
    }

    if (method === "POST" && parts.length === 3 && parts[0] === "api" && parts[1] === "rating" && parts[2] === "sync") {
      const body = await readJsonBody(req);
      const user = accountSessionFromRequest(req)?.user || null;
      if (!user) {
        sendJson(res, 401, { error: "Для начисления рейтинга необходим вход в аккаунт." });
        return;
      }
      if (body.userId && String(body.userId) !== user.id) {
        sendJson(res, 403, { error: "Нельзя начислять рейтинг другому аккаунту." });
        return;
      }
      const resultKey = String(body.resultKey || "").slice(0, 120);
      const roomCode = String(body.score?.roomCode || "").trim().toUpperCase();
      const room = rooms.find(item => item.code === roomCode);
      const finished = room?.gameState;
      const mode = String(body.mode || "");
      const playerColor = room && mode === "remote" && room.opponent !== "bot"
        ? requestRoomParticipantColor(req, room)
        : room && mode === "bot" && isBotAnalysisRoom(room) && room.hostUserId === user.id
          ? (finished?.analysis?.playerColor === "dark" ? "dark" : "white")
          : "";
      const winner = finished?.winner;
      const resultType = finished?.resultType || "normal";
      const finishedAt = String(finished?.finishedAt || "");
      if (!playerColor || finished?.phase !== "over" || !["white", "dark"].includes(winner)
        || !finishedAt || body.winner !== winner
        || Boolean(body.didWin) !== (winner === playerColor)
        || String(body.score?.finalState?.finishedAt || "") !== finishedAt
        || String(body.resultType || "normal") !== resultType
        || resultKey !== `${finishedAt}:${winner}:${resultType}`) {
        sendJson(res, 403, { error: "Рейтинг начисляется только участникам завершённой партии." });
        return;
      }
      user.ratingHistory = Array.isArray(user.ratingHistory) ? user.ratingHistory : [];
      const duplicate = user.ratingHistory.find(item => item.resultKey === resultKey);
      let delta = Number(duplicate?.delta || 0);
      if (!duplicate) {
        const currentRating = normalizeRating(user.rating);
        const opponentRating = normalizeRating(playerColor === "white" ? room.guestRating : room.hostRating);
        const expected = 1 / (1 + Math.pow(10, (opponentRating - currentRating) / 400));
        const nextRating = Math.round(currentRating + 24 * ((winner === playerColor ? 1 : 0) - expected));
        delta = nextRating - currentRating;
        assignRegisteredRating(user, nextRating);
        user.ratingHistory.unshift({
          resultKey,
          reviewVersion: 1,
          roomCode,
          variant: finished.variant,
          cube: finished.cube,
          cubeMode: finished.cubeMode,
          openingDiceMode: finished.openingDiceMode,
          startedAt: finished.startedAt,
          ts: Number(body.ts || Date.now()),
          finishedAt: body.finishedAt || new Date(Number(body.ts || Date.now())).toISOString(),
          opponent: String(body.opponent || "").slice(0, 32),
          opponentRating,
          didWin: winner === playerColor,
          mode,
          resultType: ["mars", "koks"].includes(resultType) ? resultType : "",
          winner,
          score: body.score && typeof body.score === "object"
            ? {
                white: Number(body.score.white) || 0,
                dark: Number(body.score.dark) || 0,
              }
            : null,
          history: Array.isArray(finished.history) ? finished.history.slice(0, 5000)
            : Array.isArray(body.history) ? body.history.slice(0, 5000) : [],
          delta,
          ratingAfter: user.rating,
          tierAfter: user.tier,
        });
        user.ratingHistory = user.ratingHistory.slice(0, 100);
      }
      user.lastSeenAt = now();
      touchAdminUser({ name: user.nickname, email: user.email, rating: user.rating, tier: user.tier, registered: true, ip: clientIp(req), source: "account" });
      saveAuthState();
      saveAdminState();
      sendJson(res, 200, { ok: true, duplicate: Boolean(duplicate), delta, user: publicUser(user) });
      return;
    }

    if (parts[0] === "api" && parts[1] === "account") {
      const accountSession = privateAccountSession(req);
      const user = accountSession?.user || null;
      if (!accountSession || !user) {
        sendJson(res, 401, { error: "Нужен зарегистрированный аккаунт." });
        return;
      }
      const body = method === "GET" ? {} : await readJsonBody(req);
      ensureAccountData(user);

      if (method === "GET" && parts.length === 3 && parts[2] === "profile") {
        user.lastSeenAt = now();
        saveAuthState();
        touchAdminUser({ name: user.nickname, email: user.email, rating: user.rating, tier: user.tier, registered: true, ip: clientIp(req), source: "account" });
        saveAdminState();
        sendJson(res, 200, publicAccountProfile(user), { "Cache-Control": "no-store" });
        return;
      }

      if (method === "PATCH" && parts.length === 3 && parts[2] === "profile") {
        const nextNickname = normalizeNickname(body.nickname || body.name || user.nickname);
        const nextEmail = normalizeEmail(body.email || user.email);
        if (nextNickname.length < 3 || nextNickname.length > 20 || !/^[\p{L}\p{N}_ -]+$/u.test(nextNickname)) {
          sendJson(res, 400, { error: "Никнейм должен быть от 3 до 20 символов." });
          return;
        }
        const nicknameOwner = findAuthUserByNickname(nextNickname);
        if (nicknameOwner && nicknameOwner.id !== user.id) {
          sendJson(res, 409, { error: "Такой никнейм уже занят." });
          return;
        }
        if (nextEmail && !isValidEmail(nextEmail)) {
          sendJson(res, 400, { error: "Введите корректный email." });
          return;
        }
        const emailOwner = nextEmail ? findAuthUserByEmail(nextEmail) : null;
        if (emailOwner && emailOwner.id !== user.id) {
          sendJson(res, 409, { error: "На эту электронную почту уже зарегистрирован аккаунт." });
          return;
        }
        const oldNickname = user.nickname;
        user.nickname = nextNickname;
        if (nextEmail) user.email = nextEmail;
        user.lastSeenAt = now();
        authState.users.forEach(item => {
          ensureAccountData(item);
          item.friends.forEach(friend => {
            if (friend.userId === user.id) friend.nickname = user.nickname;
          });
          item.friendMessages.forEach(message => {
            if (message.fromUserId === user.id) message.fromName = user.nickname;
            if (message.toUserId === user.id) message.toName = user.nickname;
          });
          item.friendRequests.forEach(request => {
            if (request.fromUserId === user.id) request.fromName = user.nickname;
            if (request.toUserId === user.id) request.toName = user.nickname;
          });
        });
        const adminUser = findAdminUser(oldNickname);
        if (adminUser) {
          adminUser.name = user.nickname;
          adminUser.email = user.email;
        }
        touchAdminUser({ name: user.nickname, email: user.email, rating: user.rating, tier: user.tier, registered: true, ip: clientIp(req), source: "account" });
        saveAuthState();
        saveAdminState();
        sendJson(res, 200, publicAccountProfile(user));
        return;
      }

      if (method === "DELETE" && parts.length === 3 && parts[2] === "profile") {
        authState.users = authState.users.filter(item => item.id !== user.id);
        authState.passwordResets = authState.passwordResets.filter(item => item.userId !== user.id);
        authState.sessions = authState.sessions.filter(item => item.userId !== user.id);
        authState.users.forEach(item => {
          ensureAccountData(item);
          item.friends = item.friends.filter(friend => friend.userId !== user.id);
          item.friendRequests = item.friendRequests.filter(request => request.fromUserId !== user.id && request.toUserId !== user.id);
          item.friendMessages = item.friendMessages.filter(message => message.fromUserId !== user.id && message.toUserId !== user.id);
        });
        adminState.users = adminState.users.filter(item => normalizePlayerName(item.name) !== normalizePlayerName(user.nickname));
        saveAuthState();
        saveAdminState();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "GET" && parts.length === 3 && parts[2] === "players") {
        const q = normalizePlayerName(url.searchParams.get("q"));
        const players = q
          ? authState.users
              .filter(item => item.id !== user.id && normalizePlayerName(item.nickname).includes(q))
              .slice(0, 8)
              .map(item => ({
                ...accountUserRef(item),
                relationship: friendRelationship(user, item),
              }))
          : [];
        sendJson(res, 200, { players }, { "Cache-Control": "no-store" });
        return;
      }

      if (method === "POST" && parts.length === 3 && parts[2] === "friends") {
        const target = normalizeFriendTarget(body.friend || body.friendNickname || body.friendId || body.target);
        const friendUser = findAccountUser({ userId: target, nickname: target, email: target });
        if (!friendUser) {
          sendJson(res, 404, { error: "Игрок не найден." });
          return;
        }
        const result = createFriendRequest(user, friendUser);
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        user.lastSeenAt = now();
        friendUser.lastSeenAt ||= now();
        saveAuthState();
        sendJson(res, 200, {
          ...publicAccountProfile(user),
          requestStatus: result.status,
          message: result.message,
        });
        return;
      }

      if (method === "POST" && parts.length === 5 && parts[2] === "friend-requests") {
        const requestId = parts[3];
        const action = parts[4];
        const result = action === "accept"
          ? acceptFriendRequest(user, requestId)
          : (action === "decline" ? declineFriendRequest(user, requestId) : null);
        if (!result) {
          sendJson(res, 404, { error: "Неизвестное действие с заявкой." });
          return;
        }
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        user.lastSeenAt = now();
        saveAuthState();
        sendJson(res, 200, {
          ...publicAccountProfile(user),
          requestStatus: result.status,
          message: result.message,
        });
        return;
      }

      if (method === "DELETE" && parts.length === 4 && parts[2] === "friend-requests") {
        const result = cancelFriendRequest(user, parts[3]);
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        user.lastSeenAt = now();
        saveAuthState();
        sendJson(res, 200, {
          ...publicAccountProfile(user),
          requestStatus: result.status,
          message: result.message,
        });
        return;
      }

      if (method === "DELETE" && parts.length === 4 && parts[2] === "friends") {
        const friendUser = findAccountUser({ userId: parts[3], nickname: decodeURIComponent(parts[3]) });
        if (!friendUser) {
          sendJson(res, 404, { error: "Игрок не найден." });
          return;
        }
        removeMutualFriend(user, friendUser);
        user.lastSeenAt = now();
        saveAuthState();
        sendJson(res, 200, publicAccountProfile(user));
        return;
      }

      if (method === "POST" && parts.length === 4 && parts[2] === "messages" && parts[3] === "read") {
        const friendUser = findAccountUser({
          userId: body.friendId,
          nickname: body.friend,
        });
        if (!friendUser) {
          sendJson(res, 404, { error: "Игрок не найден." });
          return;
        }
        ensureAccountData(friendUser);
        const threadId = accountThreadId(user.id, friendUser.id);
        const readAt = now();
        user.friendMessages.forEach(message => {
          if (message.threadId === threadId && message.toUserId === user.id && !message.readAt) message.readAt = readAt;
        });
        friendUser.friendMessages.forEach(message => {
          if (message.threadId === threadId && message.toUserId === user.id && !message.readAt) message.readAt = readAt;
        });
        saveAuthState();
        sendJson(res, 200, { ok: true, readAt }, { "Cache-Control": "no-store" });
        return;
      }

      if (method === "GET" && parts.length === 3 && parts[2] === "messages") {
        const friendUser = findAccountUser({
          userId: url.searchParams.get("friendId"),
          nickname: url.searchParams.get("friend"),
        });
        if (!friendUser) {
          sendJson(res, 404, { error: "Игрок не найден." });
          return;
        }
        ensureAccountData(friendUser);
        const threadId = accountThreadId(user.id, friendUser.id);
        const messages = user.friendMessages
          .filter(message => message.threadId === threadId)
          .sort((a, b) => String(a.at).localeCompare(String(b.at)));
        sendJson(res, 200, {
          friend: accountUserRef(friendUser),
          messages: messages.map(message => publicFriendMessage(message, user.id)),
        }, { "Cache-Control": "no-store" });
        return;
      }

      if (method === "POST" && parts.length === 3 && parts[2] === "messages") {
        const friendUser = findAccountUser({
          userId: body.friendId,
          nickname: body.friend || body.friendNickname,
        });
        if (!friendUser) {
          sendJson(res, 404, { error: "Игрок не найден." });
          return;
        }
        ensureAccountData(friendUser);
        if (!user.friends.some(friend => friend.userId === friendUser.id)) {
          sendJson(res, 403, { error: "Сначала добавьте игрока в друзья." });
          return;
        }
        const kind = body.kind === "voice" ? "voice" : (body.kind === "emoji" ? "emoji" : "text");
        const text = kind === "voice" ? "Голосовое сообщение" : normalizeChatText(body.text);
        const audioData = kind === "voice" ? String(body.audioData || "") : "";
        if (!text && kind !== "voice") {
          sendJson(res, 400, { error: "Сообщение не может быть пустым." });
          return;
        }
        if (kind === "voice" && !validVoiceDataUrl(audioData)) {
          sendJson(res, 400, { error: "Голосовое сообщение слишком длинное или повреждено." });
          return;
        }
        const message = {
          id: id("msg"),
          threadId: accountThreadId(user.id, friendUser.id),
          fromUserId: user.id,
          fromName: user.nickname,
          toUserId: friendUser.id,
          toName: friendUser.nickname,
          text,
          kind,
          audioData,
          mimeType: kind === "voice" ? String(body.mimeType || "").slice(0, 80) : "",
          duration: kind === "voice" ? Math.max(0, Math.min(180000, Number(body.duration || 0))) : 0,
          at: now(),
          readAt: null,
        };
        user.friendMessages.push(message);
        friendUser.friendMessages.push({ ...message });
        user.friendMessages = user.friendMessages.slice(-500);
        friendUser.friendMessages = friendUser.friendMessages.slice(-500);
        user.lastSeenAt = now();
        friendUser.lastSeenAt ||= now();
        saveAuthState();
        sendJson(res, 201, { message: publicFriendMessage(message, user.id) });
        return;
      }
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "api" && parts[1] === "rooms") {
      const visibleRooms = rooms.filter(room => {
        if (isBotAnalysisRoom(room)) return false;
        updatePresenceStatus(room);
        if (room.status === "waiting") return true;
        if (room.status !== "joined") return false;
        return !room.leftPlayers?.white && !room.leftPlayers?.dark;
      });
      sendJson(res, 200, { rooms: visibleRooms.map(room => publicRoomForRequest(req, room)) });
      return;
    }

    if (method === "GET" && parts.length === 3 && parts[0] === "api" && parts[1] === "rooms" && parts[2] === "active") {
      const accountSession = accountSessionFromRequest(req);
      const guestId = accountSession ? "" : requestGuestUserId(req);
      if (!accountSession && !guestId) {
        sendJson(res, 401, { error: "Не удалось подтвердить игровую сессию." }, { "Cache-Control": "no-store" });
        return;
      }
      rooms.forEach(room => updatePresenceStatus(room));
      const activeRoom = accountSession
        ? findActiveRoomForPlayer(accountSession.user.nickname, accountSession.user.id)
        : findActiveRoomForPlayer("", guestId);
      sendJson(res, 200, {
        room: activeRoom ? publicRoomForRequest(req, activeRoom, true) : null,
      }, { "Cache-Control": "no-store" });
      return;
    }

    if (method === "POST" && parts.length === 3 && parts[0] === "api" && parts[1] === "rooms" && parts[2] === "bot-analysis") {
      const body = await readJsonBody(req);
      const neuralBot = body.difficulty === NEURAL_BOT_DIFFICULTY || isNeuralBotState(body.state);
      const requestedNeuralMetadata = neuralBot ? neuralBotMetadata(body.state) : null;
      if (neuralBot && requestedNeuralMetadata === false) {
        sendJson(res, 422, { error: "Версия нейробота в состоянии партии не поддерживается." });
        return;
      }
      if (neuralBot && ((body.variant != null && body.variant !== "long")
        || (body.state?.variant != null && body.state.variant !== "long"))) {
        sendJson(res, 422, { error: "Сложный бот-нейро доступен только для длинных нард." });
        return;
      }
      const code = String(body.code || "").trim().toUpperCase();
      if (!/^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4})?$/.test(code)) {
        sendJson(res, 400, { error: "Некорректный код бот-партии." });
        return;
      }

      const ownerToken = String(body.ownerToken || "");
      if (!/^[A-Za-z0-9_-]{32,}$/.test(ownerToken)) {
        sendJson(res, 401, { error: "Не удалось подтвердить владельца бот-партии." });
        return;
      }

      const actor = roomActorFromRequest(req, body, "host");
      if (actor.error) {
        sendJson(res, actor.status, { error: actor.error });
        return;
      }
      const hostProfile = actor.user;
      const hostName = actor.name;
      const existing = rooms.find(item => item.code === code);
      if (existing) {
        const existingNeuralBot = existing.botDifficulty === NEURAL_BOT_DIFFICULTY || isNeuralBotState(existing.gameState);
        if (neuralBot !== existingNeuralBot) {
          sendJson(res, 409, { error: "Нельзя менять тип уже созданной бот-партии." });
          return;
        }
        if (existingNeuralBot) {
          const existingMetadata = neuralBotMetadata(existing.gameState);
          if (!existingMetadata || (requestedNeuralMetadata
            && requestedNeuralMetadata.id !== existingMetadata.id)) {
            sendJson(res, 409, { error: "Нельзя менять версию уже начатой нейро-партии." });
            return;
          }
        }
        if (
          !isBotAnalysisRoom(existing)
          || String(existing.hostUserId || "") !== actor.id
          || (!actor.registered && existing.botOwnerTokenHash !== sha256(ownerToken))
        ) {
          sendJson(res, 409, { error: "Код партии уже занят другой комнатой." });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          existing: true,
          version: Number(existing.gameVersion || 0),
          ...clockAck(existing),
        });
        return;
      }

      const activeRoom = findActiveRoomForPlayer(hostName, actor.id);
      if (activeRoom) {
        sendJson(res, 409, {
          error: "У вас уже есть активная игровая комната. Сначала завершите или покиньте текущую комнату.",
          room: publicRoomForRequest(req, activeRoom, true),
        });
        return;
      }

      if (requestedNeuralMetadata === LEGACY_NEURAL_BOT_METADATA) {
        sendJson(res, 409, { error: "Новую партию нельзя создавать на устаревшей версии нейробота." });
        return;
      }
      if (neuralBot && NEURAL_BOT_METADATA.strengthGatePassed !== true) {
        sendJson(res, 409, {
          error: "Новые партии с нейроботом временно недоступны до прохождения проверки силы.",
        });
        return;
      }

      const state = deepClone(body.state || {});
      state.mode = "bot";
      state.opponent = "bot";
      state.variant = body.variant === "short" ? "short" : "long";
      state.roomCode = code;
      state.botDifficulty = String(body.difficulty || state.botDifficulty || "").slice(0, 20);
      state.analysis = {
        ...(state.analysis || {}),
        mode: "bot",
        opponent: "bot",
        difficulty: state.botDifficulty,
        botName: String(body.botName || "Bot").trim().slice(0, 32) || "Bot",
        playerColor: body.playerColor === "dark" ? "dark" : "white",
        updatedAt: now(),
      };
      if (neuralBot) canonicalNeuralBotState(state, requestedNeuralMetadata || NEURAL_BOT_METADATA);
      const stateError = validatePublishedGameState(state);
      if (stateError) {
        sendJson(res, 422, { error: stateError });
        return;
      }
      const matchTarget = state.matchScore?.target === -1 ? null : state.matchScore?.target ?? 5;
      const matchClockSeconds = state.matchClock?.seconds ?? 0;
      if ((body.matchTarget !== undefined && body.matchTarget !== matchTarget)
        || (matchTarget !== null && (!Number.isInteger(matchTarget) || matchTarget < 1 || matchTarget > 100))
        || (matchClockSeconds !== 0 && !Cube.clockOptions(state.variant, matchTarget).includes(matchClockSeconds))) {
        sendJson(res, 422, { error: "Некорректный лимит очков или контроль времени." }); return;
      }
      if (isAdminUserBanned(hostName)) {
        sendJson(res, 403, { error: "Этот игрок заблокирован администратором." });
        return;
      }

      const createdAt = now();
      const hostRegistered = actor.registered;
      const hostRating = actor.rating;
      const botName = state.analysis.botName;
      const room = {
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        code,
        hostUserId: actor.id,
        hostName,
        hostRating,
        hostTier: hostRegistered ? ratingTierFor(hostRating) : "",
        hostRegistered,
        hostRatingEligible: hostRegistered,
        guestName: botName,
        guestRating: neuralBot ? NEURAL_BOT_RATING : normalizeRating(body.botRating),
        guestTier: "",
        guestRegistered: false,
        guestRatingEligible: false,
        opponent: "bot",
        botOwnerTokenHash: sha256(ownerToken),
        botDifficulty: state.botDifficulty,
        rollMode: state.diceRollMode === "manual" ? "manual" : "auto",
        doublingCube: state.cubeMode === "doubling-cube-v1",
        matchTarget,
        matchClockSeconds,
        matchSeries: Number.isInteger(body.matchTarget) || matchClockSeconds > 0,
        variant: state.variant,
        access: "open",
        password: "",
        status: "joined",
        allowSpectators: false,
        spectators: {},
        presence: {},
        leftPlayers: {},
        createdAt,
        joinedAt: createdAt,
        gameState: null,
        gameVersion: 0,
        gameUpdatedAt: createdAt,
        chat: [],
        chatVersion: 0,
      };
      try { acceptMatchState(room, state, state.analysis.playerColor, Date.now()); }
      catch { sendJson(res, 422, { error: "Некорректное начальное состояние матча." }); return; }
      room.gameState = state;
      touchAdminUser({
        name: hostName,
        email: hostProfile?.email || "",
        rating: hostRating,
        registered: hostRegistered,
        ratingEligible: hostRegistered,
        ip: clientIp(req),
        source: hostRegistered ? "account" : "guest",
      });
      saveAdminState();
      rooms.unshift(room);
      sendJson(res, 201, { ok: true, existing: false, version: 0, room: publicRoomForRequest(req, room), ...clockAck(room) });
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "api" && parts[1] === "rooms") {
      const body = await readJsonBody(req);
      if (body.matchTarget !== undefined && body.matchTarget !== null
        && (!Number.isInteger(body.matchTarget) || body.matchTarget < 1 || body.matchTarget > 100)) {
        sendJson(res, 400, { error: "Укажите целое число очков от 1 до 100 или оставьте поле пустым." }); return;
      }
      const matchClockSeconds = body.matchClockSeconds === undefined ? 0 : body.matchClockSeconds;
      if (matchClockSeconds !== 0 && !Cube.clockOptions(body.variant === "short" ? "short" : "long",
        body.matchTarget === undefined ? 5 : body.matchTarget).includes(matchClockSeconds)) {
        sendJson(res, 400, { error: "Выберите контроль времени, соответствующий виду нард и лимиту очков." }); return;
      }
      const access = body.access === "closed" ? "closed" : "open";
      const password = access === "closed" ? String(body.password || "").trim() : "";
      const actor = roomActorFromRequest(req, body, "host");
      if (actor.error) {
        sendJson(res, actor.status, { error: actor.error });
        return;
      }
      const hostProfile = actor.user;
      const hostName = actor.name;
      const hostRegistered = actor.registered;
      const hostRating = actor.rating;
      if (access === "closed" && password.length < 4) {
        sendJson(res, 400, { error: "Введите пароль закрытой игры минимум из 4 символов." });
        return;
      }
      if (isAdminUserBanned(hostName)) {
        sendJson(res, 403, { error: "Этот игрок заблокирован администратором." });
        return;
      }
      const activeRoom = findActiveRoomForPlayer(hostName, actor.id);
      if (activeRoom) {
        sendJson(res, 409, {
          error: "У вас уже есть активная игровая комната. Сначала завершите или покиньте текущую комнату.",
          room: publicRoomForRequest(req, activeRoom, true),
        });
        return;
      }

      const room = {
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        code: createRoomCode(),
        hostUserId: actor.id,
        hostName,
        hostRating,
        hostTier: hostRegistered ? ratingTierFor(hostRating) : "",
        hostRegistered,
        hostRatingEligible: hostRegistered,
        opponent: "player",
        variant: body.variant === "short" ? "short" : "long",
        rollMode: body.rollMode === "manual" ? "manual" : "auto",
        doublingCube: body.doublingCube === true,
        matchTarget: body.matchTarget === undefined ? 5 : body.matchTarget,
        matchClockSeconds,
        matchSeries: Number.isInteger(body.matchTarget) || matchClockSeconds > 0,
        access,
        password,
        status: "waiting",
        allowSpectators: body.allowSpectators === true,
        spectators: {},
        createdAt: new Date().toISOString(),
        chat: [],
        chatVersion: 0,
      };
      touchAdminUser({ name: hostName, email: hostProfile?.email || "", rating: hostRating, registered: hostRegistered, ratingEligible: hostRegistered, ip: clientIp(req), source: hostRegistered ? "account" : "guest" });
      saveAdminState();
      rooms.unshift(room);
      sendJson(res, 201, { room: publicRoomForRequest(req, room, true) });
      return;
    }

    if (method === "GET" && parts.length === 3 && parts[0] === "api" && parts[1] === "rooms") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) {
        sendJson(res, 404, { error: "Комната не найдена." });
        return;
      }
      updatePresenceStatus(room);
      sendJson(res, 200, { room: publicRoomForRequest(req, room) });
      return;
    }

    if (method === "POST" && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "rematch") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) { sendJson(res, 404, { error: "Комната не найдена." }); return; }
      const color = requestRoomParticipantColor(req, room), body = await readJsonBody(req);
      if (!color || isBotAnalysisRoom(room)) { sendJson(res, 403, { error: "Требуется участник комнаты." }); return; }
      if (!Number.isSafeInteger(body.startedAt) || body.startedAt <= 0
        || !['status','request','accept','decline','leave'].includes(body.action)) {
        sendJson(res, 400, { error: "Некорректный запрос повторной игры." }); return;
      }
      if (room.gameState?.startedAt !== body.startedAt
        || (body.action !== 'leave' && (room.gameState?.phase !== 'over' || !room.gameState?.winner))) {
        sendJson(res, 200, { startedAt: body.startedAt, stale: true, available: false }); return;
      }
      const control = roomRematchControl(room);
      if (body.action === 'leave') { control.leftPlayers[color] = true; control.available = false; }
      else if (control.available) {
        if (body.action === 'request' && !['pending','accepted'].includes(control.rematch?.status)) {
          control.rematch = { id: crypto.randomUUID(), status: 'pending', requestedBy: color, requestedAt: new Date().toISOString() };
        } else if (['accept','decline'].includes(body.action)) {
          if (control.rematch?.status !== 'pending' || control.rematch.requestedBy === color || control.rematch.id !== body.requestId) {
            sendJson(res, 409, { error: "Запрос уже не действителен." }); return;
          }
          control.rematch = { ...control.rematch, status: body.action === 'accept' ? 'accepted' : 'declined',
            [body.action === 'accept' ? 'acceptedBy' : 'declinedBy']: color };
        }
      }
      if (body.action !== 'status') room.rematchControl = control;
      sendJson(res, 200, control); return;
    }

    if (method === "GET" && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "game") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) {
        sendJson(res, 404, { error: "Комната не найдена." });
        return;
      }
      if (isBotAnalysisRoom(room) && !requestCanAccessBotRoom(req, room, req.headers["x-bot-owner"])) {
        sendJson(res, 403, { error: "Нет доступа к этой бот-партии." });
        return;
      }
      updatePresenceStatus(room);
      const version = room.gameVersion || 0;
      const unchanged = version > 0 && url.searchParams.get("knownVersion") === String(version);
      sendJson(res, 200, { state: unchanged ? null : room.gameState || null, version,
        ...clockAck(room),
        ...(unchanged ? { unchanged: true } : {}),
        ...(room.gameState?.winner && requestRoomParticipantColor(req, room) && !isBotAnalysisRoom(room)
          ? { rematchControl: roomRematchControl(room) } : {}) }, { "Cache-Control": "no-store" });
      return;
    }

    if (method === "PUT" && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "game") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) {
        sendJson(res, 404, { error: "Комната не найдена." });
        return;
      }
      const body = await readJsonBody(req);
      const acceptedAt = Date.now();
      settleMatchClock(room, acceptedAt);
      // A completed match is archived and closed. Only a fresh opening after
      // both players agreed to a rematch may re-use its code.
      const restarting = room.status === "closed" && room.matchSeries && !room.closedByAdmin
        && room.opponent === "player" && Cube.matchFinished(room.gameState)
        && body.state?.phase === "opening" && room.rematchControl?.rematch?.status === "accepted"
        && roomRematchControl(room).available && room.rematchControl.startedAt === room.gameState.startedAt
        && !findActiveRoomForPlayer(room.hostName, room.hostUserId, room.code)
        && !findActiveRoomForPlayer(room.guestName, room.guestUserId, room.code);
      if (!restarting && !["waiting", "joined"].includes(room.status)) {
        sendJson(res, 409, { error: "Эта игровая сессия уже завершена.", version: Number(room.gameVersion) || 0 });
        return;
      }
      const botRoom = isBotAnalysisRoom(room);
      if (botRoom && !requestCanAccessBotRoom(req, room, body.ownerToken)) {
        sendJson(res, 403, { error: "Нет доступа к этой бот-партии." });
        return;
      }
      const actorColor = botRoom ? "" : requestRoomParticipantColor(req, room);
      if (!botRoom && !actorColor) {
        sendJson(res, 403, { error: "Обновлять партию могут только её участники." });
        return;
      }
      if (!body.state || typeof body.state !== "object") {
        sendJson(res, 400, { error: "Некорректное состояние партии." });
        return;
      }
      const currentVersion = Number(room.gameVersion) || 0;
      if ((Number(body.version) || 0) !== currentVersion) {
        sendJson(res, 409, {
          error: "Состояние комнаты уже обновлено другим клиентом.",
          version: currentVersion,
        });
        return;
      }
      if (!botRoom && room.gameState?.phase === "move" && room.gameState.turnMoves?.length
        && body.state.phase === "roll" && actorColor !== room.gameState.turn) {
        sendJson(res, 403, { error: "Завершить ход может только сделавший его игрок.", version: currentVersion });
        return;
      }
      if (room.gameState?.winner && !matchContinues(room) && body.state.startedAt !== room.gameState.startedAt && !botRoom) {
        const control = roomRematchControl(room);
        if (!control.available || (room.rematchControl && control.rematch?.status !== 'accepted')) {
          sendJson(res, 409, { code: 'REMATCH_UNAVAILABLE', error: "Повторная игра недоступна.", version: currentVersion }); return;
        }
      }
      const stateError = validatePublishedGameState(body.state, room.gameState);
      if (stateError) {
        sendJson(res, 422, { error: stateError, version: currentVersion });
        return;
      }
      if (body.state.matchScore?.target !== (room.matchTarget === null ? -1 : room.matchTarget ?? 5)) {
        sendJson(res, 422, { error: "Нельзя менять лимит очков в созданной игре.", version: currentVersion }); return;
      }
      if (Cube.uses(body.state) !== (room.doublingCube === true)) {
        sendJson(res, 422, { error: "Нельзя менять выбор куба удвоения в созданной игре.", version: currentVersion });
        return;
      }
      const neuralRoom = room.botDifficulty === NEURAL_BOT_DIFFICULTY || isNeuralBotState(room.gameState);
      if (neuralRoom || isNeuralBotState(body.state)) {
        if (!neuralRoom || body.state.variant !== "long"
          || body.state.botDifficulty !== NEURAL_BOT_DIFFICULTY
          || (body.state.analysis?.difficulty && body.state.analysis.difficulty !== NEURAL_BOT_DIFFICULTY)) {
          sendJson(res, 422, { error: "Нельзя менять тип или вид нард нейро-партии.", version: currentVersion });
          return;
        }
        const roomMetadata = neuralBotMetadata(room.gameState);
        const incomingMetadata = neuralBotMetadata(body.state);
        if (!roomMetadata || !incomingMetadata || roomMetadata.id !== incomingMetadata.id) {
          sendJson(res, 409, { error: "Нельзя менять версию уже начатой нейро-партии.", version: currentVersion });
          return;
        }
        try {
          requireNeuralTeacherGuard(body.state, incomingMetadata);
        } catch (error) {
          sendJson(res, Number(error?.status) || 409, { error: error?.message, version: currentVersion });
          return;
        }
        canonicalNeuralBotState(body.state, roomMetadata);
        body.state.roomCode = room.code;
      }
      try {
        acceptMatchState(room, body.state, botRoom ? room.gameState.analysis.playerColor : actorColor, acceptedAt);
      } catch {
        sendJson(res, 422, { error: "Некорректное изменение состояния матча.", version: currentVersion }); return;
      }
      if (restarting) {
        room.id = crypto.randomUUID();
        room.status = "joined";
        room.presence = { white: null, dark: null };
        room.joinedAt = new Date(acceptedAt).toISOString();
        delete room.networkLoss;
      }
      if (room.gameState?.startedAt !== body.state.startedAt) delete room.rematchControl;
      room.gameState = body.state;
      room.gameVersion = currentVersion + 1;
      room.gameUpdatedAt = new Date().toISOString();
      if (isFinalGameState(room.gameState)) {
        room.gameState.finishedAt ||= Date.now();
        archiveFinishedRoom(room);
      }
      sendJson(res, 200, { ok: true, version: room.gameVersion, ...clockAck(room) });
      return;
    }

    if ((method === "GET" || method === "POST") && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "chat") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) {
        sendJson(res, 404, { error: "Комната не найдена." });
        return;
      }
      const participantColor = accountRoomColor(room, privateAccountSession(req)?.user?.id);
      if (!participantColor) {
        sendJson(res, 403, { error: "Чат доступен только зарегистрированным участникам комнаты." });
        return;
      }
      if (method === "GET") {
        const after = Number(url.searchParams.get("after") || 0);
        const messages = (room.chat || [])
          .filter(message => !Number.isFinite(after) || message.id > after)
          .map(publicChatMessage);
        sendJson(res, 200, { messages, version: room.chatVersion || 0 }, { "Cache-Control": "no-store" });
        return;
      }
      const body = await readJsonBody(req);
      if (body.color && body.color !== participantColor) {
        sendJson(res, 403, { error: "Нельзя отправить сообщение от имени соперника." });
        return;
      }
      const kind = body.kind === "emoji" ? "emoji" : (body.kind === "voice" ? "voice" : "text");
      const text = kind === "voice" ? "Голосовое сообщение" : normalizeChatText(body.text);
      const audioData = kind === "voice" ? String(body.audioData || "") : "";
      const mimeType = kind === "voice" ? String(body.mimeType || "").slice(0, 80) : "";
      const duration = kind === "voice" ? Math.max(0, Math.min(180000, Number(body.duration || 0))) : 0;
      if (!text || (kind === "voice" && !validVoiceDataUrl(audioData))) {
        sendJson(res, 400, { error: "Сообщение не может быть пустым." });
        return;
      }
      room.chatVersion = (room.chatVersion || 0) + 1;
      const message = {
        id: room.chatVersion,
        roomCode: room.code,
        senderId: participantColor === "white" ? room.hostUserId : room.guestUserId,
        senderName: participantColor === "white" ? room.hostName : room.guestName,
        color: participantColor,
        text,
        kind,
        audioData,
        mimeType,
        duration,
        at: new Date().toISOString(),
      };
      room.chat ||= [];
      room.chat.push(message);
      if (room.chat.length > 100) room.chat.splice(0, room.chat.length - 100);
      sendJson(res, 201, { message: publicChatMessage(message), version: room.chatVersion });
      return;
    }

    if (method === "POST" && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "join") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) {
        sendJson(res, 404, { error: "Комната с таким кодом не найдена." });
        return;
      }
      const body = await readJsonBody(req);
      const actor = roomActorFromRequest(req, body, "guest");
      if (actor.error) {
        sendJson(res, actor.status, { error: actor.error });
        return;
      }
      const guestProfile = actor.user;
      const guestName = actor.name;
      const guestRegistered = actor.registered;
      const guestRating = actor.rating;
      if (room.status !== "waiting") {
        if (isRoomActiveForPlayer(room, guestName, actor.id)) {
          sendJson(res, 200, { room: publicRoomForRequest(req, room) });
          return;
        }
        const activeRoom = findActiveRoomForPlayer(guestName, actor.id, room.code);
        if (activeRoom) {
          sendJson(res, 409, {
            error: "У вас уже есть активная игровая комната. Сначала завершите или покиньте текущую комнату.",
            room: publicRoomForRequest(req, activeRoom, true),
          });
          return;
        }
        sendJson(res, 409, { error: "Эта комната уже занята." });
        return;
      }
      if (String(room.hostUserId || "") === actor.id) {
        sendJson(res, 200, { room: publicRoomForRequest(req, room) });
        return;
      }

      const activeRoom = findActiveRoomForPlayer(guestName, actor.id, room.code);
      if (activeRoom) {
        sendJson(res, 409, {
          error: "У вас уже есть активная игровая комната. Сначала завершите или покиньте текущую комнату.",
          room: publicRoomForRequest(req, activeRoom, true),
        });
        return;
      }

      if (room.access === "closed" && room.password !== String(body.password || "").trim()) {
        sendJson(res, 403, { error: "Неверный пароль закрытой комнаты." });
        return;
      }
      if (isAdminUserBanned(guestName)) {
        sendJson(res, 403, { error: "Этот игрок заблокирован администратором." });
        return;
      }

      room.status = "joined";
      room.guestUserId = actor.id;
      room.guestName = guestName;
      room.guestRating = guestRating;
      room.guestTier = guestRegistered ? ratingTierFor(guestRating) : "";
      room.guestRegistered = guestRegistered;
      room.guestRatingEligible = guestRegistered;
      room.joinedAt = new Date().toISOString();
      room.presence = {
        white: null,
        dark: null,
      };
      touchAdminUser({ name: guestName, email: guestProfile?.email || "", rating: guestRating, registered: guestRegistered, ratingEligible: guestRegistered, ip: clientIp(req), source: guestRegistered ? "account" : "guest" });
      saveAdminState();
      sendJson(res, 200, { room: publicRoomForRequest(req, room) });
      return;
    }

    if (method === "POST" && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "presence") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) {
        sendJson(res, 404, { error: "Комната не найдена." });
        return;
      }
      const body = await readJsonBody(req);
      const color = isBotAnalysisRoom(room)
        ? requestCanAccessBotRoom(req, room, req.headers["x-bot-owner"]) && room.gameState.analysis.playerColor
        : requestRoomParticipantColor(req, room);
      if (!color || (body.color && body.color !== color)) {
        sendJson(res, 403, { error: "Обновлять присутствие может только соответствующий участник." });
        return;
      }
      touchPresence(room, color, isBotAnalysisRoom(room) || color === "white" ? room.hostName : room.guestName);
      updatePresenceStatus(room);
      sendJson(res, 200, {
        ok: true,
        presence: publicPresence(room, color),
        serverNowMs: Date.now(),
        state: room.gameState || null,
        version: room.gameVersion || 0,
      });
      return;
    }

    if ((method === "POST" || method === "DELETE") && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "spectators") {
      const room = rooms.find(item => item.code === parts[2].toUpperCase());
      if (!room) {
        sendJson(res, 404, { error: "Комната не найдена." });
        return;
      }
      if (method !== "DELETE" && (!room.allowSpectators || room.status !== "joined")) {
        sendJson(res, 403, { error: "Просмотр этой комнаты недоступен." });
        return;
      }
      const body = await readJsonBody(req);
      const spectatorId = String(body.spectatorId || body.userId || clientIp(req)).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "spectator";
      room.spectators ||= {};
      if (method === "DELETE") {
        delete room.spectators[spectatorId];
      } else {
        room.spectators[spectatorId] = {
          name: String(body.name || "Spectator").slice(0, 32),
          lastSeen: Date.now(),
        };
      }
      const spectators = activeSpectatorCount(room);
      sendJson(res, 200, {
        ok: true,
        spectators,
        ...(url.searchParams.get("includeState") === "0" ? {} : {
          state: room.gameState || null,
          version: room.gameVersion || 0,
        }),
      });
      return;
    }

    if (method === "POST" && parts.length === 4 && parts[0] === "api" && parts[1] === "rooms" && parts[3] === "leave") {
      const code = parts[2].toUpperCase();
      const index = rooms.findIndex(item => item.code === code);
      if (index === -1) {
        sendJson(res, 200, { ok: true, removed: true });
        return;
      }
      const room = rooms[index];
      const body = await readJsonBody(req);
      const seat = requestRoomParticipantColor(req, room);
      const color = seat && isBotAnalysisRoom(room) ? room.gameState.analysis.playerColor : seat;
      if (!color) {
        sendJson(res, 403, { ok: false, removed: false, error: "Покинуть комнату может только участник партии." });
        return;
      }
      if (body.color && body.color !== color) {
        sendJson(res, 403, { ok: false, removed: false, error: "Нельзя завершить сессию другого участника." });
        return;
      }
      const leftAt = Date.now();
      if (room.matchSeries && room.gameState && room.status === "joined" && !settleMatchClock(room, leftAt)) {
        forfeitRoom(room, color, leftAt, "player_leave");
      }
      room.leftPlayers ||= {};
      room.leftPlayers[seat] = true;
      room.lastLeftAt = new Date(leftAt).toISOString();
      room.lastLeftBy = String(seat === "white" ? room.hostName : room.guestName).slice(0, 32);

      if (room.status === "waiting" || (room.leftPlayers.white && room.leftPlayers.dark)) {
        archiveFinishedRoom(room);
        rooms.splice(index, 1);
        sendJson(res, 200, { ok: true, removed: true });
        return;
      }

      sendJson(res, 200, { ok: true, removed: false, room: publicRoomForRequest(req, room) });
      return;
    }

    if (method === "DELETE" && parts.length === 3 && parts[0] === "api" && parts[1] === "rooms") {
      const code = parts[2].toUpperCase();
      const index = rooms.findIndex(item => item.code === code);
      if (index === -1) {
        sendJson(res, 200, { ok: true, removed: false });
        return;
      }
      const botOnly = url.searchParams.get("bot") === "1";
      const waitingOnly = url.searchParams.get("waiting") === "1";
      if (!botOnly && !waitingOnly) {
        sendJson(res, 400, {
          ok: false,
          removed: false,
          error: "Не указан безопасный режим закрытия комнаты.",
        });
        return;
      }
      if (botOnly) {
        const room = rooms[index];
        if (!isBotAnalysisRoom(room) || !["waiting", "joined"].includes(room.status)) {
          sendJson(res, 200, { ok: true, removed: false, room: publicRoomForRequest(req, room) });
          return;
        }
        const ownsRoom = requestOwnsRoomHost(req, room);
        const hasBotProof = room.hostRegistered
          || room.botOwnerTokenHash === sha256(String(req.headers["x-bot-owner"] || ""));
        if (!ownsRoom || !hasBotProof) {
          sendJson(res, 403, {
            ok: false,
            removed: false,
            error: "Только создатель может закрыть эту бот-партию.",
            room: publicRoomForRequest(req, room),
          });
          return;
        }
        archiveFinishedRoom(room);
        rooms.splice(index, 1);
        sendJson(res, 200, { ok: true, removed: true });
        return;
      }
      if (
        waitingOnly
        && (rooms[index].status !== "waiting" || rooms[index].guestName)
      ) {
        sendJson(res, 200, { ok: true, removed: false, room: publicRoomForRequest(req, rooms[index]) });
        return;
      }
      if (waitingOnly) {
        if (!requestOwnsRoomHost(req, rooms[index])) {
          sendJson(res, 403, {
            ok: false,
            removed: false,
            error: "Только создатель может закрыть эту комнату.",
            room: publicRoomForRequest(req, rooms[index]),
          });
          return;
        }
      }
      archiveFinishedRoom(rooms[index]);
      rooms.splice(index, 1);
      sendJson(res, 200, { ok: true, removed: true });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, err.message === "Invalid JSON" ? 400 : 500, { error: err.message || "Server error" });
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (url.pathname.startsWith("/api/")) {
    handleApi(req, res, url);
    return;
  }

  if (!["GET", "HEAD"].includes(req.method)) {
    send(res, 405, "Method not allowed");
    return;
  }

  const filePath = resolveRequestPath(req.url);
  const relativePath = path.relative(ROOT, filePath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    send(res, 403, "Forbidden");
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      send(res, err.code === "ENOENT" ? 404 : 500, err.code === "ENOENT" ? "Not found" : "Server error");
      return;
    }

    res.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(filePath)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    });

    res.end(req.method === "HEAD" ? undefined : content);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Nardy portal is running at http://${HOST}:${server.address().port}`);
});
