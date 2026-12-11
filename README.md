# Quote Guard

> **Why it matters:** AI agents are starting to move real money on Solana, and today they sign whatever quote they are handed. Quote Guard is the one call that stops a bad trade before the wallet signs it.

**A pre-swap safety check for AI trading agents on Solana.** Before an agent (or a person) signs a swap, Quote Guard gets the live Jupiter quote and checks it against CoinGecko's market and onchain data. It answers **ALLOW**, **CAUTION** or **BLOCK**, and every number in the answer shows where it came from.

- Live app: https://quote-guard-chi.vercel.app
- Agent connector (MCP): `https://quote-guard-chi.vercel.app/api/mcp`
- Demo video: https://youtu.be/V5FbbmWHJFk (includes a real mainnet swap, confirmed on Solscan)

Built for the CoinGecko x Superteam **Long Tail** hackathon, AI Agents track. Everything here was built from 1 Dec 2026.

> **About Phantom's warning:** the site went live on 10 Dec 2026, and Phantom's automatic scanner flags many brand-new sites. A review was requested from Phantom on 11 Dec. Quote Guard only asks the wallet to connect. Every swap is a standard Jupiter transaction that Phantom shows in full before you approve it, and all the code is in this repo. Checks, the agent connector and the API need no wallet at all.

## The problem

AI agents now execute swaps on Solana with real money. They trust whatever quote the router returns. If a pool is thin, a price is stale, a token is depegged or a pool has been pushed off price, the agent signs a bad trade and nobody notices until the money is gone. A person sees "price impact" in a wallet. An agent sees a number and goes ahead.

Quote Guard is the check an agent runs before it signs. It is deterministic: no model invents a figure. Each verdict is built from API responses, and each figure in it is linked to its source.

## What it checks

| Check | What it compares | Default policy |
|---|---|---|
| Quote vs market price | USD value of what you receive (Jupiter quote x CoinGecko price) vs USD value of what you send | Caution above 1% below market, block above 3% |
| Worst case after slippage | Jupiter's minimum received (after your slippage setting) valued at CoinGecko prices | Caution if it could land beyond the block limit |
| Trade size vs liquidity | Trade USD size vs the thinner token's total DEX liquidity (CoinGecko onchain) | Caution above 2%, block above 10%, caution if a token has under $50k liquidity |
| Price sources agree | CoinGecko aggregated market price vs CoinGecko onchain DEX price for each token | Caution above a 2% gap, block above 10% |
| Data is fresh, market is calm | Market price age, last DEX trade time, 24h price change | Caution on stale data or a 24h move above 25% |
| Price data available | Is there a price and decimals for both tokens? | Block. Quote Guard never approves a swap it cannot price |

Every limit can be changed per request, so each agent can carry its own policy.

## Three ways to use it

1. **Web app.** Pick tokens and an amount, see the verdict with sources, then swap with Phantom, Solflare or Backpack. The swap button is disabled on BLOCK, and needs a tick box on CAUTION. The server re-runs the check right before it builds the transaction.
2. **Remote MCP server for agents** at `/api/mcp`. Add the URL to Claude as a custom connector (Settings → Connectors → Add custom connector), or to any MCP client. Tools:
   - `check_swap`: read-only verdict, with every number and its source.
   - `build_guarded_swap`: returns an unsigned Solana transaction only if the verdict is ALLOW (or CAUTION with `accept_caution: true`). A BLOCK never produces a transaction.
3. **Local MCP server (stdio)** for Claude Desktop, Claude Code, Cursor or a Solana Agent Kit setup:
   ```json
   { "mcpServers": { "quote-guard": {
       "command": "node", "args": ["/path/to/quote-guard/mcp-stdio.js"],
       "env": { "COINGECKO_API_KEY": "your-key", "COINGECKO_PLAN": "pro" } } } }
   ```

There is also a plain HTTP API: `GET /api/check?in=SOL&out=USDC&amount=1` (optional: `slippage_bps`, `max_shortfall_pct`, `block_shortfall_pct`, `max_liquidity_share_pct`, `block_liquidity_share_pct`).

## How CoinGecko API is used

