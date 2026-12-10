// Minimal CoinGecko API client. The key stays on the server: it is read from the
// environment and never returned in any response or evidence link.

const PLANS = {
  pro: { base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key' },
  demo: { base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key' },
};

export class UpstreamError extends Error {
  constructor(service, status, message) {
    super(`${service} returned ${status}: ${message}`);
    this.name = 'UpstreamError';
    this.service = service;
    this.status = 502;
    this.upstreamStatus = status;
  }
}

export function createCoinGecko({
  apiKey = process.env.COINGECKO_API_KEY,
  plan = process.env.COINGECKO_PLAN || 'pro',
  fetchImpl = globalThis.fetch,
  cacheMs = 15_000,
} = {}) {
  const wanted = String(plan).trim().toLowerCase();
  let planName = PLANS[wanted] ? wanted : 'pro';
  const cache = new Map();

  async function get(path, retried = false) {
    if (!apiKey) throw new UpstreamError('CoinGecko', 401, 'COINGECKO_API_KEY is not set on the server.');
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < cacheMs) return hit.value;
    const cfg = PLANS[planName];
    const res = await fetchImpl(cfg.base + path, {
      headers: { accept: 'application/json', [cfg.header]: apiKey.trim() },
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch {}
      // CoinGecko says the key belongs to the other plan (10010: Pro key on the Demo URL,
      // 10011: Demo key on the Pro URL). Switch once and retry, so a wrong COINGECKO_PLAN can't break the app.
      if (!retried && /"error_code"\s*:\s*1001[01]\b/.test(detail)) {
        planName = planName === 'pro' ? 'demo' : 'pro';
        return get(path, true);
      }
      throw new UpstreamError('CoinGecko', res.status, detail || res.statusText);
    }
    const value = { json: await res.json(), fetchedAt: new Date().toISOString(), endpoint: path };
    cache.set(path, { at: Date.now(), value });
    return value;
  }

  return {
    get plan() { return planName; },
    // Onchain (DEX) data: decimals, DEX price, liquidity, 24h volume, last trade, top pools.
    onchainTokens(mints) {
      const list = mints.map(encodeURIComponent).join(',');
      return get(`/onchain/networks/solana/tokens/multi/${list}?include=top_pools`);
    },
    // Aggregated market price across CEX + DEX venues.
    marketPrices(mints) {
      const list = mints.map(encodeURIComponent).join(',');
      return get(
        `/simple/token_price/solana?contract_addresses=${list}&vs_currencies=usd` +
          `&include_last_updated_at=true&include_24hr_vol=true&include_24hr_change=true`
      );
    },
  };
}

// --- Parsers (kept separate so tests can feed saved fixtures) ---

export function parseOnchainTokens(json) {
  const out = {};
  const pools = new Map();
  for (const p of json?.included || []) {
    if (p?.type === 'pool') pools.set(p.id, p);
  }
  for (const t of json?.data || []) {
    const a = t?.attributes || {};
    if (!a.address) continue;
    const topPoolIds = (t.relationships?.top_pools?.data || []).map((r) => r.id);
    const topPools = topPoolIds
      .map((id) => pools.get(id))
      .filter(Boolean)
      .map((p) => ({
        address: p.attributes?.address || p.id.replace(/^solana_/, ''),
        name: p.attributes?.name || null,
        dex: p.relationships?.dex?.data?.id || null,
        reserveUsd: num(p.attributes?.reserve_in_usd),
        volume24hUsd: num(p.attributes?.volume_usd?.h24),
      }));
    out[a.address] = {
      address: a.address,
      name: a.name ?? null,
      symbol: a.symbol ?? null,
      decimals: Number.isInteger(a.decimals) ? a.decimals : null,
      coingeckoCoinId: a.coingecko_coin_id || null,
      priceUsd: num(a.price_usd),
      liquidityUsd: num(a.total_reserve_in_usd),
      volume24hUsd: num(a.volume_usd?.h24),
      marketCapUsd: num(a.market_cap_usd),
      fdvUsd: num(a.fdv_usd),
      lastTradeAt: a.last_trade_timestamp || null,
      topPools,
    };
  }
  return out;
}

export function parseMarketPrices(json) {
  const out = {};
  for (const [addr, v] of Object.entries(json || {})) {
    if (!v || typeof v !== 'object') continue;
    out[addr.toLowerCase()] = {
      priceUsd: num(v.usd),
      volume24hUsd: num(v.usd_24h_vol),
      change24hPct: num(v.usd_24h_change),
      lastUpdatedAt: typeof v.last_updated_at === 'number' ? new Date(v.last_updated_at * 1000).toISOString() : null,
    };
  }
  return out;
}

export function lookupMarket(parsed, mint) {
  return parsed[mint.toLowerCase()] || null;
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
