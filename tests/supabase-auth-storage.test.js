const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');

const ROOT = path.join(__dirname, '..');

function quotaStorage(initial = {}, limit = 900) {
  const values = new Map(Object.entries(initial));
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] || null; },
    getItem(key) { return values.get(key) || null; },
    removeItem(key) { values.delete(key); },
    setItem(key, value) {
      const next = new Map(values);
      next.set(key, String(value));
      const size = [...next.entries()].reduce((sum, [name, item]) => sum + name.length + item.length, 0);
      if (size > limit) throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
      values.set(key, String(value));
    },
  };
}

async function loadClient(storage, {
  fetchImpl = globalThis.fetch,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
  env = {},
  adminDocument = false,
} = {}) {
  let clientOptions = null;
  const context = {
    window: {
      NARDU_ENV: { supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'anon', ...env },
      supabase: {
        createClient(url, key, options) {
          clientOptions = options;
          return { url, key, options };
        },
      },
    },
    document: { querySelector(selector) { return adminDocument && selector === '#admin-app' ? {} : null; }, createElement() { return {}; }, head: { appendChild() {} } },
    localStorage: storage,
    console,
    Set,
    URL,
    AbortController,
    fetch: fetchImpl,
    setTimeout: setTimeoutImpl,
    clearTimeout: clearTimeoutImpl,
  };
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'supabase-client.js'), 'utf8'), context, { filename: 'supabase-client.js' });
  await context.window.NarduSupabase.client();
  return { storage: clientOptions.auth.storage, options: clientOptions, api: context.window.NarduSupabase };
}

test('only the admin document uses the configured HTTPS alias and preserves the portal token key', async () => {
  const env = { adminApiUrl: 'https://api.dual-stack.example.test' };
  const admin = await loadClient(quotaStorage(), { env, adminDocument: true });
  assert.equal(admin.api.config().url, env.adminApiUrl);
  assert.equal(admin.options.auth.storageKey, 'sb-example-auth-token');
  const player = await loadClient(quotaStorage(), { env });
  assert.equal(player.api.config().url, 'https://example.supabase.co');
  assert.equal(player.options.auth.storageKey, undefined);
});

test('an invalid or plaintext admin alias cannot redirect credentials away from the normal portal', async () => {
  for (const adminApiUrl of ['http://example.test', 'https://user:password@example.test',
    'https://example.test/some/path', 'https://example.test/?query=1', 'not-a-url']) {
    const result = await loadClient(quotaStorage(), { env: { adminApiUrl }, adminDocument: true });
    assert.equal(result.api.config().url, 'https://example.supabase.co');
    assert.equal(result.options.auth.storageKey, undefined);
  }
});

const portal = 'https://api.201-51-7-193.sslip.io';
const dual = 'https://api.201-51-7-193.2a03-6f00-a--ae1e.sslip.io';
const production = {
  supabaseUrl: portal, fairDiceUrl: portal + '/fair-dice/v1',
  fairDicePublicKey: 'e644c8245a4aa58f0de567a0dca8a5e1c77e816968b375110aafa7562f088322',
  adminApiUrl: 'https://admin.example.test',
};
const healthy = key => ({ ok: true, json: async () => ({ ok: true, publicKey: key }) });

test('pinned production route warms a credential-free connection and keeps guest and session identity', async () => {
  const guestId = 'guest:sha256:' + 'b'.repeat(64), proof = 'gproof:' + 'a'.repeat(64);
  const storage = quotaStorage({
    'narduh-user': JSON.stringify({ guest: true, id: guestId }),
    'narduh-guest-credential-v1': JSON.stringify({ version: 1, guestId, proof }),
    'sb-api-auth-token': 'preserved',
  });
  const requests = [];
  const client = await loadClient(storage, { env: production, fetchImpl: async (url, init) => {
    requests.push({ url, init });
    return healthy(production.fairDicePublicKey);
  } });
  assert.equal((await client.api.client()).url, dual);
  assert.equal(client.api.config().url, dual);
  assert.equal(client.storage.getItem(client.options.auth.storageKey), 'preserved');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, dual + '/fair-dice/v1/health');
  assert.equal(requests[0].init.credentials, 'omit');
  assert.equal(requests[0].init.redirect, 'error');
  assert.equal(requests[0].init.headers, undefined);
  const rpc = dual + '/rest/v1/rpc/create_room';
  await client.options.global.fetch(rpc, { method: 'POST' });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, rpc);
  assert.equal(requests[1].init.headers['X-Guest-Proof'], proof);
  assert.match(requests[1].init.headers['X-Client-Info'], /nardu-fair-dice/);
});

