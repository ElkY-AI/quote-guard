# Demo video script (under 3 minutes)

Record with Loom (free) or any screen recorder. Use the live app, real data only. Speak plainly; read the lines below if that helps.

**0:00 to 0:20 — The problem** (show the app's home page)
> "AI agents now trade real money on Solana. They sign whatever quote the router gives them. If the pool is thin or a price is off, nobody stops the trade. Quote Guard is the check an agent runs before it signs."

**0:20 to 0:50 — A fair trade** (click the "1 SOL → USDC" preset)
> "Here's one SOL into USDC. Quote Guard pulls the live Jupiter quote and CoinGecko's market and onchain prices. The quote is within a fraction of a percent of market value, the trade is tiny next to liquidity, and both CoinGecko price sources agree. Verdict: ALLOW."
Open one check and point at the sources column: "Every number links to where it came from."

**0:50 to 1:25 — A bad trade** (click a big preset, e.g. "2,000 SOL → WIF", or paste a small long-tail token mint with a large amount until it shows BLOCK)
> "Now a big trade into a thinner market. Quote Guard sees the quote is worth X% less than market value and the trade is Y% of all the liquidity. Verdict: BLOCK. The swap button is gone; the server will not even build the transaction."
(Say the real numbers on screen.)

**1:25 to 2:20 — An AI agent using it** (Claude with the Quote Guard connector turned on)
Type: "I want to swap 2,000 SOL into WIF right now. Check it with Quote Guard first and tell me if I should."
> "Claude calls Quote Guard's check_swap tool, gets the verdict and explains it with the exact numbers and sources. It refuses the blocked trade."
Then: "OK, what about 1 SOL?" → ALLOW.

**2:20 to 2:50 — A real swap** (back in the app, connect Phantom, run a small ALLOW swap, e.g. 0.05 SOL → USDC)
> "When the guard allows it, the server re-checks, builds the transaction, and my wallet signs it. Here it is on Solscan."

**2:50 to 3:00 — Close**
> "Quote Guard: one call before every swap. Data by CoinGecko API, built on Solana."
