'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const FairDice = require('../fair-dice.js');
const Individual = require('../individual-opening.js');
const {rules: individualRules}=require('./fair-dice-rules.js');
const { positionOf, validateTransition, validateNewGame, normalizeCappedFinish } = require('./fair-dice-rules.js');
const Cube = require('../doubling-cube.js');

const PREFIX = '/fair-dice/v1';
const RELAYS = Object.freeze(['https://api.drand.sh', 'https://api2.drand.sh', 'https://api3.drand.sh']);
const CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const AUTH_HEADERS = ['authorization', 'x-guest-id', 'x-guest-proof'];
const PRESENCE_STALE_MS = 30000;
const NETWORK_GRACE_MS = 120000;
const SYSTEM_PROTOCOL = 'system-csprng-v1';
const SUPPORTED_PROTOCOLS = Object.freeze([FairDice.PROTOCOL, SYSTEM_PROTOCOL]);
const HEX_32 = /^[0-9a-f]{64}$/;
const SAFE_CODES = new Set(['INVALID_ROOM_CODE', 'INVALID_REQUEST_ID', 'INVALID_CREDENTIAL', 'PLAYER_AUTH_REQUIRED',
  'INVALID_ENCODING', 'JSON_REQUIRED', 'BODY_TOO_LARGE', 'INVALID_JSON', 'INVALID_FIELDS', 'SERVICE_STOPPING',
  'INVALID_STORE', 'INVALID_SIGNING_KEY', 'INVALID_SERVICE_CONFIG', 'INVALID_ORIGIN_CONFIG', 'RATE_LIMITED',
  'BEACON_WAIT', 'BEACON_RESPONSE_INVALID', 'SOURCE_BUSY', 'INVALID_FUTURE_ROUND', 'REQUEST_CONTEXT_MISMATCH',
  'FAIR_ROOM_REQUIRED', 'INVALID_ROLL_INTENT', 'DICE_REQUEST_CANCELLED', 'DICE_REQUEST_INVALID',
  'STATE_VERSION_CONFLICT', 'TOO_MANY_DICE_REQUESTS', 'PROOF_NOT_OUTSTANDING', 'ORIGIN_NOT_ALLOWED',
  'INVALID_CLIENT_SEED', 'FAIR_PROTOCOL_INVALID', 'FAIR_CLIENT_SEED_MISMATCH',
  'INVALID_CUBE_ACTION', 'CUBE_UNAVAILABLE', 'CUBE_RESPONSE_REQUIRED',
  'NOT_FOUND', 'METHOD_NOT_ALLOWED', 'INVALID_CORS_HEADERS', 'UNVALIDATED_ACTOR', 'INVALID_STATE',
  'FAIR_DICE_STORE_ERROR', 'FAIR_DICE_UNAVAILABLE', '40001', '23505', '42501', 'P0002', '22023', '23514', '55000']);

function error(code, status = 422) {
  const failure = new Error('Fair dice operation could not be completed.');
  failure.code = code;
  failure.status = status;
  return failure;
}

function requireThat(condition, code, status) {
  if (!condition) throw error(code, status);
}

function same(a, b) { return isDeepStrictEqual(a, b); }

function protocolOf(request) {
  requireThat(request && typeof request === 'object'
    && Object.hasOwn(request, 'commitment') !== Object.hasOwn(request, 'round'), 'FAIR_PROTOCOL_INVALID', 422);
  return Object.hasOwn(request, 'commitment') ? SYSTEM_PROTOCOL : FairDice.PROTOCOL;
}

function roomProtocol(room) { return room.fairDiceProtocol ?? FairDice.PROTOCOL; }

function compactStateAck(room, result = {}, flags = {}, state = room.state) {
  const response = {
    ok: true,
    version: Number.isSafeInteger(result?.version) ? result.version : room.version,
    gameId: typeof result?.gameId === 'string' && UUID.test(result.gameId) ? result.gameId : room.gameId,
    variant: room.variant,
    protocol: roomProtocol(room),
    ...flags,
  };
  // Store results are privileged and may contain the complete game_state.
  // Only this fixed acknowledgement crosses the public service boundary.
  for (const flag of ['unchanged', 'deferred']) {
    if (result?.[flag] === true) response[flag] = true;
  }
  if (room.matchClockSeconds && state?.matchClock) {
    const { seconds, white, dark, active, delayMs, at } = state.matchClock;
    response.matchClock = { seconds, white, dark, active, delayMs, at };
    response.serverNowMs = room.serverNowMs;
  }
  return response;
}

function normalizeCode(code) {
  requireThat(typeof code === 'string' && CODE.test(code.toUpperCase()), 'INVALID_ROOM_CODE', 400);
  return code.toUpperCase();
}

function normalizeId(id) {
  requireThat(typeof id === 'string' && UUID.test(id), 'INVALID_REQUEST_ID', 400);
  return id;
}

function credentialHeaders(request) {
  const result = {};
  for (const name of AUTH_HEADERS) {
    const value = request.headers[name];
    requireThat(value === undefined || (typeof value === 'string' && value.length <= 8192 && !/[\r\n]/.test(value)), 'INVALID_CREDENTIAL', 401);
    if (value !== undefined) result[name] = value;
  }
  requireThat(!result.authorization || /^Bearer [A-Za-z0-9._-]+$/.test(result.authorization), 'INVALID_CREDENTIAL', 401);
  requireThat(Boolean(result['x-guest-id']) === Boolean(result['x-guest-proof']), 'INVALID_CREDENTIAL', 401);
  requireThat(result.authorization || result['x-guest-proof'], 'PLAYER_AUTH_REQUIRED', 401);
  return result;
}

async function readBody(request, limit) {
  requireThat(!request.headers['content-encoding'] || request.headers['content-encoding'] === 'identity', 'INVALID_ENCODING', 415);
  requireThat(/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || ''), 'JSON_REQUIRED', 415);
  const contentLength = request.headers['content-length'];
  requireThat(contentLength === undefined || (/^\d+$/.test(contentLength) && Number(contentLength) <= limit), 'BODY_TOO_LARGE', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw error('BODY_TOO_LARGE', 413);
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw error('INVALID_JSON', 400); }
  requireThat(body && typeof body === 'object' && !Array.isArray(body), 'INVALID_JSON', 400);
  return body;
}

