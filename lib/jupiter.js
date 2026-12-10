// Jupiter Swap API client (routes across Solana DEXes).
import { UpstreamError } from './coingecko.js';

const BASE = 'https://api.jup.ag/swap/v1';

export function createJupiter({ apiKey = process.env.JUPITER_API_KEY, fetchImpl = globalThis.fetch } = {}) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  if (apiKey) headers['x-api-key'] = apiKey;

  async function call(path, init = {}) {
    const res = await fetchImpl(BASE + path, { ...init, headers });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch {}
      throw new UpstreamError('Jupiter', res.status, detail || res.statusText);
    }
    return res.json();
  }

  return {
    async quote({ inputMint, outputMint, amountRaw, slippageBps }) {
      const q = new URLSearchParams({
        inputMint,
        outputMint,
        amount: amountRaw,
        slippageBps: String(slippageBps),
        restrictIntermediateTokens: 'true',
      });
      const json = await call(`/quote?${q}`);
      return { json, fetchedAt: new Date().toISOString() };
    },
    // Builds an unsigned swap transaction for the user's wallet to sign.
    swapTransaction({ quoteResponse, userPublicKey }) {
      return call('/swap', {
        method: 'POST',
        body: JSON.stringify({
          quoteResponse,
          userPublicKey,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: 'auto',
        }),
      });
    },
  };
}

export function parseQuote(json) {
  const routePlan = Array.isArray(json?.routePlan) ? json.routePlan : [];
  return {
    inAmountRaw: String(json?.inAmount ?? ''),
    outAmountRaw: String(json?.outAmount ?? ''),
    minOutAmountRaw: String(json?.otherAmountThreshold ?? ''),
    slippageBps: json?.slippageBps ?? null,
    contextSlot: json?.contextSlot ?? null,
    route: routePlan.map((r) => ({
      dex: r?.swapInfo?.label || 'unknown',
      ammKey: r?.swapInfo?.ammKey || null,
      percent: r?.percent ?? null,
    })),
  };
}
