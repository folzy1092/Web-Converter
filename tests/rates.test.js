// tests/rates.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fetchAndCacheRates,
  getCachedRates,
  isStale,
  ensureFreshRates,
  makeRatesLoader,
  CACHE_MAX_AGE_MS,
} = require('../shared/rates.js');

function fakeStorage(initial = {}) {
  let data = { ...initial };
  return {
    async get(keys) {
      const out = {};
      for (const k of keys) out[k] = data[k];
      return out;
    },
    async set(obj) {
      data = { ...data, ...obj };
    },
    _dump: () => data,
  };
}

test('fetchAndCacheRates stores ratesUSD, currencyNames and a timestamp', async () => {
  const storage = fakeStorage();
  const fetchFn = async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.includes('currencies.json')
        ? { usd: 'US Dollar', rub: 'Russian Ruble' }
        : { date: '2026-08-13', usd: { usd: 1, rub: 92 } },
  });

  const result = await fetchAndCacheRates(storage, fetchFn);

  assert.deepEqual(result.ratesUSD, { usd: 1, rub: 92 });
  assert.deepEqual(result.currencyNames, { usd: 'US Dollar', rub: 'Russian Ruble' });
  assert.equal(result.ratesDate, '2026-08-13');
  assert.ok(typeof result.ratesTimestamp === 'number');
  assert.deepEqual(storage._dump().ratesUSD, { usd: 1, rub: 92 });
});

test('fetchAndCacheRates throws when either fetch fails', async () => {
  const storage = fakeStorage();
  const fetchFn = async () => ({ ok: false, status: 500, json: async () => null });
  await assert.rejects(() => fetchAndCacheRates(storage, fetchFn));
});

test('fetchAndCacheRates throws and does not cache when the response is missing the usd rates object', async () => {
  const storage = fakeStorage();
  let setCalled = false;
  storage.set = async (obj) => {
    setCalled = true;
  };
  const fetchFn = async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.includes('currencies.json')
        ? { usd: 'US Dollar', rub: 'Russian Ruble' }
        : { date: '2026-08-13' },
  });

  await assert.rejects(() => fetchAndCacheRates(storage, fetchFn));
  assert.equal(setCalled, false);
});

test('isStale is true with no timestamp and false right after fetch', () => {
  assert.equal(isStale(undefined), true);
  assert.equal(isStale(Date.now()), false);
  assert.equal(isStale(Date.now() - CACHE_MAX_AGE_MS - 1), true);
});

test('ensureFreshRates skips fetching when cache is fresh', async () => {
  const storage = fakeStorage({
    ratesUSD: { usd: 1 },
    currencyNames: { usd: 'US Dollar' },
    ratesTimestamp: Date.now(),
  });
  let fetchCalled = false;
  const fetchFn = async () => {
    fetchCalled = true;
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const result = await ensureFreshRates(storage, fetchFn);

  assert.equal(fetchCalled, false);
  assert.deepEqual(result.ratesUSD, { usd: 1 });
});

test('ensureFreshRates falls back to stale cache when fetch fails', async () => {
  const storage = fakeStorage({
    ratesUSD: { usd: 1, rub: 90 },
    currencyNames: { usd: 'US Dollar' },
    ratesTimestamp: Date.now() - CACHE_MAX_AGE_MS - 1,
  });
  const fetchFn = async () => ({ ok: false, status: 500, json: async () => null });

  const result = await ensureFreshRates(storage, fetchFn);

  assert.equal(result.stale, true);
  assert.deepEqual(result.ratesUSD, { usd: 1, rub: 90 });
});

test('ensureFreshRates throws when stale and there is no cache at all', async () => {
  const storage = fakeStorage();
  const fetchFn = async () => ({ ok: false, status: 500, json: async () => null });
  await assert.rejects(() => ensureFreshRates(storage, fetchFn));
});

test('an older provider date cannot overwrite current rates or their timestamp', async () => {
  const storage = fakeStorage({
    ratesUSD: { usd: 1, rub: 102 }, currencyNames: { usd: 'US Dollar' },
    ratesDate: '2026-08-14', ratesTimestamp: 42,
  });
  const fetched = await fetchAndCacheRates(storage, async (url) => ({
    ok: true,
    json: async () => url.endsWith('currencies.json')
      ? { usd: 'Old name' } : { date: '2026-08-13', usd: { usd: 1, rub: 80 } },
  }));
  assert.equal(fetched.olderResponse, true);
  assert.equal(fetched.ratesTimestamp, 42);
  assert.equal(storage._dump().ratesUSD.rub, 102);
  assert.equal(storage._dump().currencyNames.usd, 'US Dollar');
});

test('automatic and manual requests share a single outstanding network refresh', async () => {
  const storage = fakeStorage();
  let calls = 0;
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const loader = makeRatesLoader(storage, async (url) => {
    calls += 1;
    await wait;
    return { ok: true, json: async () => url.endsWith('currencies.json')
      ? {} : { date: '2026-08-14', usd: { usd: 1, rub: 99 } } };
  });
  const automatic = loader();
  const manual = loader(true);
  await Promise.resolve();
  assert.equal(calls, 2, 'one pair of requests, not two competing writes');
  release();
  const [a, b] = await Promise.all([automatic, manual]);
  assert.equal(a.ratesUSD.rub, 99);
  assert.deepEqual(a, b);
  assert.equal(storage._dump().ratesUSD.rub, 99);
});

test('an invalid provider date cannot replace saved rates', async () => {
  const storage = fakeStorage({ ratesUSD: { usd: 1, rub: 99 }, ratesDate: '2026-08-14', ratesTimestamp: 42 });
  await assert.rejects(() => fetchAndCacheRates(storage, async (url) => ({
    ok: true,
    json: async () => url.endsWith('currencies.json')
      ? {} : { date: '2026-02-30', usd: { usd: 1, rub: 80 } },
  })), /invalid source date/);
  assert.equal(storage._dump().ratesUSD.rub, 99);
  assert.equal(storage._dump().ratesTimestamp, 42);
});