test('unverified or unreachable dual-stack route falls back without sending credentials', async () => {
  for (const reason of ['network','key','invalid']) {
    const calls = [];
    const client = await loadClient(quotaStorage(), { env: production, fetchImpl: async (url, init) => {
      calls.push([url,init.headers]);
      if (url.startsWith(portal)) return healthy(production.fairDicePublicKey);
      if (reason === 'network') throw new TypeError('offline');
      if (reason === 'invalid') return { ok: false };
      return healthy('different key');
    } });
    assert.equal(client.api.config().url, portal);
    assert.deepEqual(calls, [dual,portal].map(base => [base + '/fair-dice/v1/health', undefined]));
  }
});

test('route deadline and first healthy response abort outstanding probes and clear timers', async () => {
  for (const winner of [portal, dual, null]) {
    const timers = new Map(), probes = new Map();
    const pending = loadClient(quotaStorage(), { env: production,
      setTimeoutImpl(fn, ms) { timers.set(ms, fn); return ms; },
      clearTimeoutImpl(ms) { timers.delete(ms); },
      fetchImpl: (url, init) => new Promise(resolve => probes.set(new URL(url).origin, { resolve, signal: init.signal })),
    });
    assert.equal(probes.size, 1);
    timers.get(350)();
    assert.equal(probes.size, 2);
    if (winner) probes.get(winner).resolve(healthy(production.fairDicePublicKey));
    else timers.get(2200)();
    const client = await pending;
    assert.equal(timers.size, 0);
    assert.ok([...probes.values()].every(p => p.signal.aborted));
    assert.equal(client.api.config().url, winner || portal);
  }
});

test('custom deployments and admin pages never participate in player route selection', async () => {
  for (const diff of [{supabaseUrl: 'https://another.test'}, {fairDicePublicKey: 'other'}, {fairDiceUrl: 'https://other.test'}, null]) {
    let attempts = 0;
    const {api} = await loadClient(quotaStorage(), {env: {...production, ...diff}, adminDocument: !diff,
      fetchImpl: async () => { attempts++; return healthy(production.fairDicePublicKey); }});
    assert.equal(attempts, 0);
    assert.equal(api.config().url, diff ? diff.supabaseUrl || portal : production.adminApiUrl);
  }
});

