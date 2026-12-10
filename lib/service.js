// Shared entry points used by the web API, the remote MCP endpoint and the local MCP server.
import { checkSwap, publicReport } from './guard.js';
import { createCoinGecko } from './coingecko.js';
import { createJupiter } from './jupiter.js';
import { isValidPubkey, GuardInputError } from './tokens.js';

export function createService(deps = {}) {
  const coingecko = deps.coingecko || createCoinGecko();
  const jupiter = deps.jupiter || createJupiter();
  const now = deps.now;

  async function check(params) {
    const report = await checkSwap(normalize(params), { coingecko, jupiter, now });
    return publicReport(report);
  }

  // Re-runs the guard on the server and only then asks Jupiter for an unsigned transaction.
  // A BLOCK verdict never produces a transaction; CAUTION needs an explicit acceptCaution.
  async function buildSwap(params) {
    const userPublicKey = String(params.userPublicKey || params.user_public_key || '').trim();
    if (!isValidPubkey(userPublicKey)) throw new GuardInputError('userPublicKey must be a Solana wallet address.');
    const report = await checkSwap(normalize(params), { coingecko, jupiter, now });
    const acceptCaution = params.acceptCaution === true || params.accept_caution === true || params.acceptCaution === 'true';
    if (report.verdict === 'BLOCK') {
      return { built: false, reason: 'Quote Guard blocked this swap, so no transaction was built.', report: publicReport(report) };
    }
    if (report.verdict === 'CAUTION' && !acceptCaution) {
      return {
        built: false,
        reason: 'Quote Guard flagged this swap. Re-send with acceptCaution=true to build it anyway.',
        report: publicReport(report),
      };
    }
    const tx = await jupiter.swapTransaction({ quoteResponse: report._quoteResponse, userPublicKey });
    return {
      built: true,
      swapTransaction: tx.swapTransaction,
      lastValidBlockHeight: tx.lastValidBlockHeight ?? null,
      note: 'Unsigned versioned transaction (base64). The wallet owner signs and sends it.',
      report: publicReport(report),
    };
  }

  return { check, buildSwap };
}

function normalize(p = {}) {
  const policy = { ...(p.policy || {}) };
  // Allow flat snake_case policy fields (handy for agents and query strings).
  const flat = {
    max_shortfall_pct: 'warnShortfallPct',
    block_shortfall_pct: 'blockShortfallPct',
    max_liquidity_share_pct: 'warnPoolSharePct',
    block_liquidity_share_pct: 'blockPoolSharePct',
  };
  for (const [k, v] of Object.entries(flat)) if (p[k] !== undefined) policy[v] = p[k];
  for (const k of Object.keys(policyKeys)) if (p[k] !== undefined) policy[k] = p[k];
  return {
    inputToken: p.inputToken ?? p.input_token ?? p.in,
    outputToken: p.outputToken ?? p.output_token ?? p.out,
    amount: p.amount,
    slippageBps: p.slippageBps ?? p.slippage_bps ?? 50,
    policy,
  };
}

const policyKeys = {
  warnShortfallPct: 1, blockShortfallPct: 1, warnPoolSharePct: 1, blockPoolSharePct: 1, minLiquidityUsd: 1,
};

export function errorBody(e) {
  const status = e?.status && e.status >= 400 && e.status < 600 ? e.status : 500;
  const message = status === 500 ? 'Unexpected error.' : e.message;
  if (status === 500) console.error(e);
  return { status, body: { error: message } };
}