CoinGecko data is the reference that every quote is judged against. Two endpoints are called for each check, for both tokens in one request each:

- **`/onchain/networks/solana/tokens/multi/{mints}?include=top_pools`**: token decimals (used to size the trade exactly), onchain DEX price, total DEX liquidity (`total_reserve_in_usd`), 24h volume, last trade time, and the top pool (linked as evidence on GeckoTerminal).
- **`/simple/token_price/solana?contract_addresses=…&include_last_updated_at=true&include_24hr_change=true&include_24hr_vol=true`**: the aggregated market price, its update time and 24h change.

The market price is the reference when CoinGecko has one; the onchain price is used for long-tail tokens that only trade on DEXes. When both exist, Quote Guard cross-checks them, because a large gap is a sign of a depegged or pushed pool. Responses are cached for 15 seconds to save calls.

The API key stays on the server (Vercel environment variable), is sent only in a request header, and never appears in a response. "Data by CoinGecko API" is shown wherever data appears, in the app and in every agent answer.

## How Solana is used

- **Jupiter routing over Solana DEXes**: each check uses a live Jupiter quote (route, amounts, minimum received, slot). Each route step links to its pool account on Solscan.
- **Wallet signing**: the app connects a Solana wallet (Phantom, Solflare, Backpack). The server builds an unsigned versioned transaction with Jupiter only after the guard passes, and the user signs and sends it from their wallet. The result links to Solscan.
- **Onchain data**: liquidity, DEX prices and last-trade times come from CoinGecko's Solana onchain data, so long-tail SPL tokens with no centralized listing can still be checked.
- **Agents**: `build_guarded_swap` returns a Solana transaction for an agent's wallet, so an agent that runs its own keypair can add the guard in one call.

## Run it yourself

Needs Node.js 18 or newer. No packages to install.

```bash
git clone https://github.com/<you>/quote-guard && cd quote-guard
cp .env.example .env       # then put your CoinGecko key in .env
npm start                  # http://localhost:3000
npm test                   # 11 tests on saved sample responses, no network needed
```

A free CoinGecko Demo key works too: set `COINGECKO_PLAN=demo`. Jupiter needs no key (set `JUPITER_API_KEY` for higher rate limits).

### Deploy to Vercel

1. Import the GitHub repo at [vercel.com/new](https://vercel.com/new). No framework, no build command.
2. Add the environment variables `COINGECKO_API_KEY` and `COINGECKO_PLAN` (`pro` for an Analyst key, `demo` for a Demo key).
3. Deploy. The app is at `/`, the agent connector at `/api/mcp`.

## Project layout

```
api/check.js        HTTP check endpoint
api/swap-tx.js      re-checks, then builds the unsigned swap transaction
api/mcp.js          remote MCP server (Streamable HTTP, stateless)
mcp-stdio.js        local MCP server (stdio)
lib/guard.js        the checks and the verdict
lib/coingecko.js    CoinGecko client and parsers
lib/jupiter.js      Jupiter client
public/index.html   web app
test/               tests with saved sample responses (test data only)
```

## Screenshots

Taken from the live app with real CoinGecko and Jupiter data on 10 Dec 2026.

**1 SOL to USDC: ALLOW.** The quote matches CoinGecko's market price.

![ALLOW: 1 SOL to USDC](docs/screenshots/1-allow-1-sol-usdc.jpg)

**2,000 SOL to WIF: BLOCK.** The quote is 6.35% below market value and the trade is 5% of WIF's DEX liquidity.

![BLOCK: 2,000 SOL to WIF](docs/screenshots/2-block-2000-sol-wif.jpg)

**Every number shows its source.**

![Evidence table](docs/screenshots/3-evidence.jpg)

**Agent connector.** Paste one URL into Claude or any MCP client.

![Agent connector](docs/screenshots/4-agent-connector.jpg)

## Limits

- Quote Guard judges price and liquidity. It does not judge whether a token itself is a scam.
- Prices move. A verdict is a snapshot at `checkedAt`; the server re-checks right before building a transaction.
- The public demo has a per-IP rate limit so it can't drain the API key.
- Not financial advice. Quote Guard never holds keys or funds.

## License

MIT