test('Supabase auth token storage evicts reproducible game caches before losing a session', async () => {
  const storage = quotaStorage({
    'narduh-long-bot-server-experience-v15': 'x'.repeat(620),
    'narduh-long-bot-server-experience-v14': 'x'.repeat(620),
    'narduh-long-bot-server-experience-v13': 'x'.repeat(620),
    'narduh-long-bot-server-experience-v12': 'x'.repeat(620),
    'narduh-long-bot-server-experience-v11': 'x'.repeat(620),
    'narduh-long-bot-server-experience-v8': 'x'.repeat(620),
    'narduh-long-bot-server-experience-v7': 'x'.repeat(620),
    'narduh-short-bot-server-experience-v5': 'x'.repeat(620),
    'narduh-short-bot-server-experience-v6': 'x'.repeat(620),
    'narduh-short-bot-experience-v4': 'x'.repeat(620),
    'narduh-long-bot-experience-v8': 'current-memory',
    'narduh-long-bot-experience-v7': 'stale-memory',
    'narduh-long-bot-experience-v6': 'stale-memory',
    'narduh-long-bot-experience-v5': 'stale-memory',
    'narduh-long-bot-experience-v4': 'stale-memory',
    'narduh-long-bot-experience-v3': 'current-memory',
    'narduh-long-bot-experience-v2': 'stale-memory',
    'narduh-long-bot-experience-v1': 'legacy-memory',
    'narduh-user': JSON.stringify({ id: 'user-1', name: 'warlord', history: [] }),
    'sb-other-auth-token': 'active-session',
  });
  const client = await loadClient(storage);

  assert.doesNotThrow(() => client.storage.setItem('sb-project-auth-token', 'token'.repeat(40)));
  assert.equal(storage.getItem('narduh-long-bot-server-experience-v15'), null);
  assert.equal(storage.getItem('narduh-long-bot-server-experience-v14'), null);
  assert.equal(storage.getItem('narduh-long-bot-server-experience-v13'), null);
  assert.equal(storage.getItem('narduh-long-bot-server-experience-v12'), null);
  assert.equal(storage.getItem('narduh-long-bot-server-experience-v11'), null);
  assert.equal(storage.getItem('narduh-long-bot-server-experience-v8'), null);
  assert.equal(storage.getItem('narduh-long-bot-server-experience-v7'), null);
  assert.equal(storage.getItem('narduh-short-bot-server-experience-v5'), null);
  assert.equal(storage.getItem('narduh-short-bot-server-experience-v6'), null);
  assert.equal(storage.getItem('narduh-short-bot-experience-v4'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v8'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v7'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v6'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v5'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v4'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v3'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v2'), null);
  assert.equal(storage.getItem('narduh-long-bot-experience-v1'), null);
  assert.equal(storage.getItem('sb-project-auth-token'), 'token'.repeat(40));
  assert.equal(storage.getItem('sb-other-auth-token'), 'active-session');
  assert.match(storage.getItem('narduh-user'), /warlord/);
});

test('Supabase REST mutations carry the guest id and its private proof', async () => {
  const guestProof = `gproof:${'21'.repeat(32)}`;
  const guestId = `guest:sha256:${createHash('sha256')
    .update(`nardu/guest/v1:${guestProof}`)
    .digest('hex')}`;
  const storage = quotaStorage({
    'narduh-user': JSON.stringify({ id: guestId, name: 'Guest4321', guest: true }),
    'narduh-guest-credential-v1': JSON.stringify({ version: 1, guestId, proof: guestProof }),
  }, 3000);
  const requests = [];
  const client = await loadClient(storage, {
    fetchImpl: async (input, init) => {
      requests.push({ input: String(input), init });
      return { ok: true };
    },
  });

  await client.options.global.fetch('https://example.supabase.co/rest/v1/rooms');
  await client.options.global.fetch('https://example.supabase.co/auth/v1/user');
  const restHeaders = requests[0].init.headers;
  const header = name => typeof restHeaders?.get === 'function'
    ? restHeaders.get(name)
    : restHeaders?.[name];
  assert.equal(header('X-Guest-Id'), guestId);
  assert.equal(header('X-Guest-Proof'), guestProof);
  const authHeaders = requests[1].init.headers || {};
  assert.equal(typeof authHeaders?.get === 'function' ? authHeaders.get('X-Guest-Proof') : authHeaders['X-Guest-Proof'], undefined);
});

test('Supabase transport aborts a stalled request at its deadline', async () => {
  const timers = new Map();
  let nextTimerId = 0;
  let fetchCalls = 0;
  let forwardedSignal = null;
  const client = await loadClient(quotaStorage(), {
    fetchImpl: async (_input, init) => {
      fetchCalls += 1;
      forwardedSignal = init.signal;
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      });
    },
    setTimeoutImpl(handler, delay) {
      const id = ++nextTimerId;
      timers.set(id, { handler, delay });
      return id;
    },
    clearTimeoutImpl(id) {
      timers.delete(id);
    },
  });

  const pending = client.options.global.fetch('https://example.supabase.co/rest/v1/profiles');
  assert.equal(timers.size, 1);
  const [{ handler, delay }] = timers.values();
  assert.equal(delay, 6000);
  handler();

  await assert.rejects(pending, error => {
    assert.equal(error.name, 'TimeoutError');
    assert.equal(error.code, 'SUPABASE_FETCH_TIMEOUT');
    return true;
  });
  assert.equal(forwardedSignal.aborted, true);
  assert.equal(fetchCalls, 1, 'the shared transport must never retry a request');
  assert.equal(timers.size, 0);
});

