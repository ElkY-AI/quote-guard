// Quote Guard: decide whether a Solana swap quote is safe to sign.
// Every number in the report comes from a named API response; nothing is estimated by a model.
import { resolveMint, toRawAmount, fromRawAmount, GuardInputError } from './tokens.js';
import { parseOnchainTokens, parseMarketPrices, lookupMarket } from './coingecko.js';
import { parseQuote } from './jupiter.js';

export const DEFAULT_POLICY = Object.freeze({
  warnShortfallPct: 1.0, // quote worth this much less than market value -> caution
  blockShortfallPct: 3.0, // ... this much less -> block
  warnPoolSharePct: 2.0, // trade size as % of the thinner token's DEX liquidity -> caution
  blockPoolSharePct: 10.0, // ... -> block
  minLiquidityUsd: 50_000, // a token with less total DEX liquidity than this -> caution
  warnSourceGapPct: 2.0, // market vs onchain price disagree by this much -> caution
  blockSourceGapPct: 10.0, // ... -> block
  maxPriceAgeSec: 900, // market price older than 15 min -> caution
  maxLastTradeAgeSec: 86_400, // no DEX trade in 24h -> caution
  volatile24hPct: 25, // 24h move bigger than this -> caution
});

const POLICY_LIMITS = {
  warnShortfallPct: [0.05, 50],
  blockShortfallPct: [0.1, 90],
  warnPoolSharePct: [0.1, 100],
  blockPoolSharePct: [0.1, 100],
  minLiquidityUsd: [0, 1e12],
  warnSourceGapPct: [0.1, 100],
  blockSourceGapPct: [0.1, 100],
  maxPriceAgeSec: [30, 86_400 * 7],
  maxLastTradeAgeSec: [60, 86_400 * 30],
  volatile24hPct: [1, 1000],
};

export function buildPolicy(overrides = {}) {
  const p = { ...DEFAULT_POLICY };
  for (const [k, [lo, hi]] of Object.entries(POLICY_LIMITS)) {
    const v = overrides[k];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new GuardInputError(`Policy value ${k} must be a number.`);
    p[k] = Math.min(hi, Math.max(lo, n));
  }
  if (p.blockShortfallPct < p.warnShortfallPct) p.blockShortfallPct = p.warnShortfallPct;
  if (p.blockPoolSharePct < p.warnPoolSharePct) p.blockPoolSharePct = p.warnPoolSharePct;
  if (p.blockSourceGapPct < p.warnSourceGapPct) p.blockSourceGapPct = p.warnSourceGapPct;
  return p;
}

const RANK = { pass: 0, info: 0, warn: 1, fail: 2 };
const VERDICT = ['ALLOW', 'CAUTION', 'BLOCK'];

