// Test helper only: `node --import ./test/mock-fetch.mjs server.js` serves the UI with saved sample data.
import { readFileSync } from 'node:fs';
const fx = (n) => readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), 'utf8');
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  const thin = u.includes('Thin111');
  if (u.includes('/tokens/multi/')) return new Response(fx(thin ? 'onchain-usdc-thin' : 'onchain-sol-usdc'));
  if (u.includes('/simple/token_price/')) return new Response(thin ? '{}' : fx('market-sol-usdc'));
  if (u.includes('/swap/v1/quote')) return new Response(fx(thin ? 'quote-20k-usdc-thin' : 'quote-1sol-usdc'));
  return real(url, init);
};
process.env.COINGECKO_API_KEY ||= 'mock';