test('saved bot rating selectors use the bounded authenticated transport without automatic retry', async () => {
  const timers = new Map();
  const requests = [];
  const client = await loadClient(quotaStorage(), {
    fetchImpl: async (input, init) => {
      requests.push({ input, init });
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {
          name: 'AbortError',
        })), { once: true });
      });
    },
    setTimeoutImpl(handler, delay) { timers.set(1, { handler, delay }); return 1; },
    clearTimeoutImpl(id) { timers.delete(id); },
  });
  const body = JSON.stringify({ p_room_code: 'TEST-RATE', p_result_key: '1794750000000:white:normal' });
  const pending = client.options.global.fetch('https://example.supabase.co/rest/v1/rpc/record_saved_bot_rating', {
    method: 'POST', headers: { Authorization: 'Bearer test-session' }, body,
  });
  assert.equal(timers.size, 1);
  const [{ handler, delay }] = timers.values();
  assert.equal(delay, 6000);
  assert.equal(requests[0].init.headers.Authorization, 'Bearer test-session');
  assert.equal(requests[0].init.body, body);
  handler();

  await assert.rejects(pending, error => error.name === 'TimeoutError' && error.code === 'SUPABASE_FETCH_TIMEOUT');
  assert.equal(requests[0].init.signal.aborted, true);
  assert.equal(requests.length, 1);
  assert.equal(timers.size, 0);
});

test('Supabase transport keeps its deadline through a stalled response body', async () => {
  const timers = new Map();
  let nextTimerId = 0;
  let bodySignal = null;
  const client = await loadClient(quotaStorage(), {
    fetchImpl: async (_input, init) => ({
      ok: true,
      clone() {
        bodySignal = init.signal;
        return {
          arrayBuffer() {
            return new Promise((_, reject) => {
              init.signal.addEventListener('abort', () => {
                const error = new Error('body aborted');
                error.name = 'AbortError';
                reject(error);
              }, { once: true });
            });
          },
        };
      },
    }),
    setTimeoutImpl(handler, delay) {
      const id = ++nextTimerId;
      timers.set(id, { handler, delay });
      return id;
    },
    clearTimeoutImpl(id) {
      timers.delete(id);
    },
  });

  const pending = client.options.global.fetch('https://example.supabase.co/rest/v1/profiles');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.size, 1);
  const [{ handler, delay }] = timers.values();
  assert.equal(delay, 6000);
  assert.equal(bodySignal.aborted, false);
  handler();

  await assert.rejects(pending, error => {
    assert.equal(error.name, 'TimeoutError');
    assert.equal(error.code, 'SUPABASE_FETCH_TIMEOUT');
    return true;
  });
  assert.equal(bodySignal.aborted, true);
  assert.equal(timers.size, 0);
});

test('Supabase transport forwards an external abort without classifying it as a timeout', async () => {
  const timers = new Map();
  let nextTimerId = 0;
  let forwardedSignal = null;
  const client = await loadClient(quotaStorage(), {
    fetchImpl: async (_input, init) => {
      forwardedSignal = init.signal;
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('caller cancelled');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      });
    },
    setTimeoutImpl(handler, delay) {
      const id = ++nextTimerId;
      timers.set(id, { handler, delay });
      return id;
    },
    clearTimeoutImpl(id) {
      timers.delete(id);
    },
  });
  const external = new AbortController();

  const pending = client.options.global.fetch(
    'https://example.supabase.co/rest/v1/profiles',
    { signal: external.signal },
  );
  assert.notEqual(forwardedSignal, external.signal);
  const [{ handler: timeoutHandler }] = timers.values();
  external.abort();
  timeoutHandler();

  await assert.rejects(pending, error => {
    assert.equal(error.name, 'AbortError');
    assert.equal(error.code, undefined);
    return true;
  });
  assert.equal(forwardedSignal.aborted, true);
  assert.equal(timers.size, 0);
});

test('Supabase transport streams a large non-auth response without a timer or body clone', async () => {
  let timerCalls = 0;
  let cloneCalls = 0;
  let forwardedSignal = null;
  const largeResponse = {
    ok: true,
    clone() {
      cloneCalls += 1;
      return { arrayBuffer: async () => new ArrayBuffer(8 * 1024 * 1024) };
    },
  };
  const client = await loadClient(quotaStorage(), {
    fetchImpl: async (_input, init) => {
      forwardedSignal = init.signal;
      return largeResponse;
    },
    setTimeoutImpl() {
      timerCalls += 1;
      return timerCalls;
    },
    clearTimeoutImpl() {},
  });
  const external = new AbortController();

  const response = await client.options.global.fetch(
    'https://example.supabase.co/storage/v1/object/public/chat-audio/large-message.webm',
    { signal: external.signal },
  );

  assert.equal(response, largeResponse);
  assert.equal(forwardedSignal, external.signal);
  assert.equal(cloneCalls, 0);
  assert.equal(timerCalls, 0);
});