export async function checkSwap(
  { inputToken, outputToken, amount, slippageBps = 50, policy: policyIn = {} },
  { coingecko, jupiter, now = () => new Date() }
) {
  const inputMint = resolveMint(inputToken);
  const outputMint = resolveMint(outputToken);
  if (inputMint === outputMint) throw new GuardInputError('Input and output tokens are the same.');
  const slip = Number(slippageBps);
  if (!Number.isInteger(slip) || slip < 1 || slip > 5000) {
    throw new GuardInputError('slippageBps must be a whole number from 1 to 5000 (50 = 0.5%).');
  }
  const policy = buildPolicy(policyIn);
  const mints = [inputMint, outputMint];

  // 1. CoinGecko: onchain token data (decimals, DEX price, liquidity) + aggregated market price.
  const [onchainRes, marketRes] = await Promise.all([
    coingecko.onchainTokens(mints),
    coingecko.marketPrices(mints).catch((e) => ({ error: e })),
  ]);
  const onchain = parseOnchainTokens(onchainRes.json);
  const market = marketRes.error ? {} : parseMarketPrices(marketRes.json);

  const sources = [
    { name: 'CoinGecko onchain token data', endpoint: onchainRes.endpoint, fetchedAt: onchainRes.fetchedAt },
  ];
  if (!marketRes.error) {
    sources.push({ name: 'CoinGecko market price', endpoint: marketRes.endpoint, fetchedAt: marketRes.fetchedAt });
  }

  const tIn = describeToken(inputMint, onchain[inputMint], lookupMarket(market, inputMint));
  const tOut = describeToken(outputMint, onchain[outputMint], lookupMarket(market, outputMint));

  const checks = [];
  const base = { checkedAt: now().toISOString(), policy, sources, attribution: 'Data by CoinGecko API' };
  const request = { inputToken, outputToken, inputMint, outputMint, amount: String(amount), slippageBps: slip };

  // Without decimals we can't size the trade; without a price we can't judge it. Refuse to trade blind.
  const missing = [tIn, tOut].filter((t) => t.decimals === null || t.refPriceUsd === null);
  if (missing.length) {
    checks.push({
      id: 'data_available',
      title: 'Price data available',
      status: 'fail',
      detail: `CoinGecko has no usable ${missing
        .map((t) => `${t.decimals === null ? 'decimals' : 'price'} for ${t.symbol || short(t.mint)}`)
        .join(' or ')}. Quote Guard will not approve a swap it cannot price.`,
      evidence: missing.map((t) => ev(`${t.symbol || short(t.mint)} on CoinGecko`, 'not found', 'CoinGecko onchain token data', tokenLink(t))),
    });
    return finish({ ...base, request, tokens: { input: tIn, output: tOut }, quote: null, metrics: null, checks });
  }

  // 2. Jupiter: the quote the agent would actually sign.
  const amountRaw = toRawAmount(amount, tIn.decimals);
  const quoteRes = await jupiter.quote({ inputMint, outputMint, amountRaw, slippageBps: slip });
  sources.push({ name: 'Jupiter swap quote', endpoint: '/swap/v1/quote', fetchedAt: quoteRes.fetchedAt });
  const q = parseQuote(quoteRes.json);

  const amountIn = fromRawAmount(q.inAmountRaw || amountRaw, tIn.decimals);
  const amountOut = fromRawAmount(q.outAmountRaw, tOut.decimals);
  const minOut = q.minOutAmountRaw ? fromRawAmount(q.minOutAmountRaw, tOut.decimals) : amountOut;

  const valueInUsd = amountIn * tIn.refPriceUsd;
  const valueOutUsd = amountOut * tOut.refPriceUsd;
  const minValueOutUsd = minOut * tOut.refPriceUsd;
  const shortfallPct = valueInUsd > 0 ? (1 - valueOutUsd / valueInUsd) * 100 : null;
  const worstShortfallPct = valueInUsd > 0 ? (1 - minValueOutUsd / valueInUsd) * 100 : null;
  const marketRate = tIn.refPriceUsd / tOut.refPriceUsd; // output tokens per 1 input token at market
  const quoteRate = amountIn > 0 ? amountOut / amountIn : null;

  const symIn = tIn.symbol || short(inputMint);
  const symOut = tOut.symbol || short(outputMint);

  // Check: fair price
  {
    const s = shortfallPct;
    const status = s > policy.blockShortfallPct ? 'fail' : s > policy.warnShortfallPct ? 'warn' : 'pass';
    const detail =
      s <= 0
        ? `The quote is worth ${fmtPct(-s)} MORE than market value (${usd(valueOutUsd)} out for ${usd(valueInUsd)} in).`
        : `The quote is worth ${fmtPct(s)} less than market value: ${usd(valueOutUsd)} out for ${usd(valueInUsd)} in. ` +
          `Limit: caution above ${fmtPct(policy.warnShortfallPct)}, block above ${fmtPct(policy.blockShortfallPct)}.`;
    checks.push({
      id: 'fair_price',
      title: 'Quote vs market price',
      status,
      detail,
      evidence: [
        ev(`${symIn} reference price`, usd(tIn.refPriceUsd), tIn.refPriceSource, tokenLink(tIn)),
        ev(`${symOut} reference price`, usd(tOut.refPriceUsd), tOut.refPriceSource, tokenLink(tOut)),
        ev('Market rate', `1 ${symIn} = ${fmtNum(marketRate)} ${symOut}`, 'derived from the two prices above'),
        ev('Quoted rate', `1 ${symIn} = ${fmtNum(quoteRate)} ${symOut}`, 'Jupiter swap quote'),
        ev('You send', `${fmtNum(amountIn)} ${symIn}`, 'Jupiter swap quote'),
        ev('You receive', `${fmtNum(amountOut)} ${symOut}`, 'Jupiter swap quote'),
      ],
    });
  }

  // Check: worst case after slippage
  {
    const s = worstShortfallPct;
    const status = s > policy.blockShortfallPct ? 'warn' : 'pass';
    checks.push({
      id: 'worst_case',
      title: 'Worst case after slippage',
      status,
      detail:
        `With ${fmtPct(slip / 100)} slippage you could receive as little as ${fmtNum(minOut)} ${symOut} ` +
        `(${usd(minValueOutUsd)}), ${fmtPct(Math.max(0, s))} below market value.` +
        (status === 'warn' ? ' Consider a tighter slippage setting.' : ''),
      evidence: [ev('Minimum received', `${fmtNum(minOut)} ${symOut}`, 'Jupiter swap quote (otherAmountThreshold)')],
    });
  }

  // Check: liquidity depth
  {
    const liqIn = tIn.liquidityUsd;
    const liqOut = tOut.liquidityUsd;
    const known = [liqIn, liqOut].filter((x) => x !== null);
    const thinnest = known.length ? Math.min(...known) : null;
    const sharePct = thinnest ? (valueInUsd / thinnest) * 100 : null;
    let status = 'pass';
    const reasons = [];
    if (thinnest === null) {
      status = 'warn';
      reasons.push('CoinGecko reports no DEX liquidity figure for these tokens.');
    } else {
      if (sharePct > policy.blockPoolSharePct) status = 'fail';
      else if (sharePct > policy.warnPoolSharePct) status = 'warn';
      reasons.push(
        `This ${usd(valueInUsd)} trade is ${fmtPct(sharePct)} of the thinner side's total DEX liquidity (${usd(thinnest)}). ` +
          `Limit: caution above ${fmtPct(policy.warnPoolSharePct)}, block above ${fmtPct(policy.blockPoolSharePct)}.`
      );
      for (const t of [tIn, tOut]) {
        if (t.liquidityUsd !== null && t.liquidityUsd < policy.minLiquidityUsd) {
          if (status === 'pass') status = 'warn';
          reasons.push(`${t.symbol || short(t.mint)} has only ${usd(t.liquidityUsd)} of DEX liquidity (minimum ${usd(policy.minLiquidityUsd)}).`);
        }
      }
    }
    checks.push({
      id: 'liquidity',
      title: 'Trade size vs liquidity',
      status,
      detail: reasons.join(' '),
      evidence: [tIn, tOut].map((t) =>
        ev(`${t.symbol || short(t.mint)} DEX liquidity`, t.liquidityUsd === null ? 'n/a' : usd(t.liquidityUsd), 'CoinGecko onchain token data', poolLink(t))
      ),
      _sharePct: sharePct,
    });
  }

  // Check: do CoinGecko's aggregated market price and onchain DEX price agree?
  {
    const gaps = [tIn, tOut]
      .filter((t) => t.marketPriceUsd !== null && t.onchainPriceUsd !== null)
      .map((t) => ({ t, gap: (Math.abs(t.marketPriceUsd - t.onchainPriceUsd) / t.marketPriceUsd) * 100 }));
    let status = 'pass';
    let detail;
    if (!gaps.length) {
      status = 'info';
      detail = 'Only one price source was available, so prices could not be cross-checked.';
    } else {
      const worst = gaps.reduce((a, b) => (b.gap > a.gap ? b : a));
      if (worst.gap > policy.blockSourceGapPct) status = 'fail';
      else if (worst.gap > policy.warnSourceGapPct) status = 'warn';
      detail =
        `Largest gap between CoinGecko's market price and onchain DEX price: ${fmtPct(worst.gap)} on ${worst.t.symbol || short(worst.t.mint)}.` +
        (status === 'pass' ? ' Sources agree.' : ' A big gap can mean a depegged or manipulated pool.');
    }
    checks.push({
      id: 'source_agreement',
      title: 'Price sources agree',
      status,
      detail,
      evidence: gaps.flatMap(({ t }) => [
        ev(`${t.symbol || short(t.mint)} market price`, usd(t.marketPriceUsd), 'CoinGecko market price', tokenLink(t)),
        ev(`${t.symbol || short(t.mint)} onchain price`, usd(t.onchainPriceUsd), 'CoinGecko onchain token data', poolLink(t)),
      ]),
    });
  }

  // Check: freshness and volatility
  {
    const nowMs = now().getTime();
    const notes = [];
    let status = 'pass';
    const evidence = [];
    for (const t of [tIn, tOut]) {
      const name = t.symbol || short(t.mint);
      if (t.marketUpdatedAt) {
        const age = (nowMs - Date.parse(t.marketUpdatedAt)) / 1000;
        evidence.push(ev(`${name} market price updated`, ago(age) + ' ago', 'CoinGecko market price'));
        if (age > policy.maxPriceAgeSec) {
          status = 'warn';
          notes.push(`${name}'s market price is ${ago(age)} old.`);
        }
      }
      if (t.lastTradeAt) {
        const age = (nowMs - Date.parse(t.lastTradeAt)) / 1000;
        evidence.push(ev(`${name} last DEX trade`, ago(age) + ' ago', 'CoinGecko onchain token data'));
        if (age > policy.maxLastTradeAgeSec) {
          status = 'warn';
          notes.push(`${name} has not traded on a DEX for ${ago(age)}.`);
        }
      }
      if (t.change24hPct !== null) {
        evidence.push(ev(`${name} 24h change`, signedPct(t.change24hPct), 'CoinGecko market price'));
        if (Math.abs(t.change24hPct) > policy.volatile24hPct) {
          status = 'warn';
          notes.push(`${name} moved ${signedPct(t.change24hPct)} in 24h, so prices may shift before the swap lands.`);
        }
      }
    }
    checks.push({
      id: 'freshness',
      title: 'Data is fresh and market is calm',
      status: evidence.length ? status : 'info',
      detail: notes.length ? notes.join(' ') : evidence.length ? 'Prices are recent and neither token is unusually volatile.' : 'No timestamps were available.',
      evidence,
    });
  }

  const liquidityCheck = checks.find((c) => c.id === 'liquidity');
  const metrics = {
    valueInUsd: round(valueInUsd, 2),
    valueOutUsd: round(valueOutUsd, 2),
    minValueOutUsd: round(minValueOutUsd, 2),
    shortfallPct: round(shortfallPct, 3),
    worstCaseShortfallPct: round(worstShortfallPct, 3),
    tradeShareOfLiquidityPct: liquidityCheck._sharePct === null ? null : round(liquidityCheck._sharePct, 3),
    marketRate: round(marketRate, 9),
    quoteRate: round(quoteRate, 9),
  };
  delete liquidityCheck._sharePct;

  return finish({
    ...base,
    request,
    tokens: { input: tIn, output: tOut },
    quote: {
      inAmount: amountIn,
      outAmount: amountOut,
      minOutAmount: minOut,
      slippageBps: slip,
      contextSlot: q.contextSlot,
      route: q.route.map((r) => ({ ...r, link: r.ammKey ? `https://solscan.io/account/${r.ammKey}` : null })),
    },
    metrics,
    checks,
    _quoteResponse: quoteRes.json,
  });
}