async function readBeaconBody(response) {
  const limit = 16384;
  const announced = response.headers?.get?.('content-length');
  requireThat(!announced || (/^\d+$/.test(announced) && Number(announced) <= limit), 'BEACON_RESPONSE_INVALID', 503);
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    requireThat(Buffer.byteLength(text, 'utf8') <= limit, 'BEACON_RESPONSE_INVALID', 503);
    return text;
  }
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw error('BEACON_RESPONSE_INVALID', 503);
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}

function exactFields(body, fields) {
  requireThat(Object.keys(body).length === fields.length && fields.every(field => Object.hasOwn(body, field)), 'INVALID_FIELDS', 400);
}

function wait(ms, signal) {
  if (signal.aborted) return Promise.reject(error('SERVICE_STOPPING', 503));
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(error('SERVICE_STOPPING', 503)); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function ownConcession(previous, next, actorColor) {
  const history = next?.history;
  const event = history?.[0];
  return Boolean(previous && history && history.length === previous.history.length + 1
    && next.phase === 'over' && event?.color === actorColor
    && (event.resign === true || event.leave === true)
    && !event.networkLoss && !event.timeout
    && same(history.slice(1), previous.history));
}

// Keep measurements out of all signed payloads, database records and retry
// comparisons. Only server-defined stage names and durations reach the browser.
const timing = new AsyncLocalStorage();
function mark(name, start) {
  const trace = timing.getStore();
  if (trace && trace.steps.length < 48) {
    trace.steps.push({ name, ms: Math.round((performance.now() - start) * 100) / 100 });
  }
}
async function measure(name, operation) {
  const start = performance.now();
  try { return await operation(); }
  finally { mark(name, start); }
}

function createFairDiceService({ store, signingKey, onTiming, fetchImpl = globalThis.fetch,
  allowedOrigins = [], bodyLimit = 4 * 1024 * 1024, beaconTimeoutMs = 8000,
  jobDeadlineMs = 120000, retryDelayMs = 500, rateLimit = 300,
  rateWindowMs = 60000, maxJobs = 256, maxRequests = 16, now = Date.now } = {}) {
  requireThat(store && ['getRoom', 'reserve', 'getRequest', 'commitProof', 'commitState', 'resetFairGame']
    .every(name => typeof store[name] === 'function'), 'INVALID_STORE', 500);
  requireThat(typeof signingKey === 'string' && /^[0-9a-f]{64}$/.test(signingKey), 'INVALID_SIGNING_KEY', 500);
  requireThat(typeof fetchImpl === 'function' && typeof now === 'function', 'INVALID_SERVICE_CONFIG', 500);
  requireThat(Number.isSafeInteger(bodyLimit) && bodyLimit > 0 && bodyLimit <= 4 * 1024 * 1024
    && Number.isSafeInteger(beaconTimeoutMs) && beaconTimeoutMs > 0 && beaconTimeoutMs <= 30000
    && Number.isSafeInteger(jobDeadlineMs) && jobDeadlineMs > 0 && jobDeadlineMs <= 600000
    && Number.isSafeInteger(retryDelayMs) && retryDelayMs > 0 && retryDelayMs <= 10000
    && Number.isSafeInteger(rateLimit) && rateLimit > 0 && Number.isSafeInteger(rateWindowMs) && rateWindowMs > 0
    && Number.isSafeInteger(maxJobs) && maxJobs > 0 && maxJobs <= 10000
    && Number.isSafeInteger(maxRequests) && maxRequests > 0 && maxRequests <= 256, 'INVALID_SERVICE_CONFIG', 500);
  const origins = new Set(allowedOrigins.map(value => {
    const parsed = new URL(value);
    requireThat(['http:', 'https:'].includes(parsed.protocol) && parsed.origin === value
      && !parsed.username && !parsed.password, 'INVALID_ORIGIN_CONFIG', 500);
    return value;
  }));
  const publicKey = FairDice.receiptPublicKey(signingKey);
  const jobs = new Map();
  const limits = new Map();
  const controller = new AbortController();
  let closed = false;
  let inFlight = 0;

  function checkRate(request, headers) {
    const identity = createHash('sha256').update(AUTH_HEADERS.map(name => headers[name] || '').join('|')
      + '|' + (request.socket?.remoteAddress || '')).digest('hex');
    const at = now();
    for (const [key, record] of limits) if (at >= record.until) limits.delete(key);
    const existing = limits.get(identity);
    if (!existing) {
      requireThat(limits.size < 10000, 'RATE_LIMITED', 429);
      limits.set(identity, { count: 1, until: at + rateWindowMs });
    } else {
      existing.count += 1;
      requireThat(existing.count <= rateLimit, 'RATE_LIMITED', 429);
    }
  }

  async function fetchBeacon(request) {
    for (const relay of RELAYS) {
      if (controller.signal.aborted) throw error('SERVICE_STOPPING', 503);
      const abort = new AbortController();
      const onClose = () => abort.abort();
      controller.signal.addEventListener('abort', onClose, { once: true });
      const timer = setTimeout(() => abort.abort(), beaconTimeoutMs);
      timer.unref?.();
      try {
        // Explicit immutable round only. Never request /latest or execute data
        // supplied by a client/relay; chain key and scheme are pinned locally.
        const response = await fetchImpl(`${relay}/${FairDice.CHAIN.hash}/public/${request.round}`, {
          method: 'GET', headers: { accept: 'application/json' }, signal: abort.signal,
          redirect: 'error',
        });
        requireThat(response.ok, 'BEACON_WAIT', 503);
        const text = await readBeaconBody(response);
        const beacon = JSON.parse(text);
        await FairDice.verifyBeacon(beacon, request.round);
        return beacon;
      } catch {
        if (controller.signal.aborted) throw error('SERVICE_STOPPING', 503);
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', onClose);
      }
    }
    throw error('BEACON_WAIT', 503);
  }

  function startJob(request) {
    requireThat(protocolOf(request) === FairDice.PROTOCOL, 'FAIR_PROTOCOL_INVALID', 422);
    if (closed || jobs.has(request.id)) return;
    requireThat(jobs.size < maxJobs, 'SOURCE_BUSY', 503);
    const receipt = FairDice.signReservation(request, signingKey);
    requireThat(FairDice.roundTime(request.round) <= now() + 30000, 'INVALID_FUTURE_ROUND', 503);
    const job = { request, promise: null };
    jobs.set(request.id, job);
    job.promise = (async () => {
      const deadline = now() + jobDeadlineMs;
      const initialDelay = Math.max(0, FairDice.roundTime(request.round) - now());
      if (initialDelay) await wait(initialDelay, controller.signal);
      let proof;
      let attempts = 0;
      while (!closed && now() <= deadline) {
        try {
          const recorded = await store.getRequest(request.id);
          requireThat(recorded?.request && same(recorded.request, request), 'REQUEST_CONTEXT_MISMATCH', 503);
          if (recorded.cancelled || recorded.consumed) return;
          if (recorded.proof) {
            await FairDice.verifyProof(recorded.proof, { publicKey, context: request });
            return;
          }
          if (!proof) proof = await FairDice.createProof(receipt, await fetchBeacon(request));
          await store.commitProof(request.id, proof);
          return;
        } catch {
          if (closed) return;
          attempts += 1;
          await wait(Math.min(retryDelayMs * Math.pow(2, Math.min(attempts - 1, 3)), 4000), controller.signal);
        }
      }
      // Failure deliberately leaves the same reservation outstanding. A later
      // authenticated retry or startup resume continues this request, never
      // allocates another nonce or falls back to browser/server random dice.
    })().catch(() => {}).finally(() => jobs.delete(request.id));
  }

  // The trusted clock is part of the versioned room snapshot. Never use a
  // browser's timestamp or bank to decide the loss of an entire match.
  function stampClock(room, next) {
    delete next.matchClock;
    if (room.matchClockSeconds) {
      Cube.syncMatchClock(room.state, next, room.serverNowMs, room.matchClockSeconds);
    }
  }

  async function settleClock(room, headers) {
    const seconds = room.matchClockSeconds ?? 0;
    if (!seconds) return room;
    requireThat(Cube.clockOptions(room.variant, room.matchTarget).includes(seconds)
      && Number.isSafeInteger(room.serverNowMs) && room.serverNowMs > 0, 'FAIR_ROOM_REQUIRED', 422);
    if (!room.state || room.status !== 'joined' || room.state.winner) return room;
    requireThat(room.state.matchClock?.seconds === seconds && Number.isSafeInteger(room.state.matchClock.at)
      && room.state.matchClock.active === Cube.clockPlayer(room.state), 'INVALID_STATE', 422);
    const clock = Cube.clockView(room.state, room.serverNowMs);
    if (!clock?.expired) return room;
    const next = JSON.parse(JSON.stringify(room.state));
    stampClock(room, next);
    requireThat(next.history[0]?.matchTimeout === true && next.matchScore[next.winner] === room.matchTarget,
      'INVALID_STATE', 422);
    validateTransition(room.state, next, {
      actorColor: room.actor.actorColor, allowMatchTimeout: true,
      serverNowMs: room.serverNowMs, matchTarget: room.matchTarget,
    });
    // This write also retires any in-flight roll. The SQL lock checks both
    // version and deadline, so neither a stale timer nor a concurrent move
    // can overwrite the result of the other transaction.
    const committed = await measure('commitMatchTimeout', () =>
      store.commitState(room.roomCode, next, room.version, headers));
    return { ...room, state: next, version: committed.version, status: 'over', pending: null };
  }

  async function getAuthorizedRoom(code, headers, checkClock = true) {
    const room = await measure('getRoom', () => store.getRoom(code, headers));
    requireThat(room?.roomCode === code && room.fairDiceRequired === true && UUID.test(room.gameId)
      && room.actor && ['white', 'dark'].includes(room.actor.actorColor)
      && typeof room.actor.ownsHost === 'boolean' && typeof room.actor.bot === 'boolean'
      && Number.isSafeInteger(room.version) && room.version >= 0
      && SUPPORTED_PROTOCOLS.includes(roomProtocol(room)), 'FAIR_ROOM_REQUIRED', 422);
    const trace = timing.getStore();
    if (trace) Object.assign(trace, { code, gameId: room.gameId, version: room.version });
    if (!checkClock) return room;
    const settled = await settleClock(room, headers);
    requireThat(settled === room, 'STATE_VERSION_CONFLICT', 409);
    return room;
  }

  function binding(request, room) {
    requireThat(request?.roomCode === room.roomCode && request.gameId === room.gameId
      && request.variant === room.variant && protocolOf(request) === roomProtocol(room), 'REQUEST_CONTEXT_MISMATCH', 403);
  }

  function liveSystemBinding(recorded, room) {
    binding(recorded?.request, room);
    requireThat(protocolOf(recorded.request) === SYSTEM_PROTOCOL
      && (!recorded.protocol || recorded.protocol === SYSTEM_PROTOCOL), 'FAIR_PROTOCOL_INVALID', 422);
    requireThat(!recorded.cancelled, 'DICE_REQUEST_CANCELLED', 409);
    requireThat(!recorded.consumed && room.pending?.request?.id === recorded.request.id
      && recorded.request.positionHash === room.serverPositionHash
      && room.status === 'joined' && room.state && !room.state.winner,
    'PROOF_NOT_OUTSTANDING', 409);
    const opening = recorded.request.label === 'opening';
    const individual=room.diceRollMode==='manual'&&Individual.uses(room.state)&&room.state.phase==='opening'
      &&recorded.request.label==='roll'&&Individual.canRoll(room.state,recorded.request.color);
    requireThat(individual || (opening ? room.state.phase === 'opening' && recorded.request.color === 'none'
      : recorded.request.label === 'roll' && room.state.phase === 'roll'
        && recorded.request.color === room.state.turn), 'REQUEST_CONTEXT_MISMATCH', 409);
    requireThat(opening ? room.actor.ownsHost : recorded.request.color === room.actor.actorColor
      || (room.actor.bot && room.actor.ownsHost), 'UNVALIDATED_ACTOR', 403);
  }

  async function completeSystemRequest(request) {
    if (jobs.has(request.id)) {
      requireThat(same(jobs.get(request.id).request, request), 'REQUEST_CONTEXT_MISMATCH', 409);
      return jobs.get(request.id).promise;
    }
    requireThat(!closed, 'SERVICE_STOPPING', 503);
    requireThat(jobs.size < maxJobs, 'SOURCE_BUSY', 503);
    const job = { request, promise: null };
    jobs.set(request.id, job);
    job.promise = (async () => {
      const recorded = await measure('getRequest', () => store.getRequest(request.id));
      requireThat(recorded?.request && same(recorded.request, request)
        && (!recorded.protocol || recorded.protocol === SYSTEM_PROTOCOL), 'REQUEST_CONTEXT_MISMATCH', 409);
      requireThat(!recorded.cancelled && !recorded.consumed, 'DICE_REQUEST_CANCELLED', 409);
      requireThat(typeof recorded.clientSeed === 'string' && HEX_32.test(recorded.clientSeed)
        && typeof recorded.privateSeed === 'string' && HEX_32.test(recorded.privateSeed), 'INVALID_CLIENT_SEED', 409);
      if (recorded.proof) {
        await measure('verifyProof', () => FairDice.verifyProof(recorded.proof, { publicKey, context: request }));
        requireThat(recorded.proof.commitReveal?.clientSeed === recorded.clientSeed,
          'FAIR_CLIENT_SEED_MISMATCH', 409);
        return recorded.proof;
      }
      // The database fixed both seeds before this function. No RNG, alternate
      // client seed, bot choice or source fallback is reachable on retries.
      const proof = await measure('deriveProof', () => FairDice.createSystemProof(
        FairDice.signReservation(request, signingKey), recorded.privateSeed, recorded.clientSeed));
      try { await measure('commitProof', () => store.commitProof(request.id, proof)); }
      catch (failure) {
        // A lost commit reply is recovered by reading the same ledger row;
        // failure to read/commit leaves this request pending, never rerolled.
        const recovered = await measure('getRequest', () => store.getRequest(request.id));
        if (!recovered?.proof) throw failure;
        requireThat(same(recovered.proof, proof) && !recovered.cancelled,
          'REQUEST_CONTEXT_MISMATCH', 409);
      }
      return proof;
    })().finally(() => jobs.delete(request.id));
    return job.promise;
  }

  async function reserve(body, headers, checkpoint) {
    exactFields(body, ['code', 'label', 'color']);
    const code = normalizeCode(body.code);
    const room = await getAuthorizedRoom(code, headers);
    if (checkpoint) requireThat(room.version === checkpoint.version && room.gameId === checkpoint.gameId
      && room.actor.bot && room.actor.ownsHost && room.state?.phase === 'roll' && room.state.turn === body.color,
      'STATE_VERSION_CONFLICT', 409);
    requireThat(!room.state?.history?.[0]?.matchTimeout, 'STATE_VERSION_CONFLICT', 409);
    requireThat(!room.state?.cube?.pending, 'CUBE_RESPONSE_REQUIRED', 409);
    if(Individual.uses(room.state))requireThat(room.diceRollMode==='manual'
      &&(room.state.phase!=='opening'||(body.label==='roll'&&Individual.canRoll(room.state,body.color))),
      'INVALID_ROLL_INTENT',409);
    if(Individual.uses(room.state)&&room.state.phase==='opening'&&room.pending&&!room.pending.consumed&&!room.pending.cancelled)
      requireThat(room.pending.request.color===body.color,'40001',409);
    requireThat(['opening', 'roll'].includes(body.label) && ['none', 'white', 'dark'].includes(body.color), 'INVALID_ROLL_INTENT', 400);
    const request = await measure('reserve', () => store.reserve(code, { label: body.label, color: body.color, positionHash: room.serverPositionHash }, headers));
    binding(request, room);
    if (checkpoint) requireThat(request.positionHash === room.serverPositionHash, 'STATE_VERSION_CONFLICT', 409);
    requireThat(request.label === body.label && request.color === body.color, 'REQUEST_CONTEXT_MISMATCH', 409);
    const signStart = performance.now();
    const receipt = FairDice.signReservation(request, signingKey);
    mark('signReceipt', signStart);
    if (protocolOf(request) === SYSTEM_PROTOCOL) {
      const recorded = await measure('getRequest', () => store.getRequest(request.id));
      requireThat(recorded?.request && same(recorded.request, request), 'REQUEST_CONTEXT_MISMATCH', 409);
      requireThat(recorded.clientSeed == null || typeof recorded.clientSeed === 'string'
        && HEX_32.test(recorded.clientSeed), 'INVALID_CLIENT_SEED', 503);
      // The accepted first client contribution may be public for reconnects;
      // the private server seed is deliberately absent until a ready proof.
      return { status: 202, body: { status: 'pending', ...receipt, receipt, clientSeed: recorded.clientSeed || null } };
    }
    startJob(request);
    return { status: 202, body: { status: 'pending', ...receipt, receipt } };
  }

  async function challenge(body, headers) {
    exactFields(body, ['code', 'requestId', 'requestHash', 'clientSeed']);
    requireThat(typeof body.clientSeed === 'string' && HEX_32.test(body.clientSeed), 'INVALID_CLIENT_SEED', 400);
    requireThat(typeof body.requestHash === 'string' && HEX_32.test(body.requestHash), 'INVALID_FIELDS', 400);
    const room = await getAuthorizedRoom(normalizeCode(body.code), headers);
    const id = normalizeId(body.requestId);
    const recorded = await measure('getRequest', () => store.getRequest(id));
    if(recorded?.consumed&&Individual.uses(room.state)
      &&Individual.sources(room.state).some(p=>p.request.id===id)){
      binding(recorded.request,room);
      requireThat(recorded.request.color===room.actor.actorColor||(room.actor.bot&&room.actor.ownsHost),'UNVALIDATED_ACTOR',403);
      requireThat(FairDice.systemRequestHash(recorded.request)===body.requestHash
        &&recorded.proof?.commitReveal?.clientSeed===body.clientSeed,'FAIR_CLIENT_SEED_MISMATCH',409);
      await measure('verifyProof', () => FairDice.verifyProof(recorded.proof,{publicKey,context:recorded.request}));
      return {status:200,body:{status:'ready',proof:recorded.proof}};
    }
    liveSystemBinding(recorded, room);
    requireThat(FairDice.systemRequestHash(recorded.request) === body.requestHash,
      'REQUEST_CONTEXT_MISMATCH', 409);
    requireThat(typeof store.acceptClientSeed === 'function', 'INVALID_STORE', 503);
    const accepted = await measure('acceptClientSeed', () => store.acceptClientSeed(id, body.clientSeed, headers));
    requireThat(accepted?.request && same(accepted.request, recorded.request)
      && !accepted.cancelled && !accepted.consumed, 'REQUEST_CONTEXT_MISMATCH', 409);
    // Compare against the persisted first seed even when another challenge won
    // the lock. Never silently substitute a new client seed after disclosure.
    requireThat(accepted.clientSeed === body.clientSeed, 'FAIR_CLIENT_SEED_MISMATCH', 409);
    const proof = await completeSystemRequest(recorded.request);
    requireThat(proof.commitReveal?.clientSeed === body.clientSeed, 'FAIR_CLIENT_SEED_MISMATCH', 409);
    if(Individual.uses(room.state)&&room.state.phase==='opening'){
      for(let attempt=0;attempt<3;attempt++){
        const current=await getAuthorizedRoom(room.roomCode,headers);
        binding(proof.request,current);
        if(Individual.sources(current.state).some(p=>p.request.id===id))break;
        const next=Individual.append(current.state,proof,individualRules);
        validateTransition(current.state,next,{actorColor:current.actor.actorColor,botOwner:current.actor.bot&&current.actor.ownsHost,
          fairDiceProtocol:roomProtocol(current),diceRollMode:current.diceRollMode,individualDie:true,issuedProof:proof});
        stampClock(current, next);
        try{await measure('commitIndividualOpeningDie', () => store.commitIndividualOpeningDie(current.roomCode,next,current.version,id,headers));break;}
        catch(error){if(attempt===2||error.code!=='40001')throw error;}
      }
    }
    return { status: 200, body: { status: 'ready', proof } };
  }

  async function result(body, headers) {
    exactFields(body, ['code', 'requestId']);
    const room = await getAuthorizedRoom(normalizeCode(body.code), headers);
    const id = normalizeId(body.requestId);
    const recorded = await measure('getRequest', () => store.getRequest(id));
    binding(recorded?.request, room);
    requireThat(!recorded.cancelled, 'DICE_REQUEST_CANCELLED', 409);
    if (recorded.proof) {
      await measure('verifyProof', () => FairDice.verifyProof(recorded.proof, { publicKey, context: recorded.request }));
      return { status: 200, body: { status: 'ready', proof: recorded.proof } };
    }
    requireThat(!recorded.consumed, 'DICE_REQUEST_INVALID', 409);
    if (protocolOf(recorded.request) === SYSTEM_PROTOCOL) {
      if (recorded.clientSeed) {
        liveSystemBinding(recorded, room);
        return { status: 200, body: { status: 'ready', proof: await completeSystemRequest(recorded.request) } };
      }
    } else startJob(recorded.request);
    return { status: 202, body: { status: 'pending', requestId: id } };
  }

  async function resumeManualOpening(body,headers){
    exactFields(body,['code']);
    const code=normalizeCode(body.code);
    for(let attempt=0;attempt<3;attempt++){
      const room=await getAuthorizedRoom(code,headers),s=room.state;
      if(!room.actor.ownsHost||room.diceRollMode!=='manual'||roomProtocol(room)!==FairDice.SYSTEM_PROTOCOL
        ||s?.phase!=='opening'||s.openingDiceMode!=='opening-dice-v1'
        ||s.individualOpening!==undefined||s.individualDice!==undefined||s.history?.length!==0||room.pending){
        return {status:200,body:{ok:true,upgraded:false,state:s,version:room.version}};
      }
      try{return {status:200,body:await store.resumeManualOpening(code,room.version,headers)};}
      catch(error){if(error.code!=='40001'||attempt===2)throw error;}
    }
  }

  async function state(body, headers) {
    const delta = Object.hasOwn(body, 'historyBase');
    const prepare = body.reserveRoll === true;
    exactFields(body, ['code', 'state', 'version', ...(delta ? ['historyBase'] : []), ...(prepare ? ['reserveRoll'] : [])]);
    const code = normalizeCode(body.code);
    const room = await getAuthorizedRoom(code, headers);
    requireThat(Number.isSafeInteger(body.version) && body.version >= 0, 'STATE_VERSION_CONFLICT', 409);
    const previous = room.state;
    let next = body.state;
    requireThat(next && typeof next === 'object' && !Array.isArray(next), 'INVALID_STATE', 422);
    // Normalize before comparing retries, because an acknowledgement can
    // arrive late and only the server knows the actual committed clock.
    if (room.matchClockSeconds && previous?.matchClock) next.matchClock = previous.matchClock;
    else delete next.matchClock;
    normalizeCappedFinish(previous, next);
    const botJournal = roomProtocol(room) === SYSTEM_PROTOCOL && room.actor.bot && room.actor.ownsHost
      && room.status === 'joined' && next?.mode === 'bot' && next.phase !== 'over';
    if (prepare) requireThat(botJournal && next.phase === 'roll' && !next.winner && !next.cube?.pending
      && ['white', 'dark'].includes(next.turn), 'INVALID_ROLL_INTENT', 422);
    const retry = roomProtocol(room) === SYSTEM_PROTOCOL && room.status === 'joined'
      && previous && room.version === body.version + 1;
    // The client may ask to reserve in the same round trip. Read back the
    // committed version and apply normal authorization/SQL locking. No client
    // seed exists at this point. A retry resolves the same pending receipt.
    async function acknowledge(result, flags) {
      const ack = compactStateAck(room, result, flags, next);
      if (prepare && !ack.deferred) {
        const { body: reserved } = await reserve({ code, label: 'roll', color: next.turn }, headers, ack);
        ack.prepared = { receipt: reserved.receipt, clientSeed: reserved.clientSeed };
      }
      return { status: 200, body: ack };
    }
    if (delta) {
      // Only the confirmed suffix may be omitted. Rebuild the same full
      // journal before checking the transition, issued proof and SQL version.
      const base = body.historyBase;
      requireThat(botJournal && previous?.mode === 'bot' && previous.phase !== 'over'
        && Array.isArray(previous.history) && Array.isArray(next.history), 'INVALID_STATE', 422);
      requireThat(base && typeof base === 'object' && !Array.isArray(base), 'INVALID_FIELDS', 400);
      exactFields(base, ['gameId', 'length']);
      const prefix = retry ? next.history.length : 0;
      requireThat((body.version === room.version || retry) && base.gameId === room.gameId
        && Number.isSafeInteger(base.length) && base.length > 0
        && previous.history.length === base.length + prefix, 'STATE_VERSION_CONFLICT', 409);
      next = { ...next, history: next.history.concat(previous.history.slice(prefix)) };
      requireThat(Buffer.byteLength(JSON.stringify({ code, state: next, version: body.version })) <= bodyLimit,
        'BODY_TOO_LARGE', 413);
    }
    // The original write may have committed just before its response was lost.
    // Only the exact stored state at the immediately following version qualifies.
    if (retry && same(previous, next)) {
      return acknowledge({}, botJournal ? { unchanged: true, historyDelta: true } : { unchanged: true });
    }
    const options = { actorColor: room.actor.actorColor, botOwner: room.actor.bot && room.actor.ownsHost,
      fairDiceProtocol: roomProtocol(room),diceRollMode:room.diceRollMode, doublingCube: room.doublingCube, matchTarget: room.matchTarget };
    if (previous == null) requireThat(room.actor.ownsHost, 'UNVALIDATED_ACTOR', 403);
    if (previous?.phase === 'over' && next?.phase === 'over') {
      validateTransition(previous, next, options);
      if (same(positionOf(previous), positionOf(next)) && previous.finishedAt === next.finishedAt) {
        // Final archive/publish retries are idempotent even if a harmless UI
        // marker or running clock differs, or the first reply was lost.
        return { status: 200, body: compactStateAck(room, {}, { unchanged: true }) };
      }
    }
    requireThat(body.version === room.version, 'STATE_VERSION_CONFLICT', 409);
    if (previous?.phase === 'over' && next?.phase === 'opening') {
      validateNewGame(previous, next, { ...options, resetMatch: previous.matchScore.target > 0 && !Cube.betweenGames(previous) });
      stampClock(room, next);
      const committed = await measure('resetFairGame', () => store.resetFairGame(code, next, room.version, headers));
      return { status: 200, body: compactStateAck(room, committed, {}, next) };
    }
    const oldIds = new Set((previous?.history || []).map(event => event?.fairDiceProof?.request?.id).filter(Boolean));
    const addedProofs = (Array.isArray(next?.history) ? next.history : [])
      .map(event => event?.fairDiceProof).filter(proof => proof && !oldIds.has(proof.request?.id));
    requireThat(addedProofs.length <= 1, 'TOO_MANY_DICE_REQUESTS', 422);
    let issuedProof;
    if (addedProofs.length) {
      const recorded = await measure('getRequest', () => store.getRequest(normalizeId(addedProofs[0].request?.id)));
      binding(recorded?.request, room);
      requireThat(recorded.proof && !recorded.cancelled && !recorded.consumed
        && recorded.request.positionHash === room.serverPositionHash
        && same(recorded.proof, addedProofs[0]), 'PROOF_NOT_OUTSTANDING', 409);
      await measure('verifyProof', () => FairDice.verifyProof(recorded.proof, { publicKey, context: recorded.request }));
      issuedProof = recorded.proof;
      const trace = timing.getStore();
      if (trace) Object.assign(trace, { requestId: recorded.request.id,
        nonce: recorded.request.nonce, color: recorded.request.color });
    }
    const pending = Boolean(room.pending && !room.pending.cancelled && !room.pending.consumed);
    const concession = ownConcession(previous, next, options.actorColor);
    const validateStart = performance.now();
    validateTransition(previous, next, {
      ...options, allowInitial: previous == null, issuedProof,
      serverPositionHash: issuedProof ? room.serverPositionHash : undefined,
      pending: pending && !issuedProof && !concession,
    });
    mark('validateState', validateStart);
    if (pending && !issuedProof && !concession) {
      return { status: 200, body: compactStateAck(room, {}, { deferred: true }) };
    }
    if (next.winner && room.matchTarget > 0) Cube.recordScore(next);
    stampClock(room, next);
    const committed = await measure('commitState', () => store.commitState(code, next, room.version, headers));
    return acknowledge(committed, botJournal ? { historyDelta: true } : {});
  }

  async function cubeAction(body, headers) {
    exactFields(body, ['code', 'action', 'startedAt', 'value', 'by']);
    const code = normalizeCode(body.code);
    requireThat(['offer', 'take', 'drop'].includes(body.action) && Number.isSafeInteger(body.startedAt)
      && body.startedAt > 0 && [1,2,4,8,16,32].includes(body.value)
      && ['white','dark'].includes(body.by), 'INVALID_CUBE_ACTION', 422);
    for (let attempt = 0; attempt < 4; attempt++) {
      const room = await getAuthorizedRoom(code, headers), previous = room.state;
      requireThat(!room.actor.bot && previous?.mode === 'remote' && Cube.uses(previous)
        && previous.startedAt === body.startedAt, 'CUBE_UNAVAILABLE', 409);
      const color = room.actor.actorColor, c = previous.cube;
      requireThat(body.action === 'offer' ? body.by === color : body.by !== color, 'UNVALIDATED_ACTOR', 403);
      const unchanged = body.action === 'offer' ? c.pending?.by === color && c.value === body.value
        : body.action === 'take' ? c.value === body.value * 2 && c.owner === color
          : previous.winner === body.by && previous.history?.[0]?.cubeAction === 'drop'
            && previous.history[0].color === color && c.value === body.value;
      if (unchanged) return { status: 200, body: { ...compactStateAck(room), state: previous } };
      requireThat(room.status === 'joined' && !previous.winner && c.value === body.value
        && (body.action === 'offer' || c.pending?.by === body.by), 'CUBE_UNAVAILABLE', 409);
      // The signed roll remains bound to its original position. Its ordinary
      // commit finishes first; never cancel or replace it for a cube action.
      if (room.pending && !room.pending.cancelled && !room.pending.consumed) {
        return { status: 202, body: { pending: true } };
      }
      const next = JSON.parse(JSON.stringify(previous));
      try { Cube.apply(next, body.action, color, new Date(room.serverNowMs).toISOString()); }
      catch { throw error('CUBE_UNAVAILABLE', 409); }
      if (next.winner) {
        next.finishedAt = room.serverNowMs;
        Cube.recordScore(next);
      }
      validateTransition(previous, next, { actorColor: color, doublingCube: true,
        diceRollMode: room.diceRollMode, matchTarget: room.matchTarget });
      stampClock(room, next);
      try {
        const saved = await store.commitState(code, next, room.version, headers);
        return { status: 200, body: { ...compactStateAck(room, saved, {}, next), state: next } };
      } catch (failure) {
        if (!['40001', '55000'].includes(failure.code) || attempt === 3) throw failure;
      }
    }
  }

  async function leave(body, headers) {
    const scoped = body.scope !== undefined;
    exactFields(body, scoped ? ['code', 'scope', 'startedAt'] : ['code']);
    if (scoped) requireThat(['game', 'match'].includes(body.scope)
      && Number.isSafeInteger(body.startedAt) && body.startedAt > 0, 'INVALID_FIELDS', 400);
    const code = normalizeCode(body.code);
    const room = await getAuthorizedRoom(code, headers);
    if (scoped) requireThat(room.matchTarget > 0 && room.state?.startedAt === body.startedAt,
      'STATE_VERSION_CONFLICT', 409);
    if (room.status === 'over' || room.status === 'closed' || room.state?.phase === 'over') {
      return { status: 200, body: { ok: true, removed: true, unchanged: true, state: room.state, version: room.version } };
    }
    if (room.status === 'waiting') {
      requireThat(room.actor.ownsHost && typeof store.closeFairWaitingRoom === 'function', 'UNVALIDATED_ACTOR', 403);
      return { status: 200, body: await store.closeFairWaitingRoom(code, headers) };
    }
    requireThat(room.status === 'joined' && room.state && Number.isSafeInteger(room.serverNowMs)
      && room.serverNowMs > 0, 'FAIR_ROOM_REQUIRED', 422);
    const next = JSON.parse(JSON.stringify(room.state));
    const loser = room.actor.actorColor;
    const winner = loser === 'white' ? 'dark' : 'white';
    const at = new Date(room.serverNowMs).toISOString();
    next.resultType = body.scope === 'game' ? Cube.resignationType(room.state, loser, individualRules) : null;
    next.dice = [];
    next.rolled = [];
    next.winner = winner;
    next.phase = 'over';
    if (next.cube) next.cube.pending = null;
    next.finishedAt = room.serverNowMs;
    const outcome = scoped ? { resign: true, [body.scope === 'game' ? 'gameResign' : 'matchResign']: true }
      : { leave: true, ...(room.matchTarget > 0 ? { matchForfeit: true } : {}) };
    next.history.unshift({ ...outcome, color: loser, winnerColor: winner, at });
    Cube.recordScore(next);
    stampClock(room, next);
    // This endpoint constructs only the authenticated actor's concession. Its
    // terminal commit cancels any future request but retains the old evidence.
    validateTransition(room.state, next, { actorColor: loser, botOwner: room.actor.bot && room.actor.ownsHost,
      matchTarget: room.matchTarget });
    return { status: 200, body: { ...await store.commitState(code, next, room.version, headers), removed: !scoped } };
  }

  function publicPresence(room) {
    const actorColor = room.actor.actorColor;
    const opponentColor = actorColor === 'white' ? 'dark' : 'white';
    const at = room.serverNowMs;
    const player = room.presence?.[opponentColor];
    const seen = Number.isSafeInteger(player?.lastSeen) && player.lastSeen > 0 ? player.lastSeen : 0;
    const joinedAt = Date.parse(room.joinedAt || '');
    const lastSeen = Math.max(seen, Number.isFinite(joinedAt) ? joinedAt : 0);
    const disconnectedAt = !room.actor.bot && lastSeen && at > lastSeen + PRESENCE_STALE_MS
      ? lastSeen + PRESENCE_STALE_MS : null;
    const deadlineAt = disconnectedAt ? disconnectedAt + NETWORK_GRACE_MS : null;
    return { now: at, staleMs: PRESENCE_STALE_MS, graceMs: NETWORK_GRACE_MS, viewerColor: actorColor,
      opponent: { color: opponentColor, name: player?.name || '',
        online: room.actor.bot || Boolean(lastSeen && !disconnectedAt), disconnected: Boolean(disconnectedAt),
        disconnectedAt, deadlineAt, remainingMs: deadlineAt ? Math.max(0, deadlineAt - at) : NETWORK_GRACE_MS },
      networkLoss: room.state?.networkLoss || null, gameVersion: room.version };
  }

  async function presence(body, headers) {
    exactFields(body, ['code']);
    const code = normalizeCode(body.code);
    await getAuthorizedRoom(code, headers, false);
    let touched = await store.touchPresence(code, headers);
    requireThat(touched?.roomCode === code && touched.fairDiceRequired === true
      && Number.isSafeInteger(touched.serverNowMs) && touched.serverNowMs > 0,
    'FAIR_ROOM_REQUIRED', 422);
    // Both seats (including the human controlling a bot game) may report a
    // suspected expiry. Only the server snapshot decides which seat timed out.
    try { touched = await settleClock(touched, headers); }
    catch (failure) {
      if (failure.code !== '40001') throw failure;
      touched = await getAuthorizedRoom(code, headers);
    }
    const report = publicPresence(touched);
    if (!touched.actor.bot && touched.status === 'joined' && touched.state && !touched.state.winner
      && report.opponent.deadlineAt && touched.serverNowMs >= report.opponent.deadlineAt) {
      const next = JSON.parse(JSON.stringify(touched.state));
      const loser = report.opponent.color;
      const winner = touched.actor.actorColor;
      const at = new Date(touched.serverNowMs).toISOString();
      next.dice = [];
      next.rolled = [];
      next.winner = winner;
      next.resultType = null;
      next.phase = 'over';
      if (next.cube) next.cube.pending = null;
      next.finishedAt = touched.serverNowMs;
      next.networkLoss = { loserColor: loser, winnerColor: winner, message: 'Соединение потеряно', at };
      next.history.unshift({ networkLoss: true, color: loser, winnerColor: winner, message: 'Соединение потеряно', at,
        ...(touched.matchTarget > 0 ? { matchForfeit: true } : {}) });
      Cube.recordScore(next);
      stampClock(touched, next);
      validateTransition(touched.state, next, { actorColor: winner, allowNetworkLoss: true, matchTarget: touched.matchTarget });
      try {
        // The SQL capability rechecks current server-timed lastSeen under its
        // room lock. A reconnect between heartbeat and commit wins that race.
        const committed = await store.commitState(code, next, touched.version, headers);
        touched = { ...touched, state: committed.state, version: committed.version, status: 'over', pending: null };
      } catch (failure) {
        if (!['40001', '42501'].includes(failure?.code)) throw failure;
        touched = await getAuthorizedRoom(code, headers);
      }
    }
    return { status: 200, body: { ok: true, presence: publicPresence(touched), state: touched.state,
      serverNowMs: touched.serverNowMs, version: touched.version } };
  }

  function cors(request, response) {
    response.setHeader('vary', 'Origin');
    const origin = request.headers.origin;
    requireThat(origin === undefined || (typeof origin === 'string' && origins.has(origin)), 'ORIGIN_NOT_ALLOWED', 403);
    if (origin !== undefined) response.setHeader('access-control-allow-origin', origin);
    response.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
    response.setHeader('access-control-allow-headers', 'Authorization, Content-Type, X-Guest-Id, X-Guest-Proof');
    response.setHeader('access-control-max-age', '600');
  }

  function send(response, status, body) {
    const trace = timing.getStore();
    if (trace) {
      const proof = body?.prepared?.receipt?.request || body?.receipt?.request || body?.proof?.request;
      if (proof) Object.assign(trace, { requestId: proof.id, nonce: proof.nonce, color: proof.color });
      trace.status = status;
      mark('total', trace.start);
      response.setHeader('access-control-expose-headers', 'Server-Timing');
      response.setHeader('server-timing', trace.steps.map(step => step.name + ';dur=' + step.ms).join(', '));
    }
    response.statusCode = status;
    response.setHeader('content-type', 'application/json; charset=utf-8');
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    if (status === 202) response.setHeader('retry-after', '1');
    response.end(body === undefined ? '' : JSON.stringify(body));
  }

  async function handler(request, response) {
    const route = request.url.slice(PREFIX.length + 1);
    if (request.method !== 'POST' || !['state', 'reserve', 'challenge', 'result'].includes(route)) {
      return dispatch(request, response);
    }
    const trace = { at: new Date().toISOString(), route, start: performance.now(), steps: [] };
    try { await timing.run(trace, () => dispatch(request, response)); }
    finally {
      // Only include authenticated room metadata, no headers, bodies, seeds or board.
      if (trace.code && onTiming) {
        const { start, ...entry } = trace;
        try { onTiming(entry); } catch { /* Diagnostics cannot affect a roll. */ }
      }
    }
  }

  async function dispatch(request, response) {
    let admitted = false;
    try {
      requireThat(!closed, 'SERVICE_STOPPING', 503);
      cors(request, response);
      requireThat(request.url.startsWith(PREFIX + '/') && !request.url.includes('?'), 'NOT_FOUND', 404);
      if (request.method === 'OPTIONS') {
        requireThat(request.headers['access-control-request-method'] === 'POST', 'METHOD_NOT_ALLOWED', 405);
        const requested = (request.headers['access-control-request-headers'] || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
        requireThat(requested.every(name => AUTH_HEADERS.includes(name) || name === 'content-type'), 'INVALID_CORS_HEADERS', 403);
        send(response, 204);
        return;
      }
      if (request.method === 'GET' && request.url === PREFIX + '/health') {
        send(response, 200, { ok: true, protocol: FairDice.PROTOCOL, supportedProtocols: SUPPORTED_PROTOCOLS,
          chainHash: FairDice.CHAIN.hash, publicKey, pendingJobs: jobs.size });
        return;
      }
      requireThat(request.method === 'POST', 'METHOD_NOT_ALLOWED', 405);
      const routes = { [PREFIX + '/reserve']: reserve, [PREFIX + '/challenge']: challenge,
        [PREFIX + '/result']: result, [PREFIX + '/state']: state,
        [PREFIX + '/leave']: leave, [PREFIX + '/cube']: cubeAction };
      if(typeof store.resumeManualOpening==='function')routes[PREFIX+'/opening-mode']=resumeManualOpening;
      if (typeof store.touchPresence === 'function') routes[PREFIX + '/presence'] = presence;
      const operation = routes[request.url];
      requireThat(operation, 'NOT_FOUND', 404);
      const headers = credentialHeaders(request);
      checkRate(request, headers);
      requireThat(inFlight < maxRequests, 'SOURCE_BUSY', 503);
      inFlight += 1;
      admitted = true;
      const body = await measure('readBody', () => readBody(request, bodyLimit));
      const reply = await operation(body, headers);
      send(response, reply.status, reply.body);
    } catch (failure) {
      // No exception text is returned or logged: SQL, fetch and file errors can
      // contain private credentials. Stable codes give the client retry policy.
      const knownInternalCode = typeof failure?.code === 'string' &&
        (/^fair_[a-z_]{1,50}$/.test(failure.code) || /^FAIR_[A-Z_]{1,50}$/.test(failure.code));
      const code = SAFE_CODES.has(failure?.code) || knownInternalCode ? failure.code : 'FAIR_DICE_UNAVAILABLE';
      const status = Number.isInteger(failure?.status) && failure.status >= 400 && failure.status <= 599
        ? failure.status : code.startsWith('fair_') || code.startsWith('FAIR_') ? 422 : 503;
      if (!response.writableEnded && !response.destroyed) send(response, status, { error: code, code,
        message: 'Не удалось подтвердить бросок. Повторная попытка использует тот же запрос.' });
      request.resume?.();
    } finally {
      if (admitted) inFlight -= 1;
    }
  }

  async function resumePending() {
    if (typeof store.listPending !== 'function' || closed) return 0;
    const pending = await store.listPending();
    let started = 0;
    for (const item of pending) {
      if (!item.cancelled && !item.consumed && !item.proof) {
        const request = item.request || item;
        if (protocolOf(request) === SYSTEM_PROTOCOL) {
          // The initial reservation must remain unrevealed until a client
          // challenge is durable. Startup only resumes an already-fixed seed.
          const recorded = item.clientSeed ? item : await store.getRequest(request.id);
          if (!recorded.clientSeed) continue;
          void completeSystemRequest(request).catch(() => {});
        } else startJob(request);
        started += 1;
      }
    }
    return started;
  }

  async function close() {
    closed = true;
    controller.abort();
    await Promise.allSettled([...jobs.values()].map(job => job.promise));
    limits.clear();
  }

  return { handler, publicKey, resumePending, close,
    waitForIdle: () => Promise.allSettled([...jobs.values()].map(job => job.promise)),
    get pendingJobs() { return jobs.size; } };
}

module.exports = { createFairDiceService, RELAYS };
