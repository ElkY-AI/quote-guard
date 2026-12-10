# Superteam Earn submission text (copy and paste)

**Project name:** Quote Guard

**One-liner:** A pre-swap safety check for AI trading agents on Solana: every Jupiter quote is checked against CoinGecko market and onchain data before a wallet signs.

**Description:**
AI agents execute swaps on Solana and trust whatever quote they get. Quote Guard is the check they run first. It takes the live Jupiter quote and compares it with CoinGecko's aggregated market price and onchain DEX data: quote value vs market value, worst case after slippage, trade size vs DEX liquidity, agreement between price sources, and data freshness. It returns ALLOW, CAUTION or BLOCK, with every number linked to its source; no model invents a figure.

Agents use it as a remote MCP server (add the URL as a connector in Claude or any MCP client) with two tools: check_swap and build_guarded_swap, which only returns an unsigned transaction when the guard passes. People use the web app, which re-checks on the server and lets them sign with Phantom, Solflare or Backpack.

**How CoinGecko API is used:** /onchain/networks/solana/tokens/multi (decimals, onchain price, liquidity, last trade, top pool) and /simple/token_price/solana (market price, update time, 24h change) are the reference every quote is judged against. Key stays server-side.

**How Solana is used:** live Jupiter routing over Solana DEXes, wallet connect and transaction signing, Solscan links for route pools and the final transaction, and Solana onchain liquidity data for long-tail SPL tokens.

**Links:** live app, GitHub repo, demo video (fill in).