function finish(report) {
  const worst = Math.max(0, ...report.checks.map((c) => RANK[c.status] ?? 0));
  const verdict = VERDICT[worst];
  return { verdict, summary: summarize(verdict, report), ...report };
}

function summarize(verdict, r) {
  const flagged = r.checks.filter((c) => c.status === 'fail' || c.status === 'warn');
  const head =
    verdict === 'ALLOW'
      ? 'ALLOW: this quote is in line with CoinGecko market data.'
      : verdict === 'CAUTION'
        ? 'CAUTION: the swap can go ahead, but check these points first.'
        : 'BLOCK: do not sign this swap.';
  const trade = r.quote
    ? ` Swap ${fmtNum(r.quote.inAmount)} ${r.tokens.input.symbol || short(r.tokens.input.mint)} for ${fmtNum(r.quote.outAmount)} ${r.tokens.output.symbol || short(r.tokens.output.mint)} (${usd(r.metrics.valueInUsd)} in, ${usd(r.metrics.valueOutUsd)} out at market prices).`
    : '';
  const why = flagged.length ? ' ' + flagged.map((c) => `${c.title}: ${c.detail}`).join(' ') : '';
  return head + trade + why + ' Data by CoinGecko API.';
}

function describeToken(mint, oc, mk) {
  const onchainPrice = oc?.priceUsd ?? null;
  const marketPrice = mk?.priceUsd ?? null;
  const ref = marketPrice ?? onchainPrice;
  return {
    mint,
    symbol: oc?.symbol ? oc.symbol.toUpperCase() : null,
    name: oc?.name ?? null,
    decimals: oc?.decimals ?? null,
    coingeckoCoinId: oc?.coingeckoCoinId ?? null,
    refPriceUsd: ref,
    refPriceSource: marketPrice !== null ? 'CoinGecko market price' : onchainPrice !== null ? 'CoinGecko onchain token data' : null,
    marketPriceUsd: marketPrice,
    onchainPriceUsd: onchainPrice,
    marketUpdatedAt: mk?.lastUpdatedAt ?? null,
    change24hPct: mk?.change24hPct ?? null,
    liquidityUsd: oc?.liquidityUsd ?? null,
    volume24hUsd: oc?.volume24hUsd ?? mk?.volume24hUsd ?? null,
    lastTradeAt: oc?.lastTradeAt ?? null,
    topPool: oc?.topPools?.[0] ?? null,
  };
}

