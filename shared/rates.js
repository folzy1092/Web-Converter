// shared/rates.js
const RATES_URL = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json';
const NAMES_URL = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.json';
const CACHE_MAX_AGE_MS = 15 * 60 * 1000;
const RATES_REQUEST = 'web-converter:rates';

function validRatesDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

async function fetchAndCacheRates(storage, fetchFn) {
  const options = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? { signal: AbortSignal.timeout(15000) } : undefined;
  const [ratesRes, namesRes] = await Promise.all([fetchFn(RATES_URL, options), fetchFn(NAMES_URL, options)]);
  if (!ratesRes.ok || !namesRes.ok) {
    throw new Error(`rates fetch failed: rates=${ratesRes.status} names=${namesRes.status}`);
  }
  const ratesJson = await ratesRes.json();
  const currencyNames = await namesRes.json();
  const ratesUSD = ratesJson?.usd;
  if (!ratesUSD || typeof ratesUSD !== 'object' || Array.isArray(ratesUSD) || Object.keys(ratesUSD).length === 0) {
    throw new Error('rates fetch failed: malformed response, missing usd rates object');
  }
  const ratesDate = ratesJson.date;
  if (!validRatesDate(ratesDate)) throw new Error('rates fetch failed: missing or invalid source date');
  // requests are serialized by the background; a slower CDN may still serve an older daily snapshot.
  const cached = await getCachedRates(storage);
  if (cached.ratesUSD && validRatesDate(cached.ratesDate) && cached.ratesDate > ratesDate) {
    return { ...cached, stale: true, olderResponse: true };
  }
  const record = { ratesUSD, currencyNames, ratesDate, ratesTimestamp: Date.now() };
  await storage.set(record);
  return record;
}

async function getCachedRates(storage) {
  return storage.get(['ratesUSD', 'currencyNames', 'ratesDate', 'ratesTimestamp']);
}

function isStale(ratesTimestamp) {
  if (!ratesTimestamp) return true;
  return Date.now() - ratesTimestamp > CACHE_MAX_AGE_MS;
}

async function ensureFreshRates(storage, fetchFn, refresh = () => fetchAndCacheRates(storage, fetchFn)) {
  const cached = await getCachedRates(storage);
  if (!isStale(cached.ratesTimestamp)) return cached;
  try {
    return await refresh();
  } catch (err) {
    if (cached.ratesUSD) return { ...cached, stale: true, error: err.message };
    throw err;
  }
}

// Instantiate only in the extension background so the popup, detached window
// and alarms share the same writer and one outstanding network refresh.
function makeRatesLoader(storage, fetchFn) {
  let pending = null;
  function refresh() {
    if (!pending) {
      pending = fetchAndCacheRates(storage, fetchFn).finally(() => { pending = null; });
    }
    return pending;
  }
  return (force = false) => force ? refresh() : ensureFreshRates(storage, fetchFn, refresh);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RATES_URL, NAMES_URL, CACHE_MAX_AGE_MS, fetchAndCacheRates, getCachedRates, isStale, ensureFreshRates, makeRatesLoader };
}
