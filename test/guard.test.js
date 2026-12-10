import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCoinGecko } from '../lib/coingecko.js';
import { createJupiter } from '../lib/jupiter.js';
import { createService } from '../lib/service.js';
import { createMcpHandler } from '../lib/mcp.js';
import { toRawAmount, fromRawAmount } from '../lib/tokens.js';

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url)));
const NOW = () => new Date('2026-12-10T14:00:00Z');

// Fake fetch that routes by URL and records calls.
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    for (const [pattern, body] of routes) {
      if (url.includes(pattern)) {
        if (typeof body === 'number') return new Response('err', { status: body });
        return new Response(JSON.stringify(typeof body === 'function' ? body(url, init) : body), { status: 200 });
      }
    }
    return new Response('not found', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

function serviceWith(routes) {
  const f = fakeFetch(routes);
  const svc = createService({
    coingecko: createCoinGecko({ apiKey: 'test-key', plan: 'pro', fetchImpl: f, cacheMs: 0 }),
    jupiter: createJupiter({ fetchImpl: f }),
    now: NOW,
  });
  return { svc, f };
}

const solUsdc = [
  ['/onchain/networks/solana/tokens/multi/', fx('onchain-sol-usdc')],
  ['/simple/token_price/solana', fx('market-sol-usdc')],
  ['/swap/v1/quote', fx('quote-1sol-usdc')],
  ['/swap/v1/swap', { swapTransaction: 'AQID', lastValidBlockHeight: 123 }],
];
const thin = [
  ['/onchain/networks/solana/tokens/multi/', fx('onchain-usdc-thin')],
  ['/simple/token_price/solana', {}],
  ['/swap/v1/quote', fx('quote-20k-usdc-thin')],
  ['/swap/v1/swap', { swapTransaction: 'SHOULD-NOT-BE-BUILT' }],
];

test('amount conversions are exact', () => {
  assert.equal(toRawAmount('1', 9), '1000000000');
  assert.equal(toRawAmount('2.5', 6), '2500000');
  assert.equal(toRawAmount('0.1234567', 6), '123456');
  assert.equal(fromRawAmount('139880000', 6), 139.88);
  assert.equal(fromRawAmount('5', 9), 0.000000005);
  assert.throws(() => toRawAmount('-1', 6));
  assert.throws(() => toRawAmount('0', 6));
});

test('fair SOL -> USDC quote is ALLOWED with sourced numbers', async () => {
  const { svc, f } = serviceWith(solUsdc);
  const r = await svc.check({ input_token: 'SOL', output_token: 'USDC', amount: '1' });
  assert.equal(r.verdict, 'ALLOW', r.summary);
  assert.equal(r.tokens.input.refPriceUsd, 140.05); // market price preferred over onchain
  assert.equal(r.tokens.input.refPriceSource, 'CoinGecko market price');
  assert.equal(r.metrics.valueInUsd, 140.05);
  assert.ok(Math.abs(r.metrics.shortfallPct - 0.111) < 0.002, String(r.metrics.shortfallPct));
  assert.deepEqual(r.checks.map((c) => c.status), ['pass', 'pass', 'pass', 'pass', 'pass']);
  for (const c of r.checks) for (const e of c.evidence) assert.ok(e.source, `evidence without source in ${c.id}`);
  assert.equal(r._quoteResponse, undefined);
  assert.match(r.summary, /Data by CoinGecko API/);
  // Key goes in a header, never in a URL that could be echoed.
  const cg = f.calls.find((c) => c.url.includes('coingecko'));
  assert.equal(cg.init.headers['x-cg-pro-api-key'], 'test-key');
  assert.ok(!f.calls.some((c) => c.url.includes('test-key')));
  assert.ok(!JSON.stringify(r).includes('test-key'));
  // Jupiter got the raw amount computed from CoinGecko decimals.
  assert.match(f.calls.find((c) => c.url.includes('/quote')).url, /amount=1000000000/);
});

test('big trade into a thin token is BLOCKED and no transaction is built', async () => {
  const { svc, f } = serviceWith(thin);
  const r = await svc.check({ input_token: 'USDC', output_token: 'Thin1111111111111111111111111111111111111', amount: '20000' });
  assert.equal(r.verdict, 'BLOCK');
  const byId = Object.fromEntries(r.checks.map((c) => [c.id, c.status]));
  assert.equal(byId.fair_price, 'fail'); // $12,400 out for $20,000 in
  assert.equal(byId.liquidity, 'fail'); // 33% of liquidity
  assert.equal(byId.source_agreement, 'info'); // thin token has no market price
  assert.ok(Math.abs(r.metrics.shortfallPct - 38) < 0.1, String(r.metrics.shortfallPct));

  const b = await svc.buildSwap({ input_token: 'USDC', output_token: 'Thin1111111111111111111111111111111111111', amount: '20000', user_public_key: 'So11111111111111111111111111111111111111112' });
  assert.equal(b.built, false);
  assert.ok(!f.calls.some((c) => c.url.includes('/swap/v1/swap')));
});

test('allowed swap builds a transaction for the given wallet', async () => {
  const { svc, f } = serviceWith(solUsdc);
  const b = await svc.buildSwap({ inputToken: 'SOL', outputToken: 'USDC', amount: '1', userPublicKey: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wjGQRS4E5Z1Ub' });
  assert.equal(b.built, true);
  assert.equal(b.swapTransaction, 'AQID');
  const call = f.calls.find((c) => c.url.includes('/swap/v1/swap'));
  const body = JSON.parse(call.init.body);
  assert.equal(body.userPublicKey, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wjGQRS4E5Z1Ub');
  assert.equal(body.quoteResponse.outAmount, '139880000');
});

test('CAUTION needs explicit acceptance before building', async () => {
  const { svc } = serviceWith(solUsdc);
  // Tighten policy so the 0.1% shortfall triggers caution.
  const args = { input_token: 'SOL', output_token: 'USDC', amount: '1', max_shortfall_pct: 0.05, user_public_key: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wjGQRS4E5Z1Ub' };
  const r = await svc.check(args);
  assert.equal(r.verdict, 'CAUTION');
  assert.equal((await svc.buildSwap(args)).built, false);
  assert.equal((await svc.buildSwap({ ...args, accept_caution: true })).built, true);
});

test('unknown token price means BLOCK, not a guess', async () => {
  const { svc, f } = serviceWith([
    ['/onchain/networks/solana/tokens/multi/', { data: [fx('onchain-sol-usdc').data[0]] }],
    ['/simple/token_price/solana', {}],
  ]);
  const r = await svc.check({ input_token: 'SOL', output_token: 'Unkn1111111111111111111111111111111111111', amount: '1' });
  assert.equal(r.verdict, 'BLOCK');
  assert.equal(r.checks[0].id, 'data_available');
  assert.ok(!f.calls.some((c) => c.url.includes('jup.ag')), 'should not even ask for a quote');
});

test('market price endpoint failing falls back to onchain price', async () => {
  const { svc } = serviceWith([solUsdc[0], ['/simple/token_price/solana', 500], solUsdc[2]]);
  const r = await svc.check({ input_token: 'SOL', output_token: 'USDC', amount: '1' });
  assert.equal(r.tokens.input.refPriceSource, 'CoinGecko onchain token data');
  assert.equal(r.tokens.input.refPriceUsd, 140.12);
});

test('bad input gives a clear 400 error', async () => {
  const { svc } = serviceWith(solUsdc);
  await assert.rejects(svc.check({ input_token: 'NOTATOKEN', output_token: 'USDC', amount: '1' }), (e) => e.status === 400);
  await assert.rejects(svc.check({ input_token: 'SOL', output_token: 'SOL', amount: '1' }), (e) => e.status === 400);
  await assert.rejects(svc.check({ input_token: 'SOL', output_token: 'USDC', amount: 'abc' }), (e) => e.status === 400);
});

test('MCP: initialize, list tools, call check_swap', async () => {
  const { svc } = serviceWith(solUsdc);
  const h = createMcpHandler(svc);
  const init = await h({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(await h({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = await h({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((t) => t.name), ['check_swap', 'build_guarded_swap']);
  const call = await h({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'check_swap', arguments: { input_token: 'SOL', output_token: 'USDC', amount: '1' } } });
  assert.equal(call.result.isError, false);
  assert.equal(call.result.structuredContent.verdict, 'ALLOW');
  assert.match(call.result.content[0].text, /^ALLOW/);
  assert.match(call.result.content[0].text, /source: CoinGecko market price/);
  const bad = await h({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'check_swap', arguments: { input_token: 'X', output_token: 'USDC', amount: '1' } } });
  assert.equal(bad.result.isError, true);
});

test('wrong COINGECKO_PLAN is corrected automatically', async () => {
  const seen = [];
  const f = async (url, init) => {
    seen.push(url);
    if (url.startsWith('https://api.coingecko.com')) {
      return new Response('{"error_code":10010,"status":{"error_message":"If you are using Pro API key, please change your root URL"}}', { status: 400 });
    }
    return new Response(JSON.stringify(fx('onchain-sol-usdc')), { status: 200 });
  };
  const cg = createCoinGecko({ apiKey: 'k', plan: 'demo', fetchImpl: f, cacheMs: 0 });
  const r = await cg.onchainTokens(['So11111111111111111111111111111111111111112']);
  assert.ok(r.json.data);
  assert.equal(cg.plan, 'pro');
  assert.equal(seen.length, 2);
  assert.ok(seen[1].startsWith('https://pro-api.coingecko.com'));
});