// Strip internals before sending a report to a browser or an agent.
export function publicReport(r) {
  const { _quoteResponse, ...rest } = r;
  return rest;
}

const ev = (label, value, source, link = null) => ({ label, value, source, link });
const tokenLink = (t) =>
  t.coingeckoCoinId ? `https://www.coingecko.com/en/coins/${t.coingeckoCoinId}` : `https://www.geckoterminal.com/solana/tokens/${t.mint}`;
const poolLink = (t) =>
  t.topPool?.address ? `https://www.geckoterminal.com/solana/pools/${t.topPool.address}` : `https://www.geckoterminal.com/solana/tokens/${t.mint}`;
const short = (m) => `${m.slice(0, 4)}…${m.slice(-4)}`;
const round = (n, d) => (n === null || !Number.isFinite(n) ? null : Number(n.toFixed(d)));

export function usd(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
  const abs = Math.abs(n);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 8;
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: abs >= 1 ? 2 : 0, maximumFractionDigits: digits });
}
export function fmtNum(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 8;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}
const fmtPct = (n) => (Number.isFinite(n) ? `${n.toFixed(n < 0.1 ? 3 : 2)}%` : 'n/a');
const signedPct = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
function ago(sec) {
  if (sec < 90) return `${Math.max(0, Math.round(sec))}s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86_400)} days`;
}
