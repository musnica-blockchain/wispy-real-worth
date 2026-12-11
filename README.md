# Real Worth by Wispy

**Your wallet says $4,000. Real Worth shows what you would actually get if you sold today, and how many days it takes to get out without crashing the price.**

Paste any Solana wallet address (no sign-in, no wallet connection). For every coin it holds you see:

* **Shown**: amount times price, the number every tracker displays.
* **Real worth**: the estimated USD you would receive selling the whole position now into USDC, after pool fees and price impact, split across the coin's pools the way a router would.
* **Days to exit**: how long it takes if you never sell more than 5, 10 or 20% of the daily trading volume (you pick), with a calm "sell in pieces" simulation.
* **Proof panel**: for every estimate, a live [Jupiter](https://jup.ag) quote for the same sale and our miss in %. The page audits itself in public.
* Totals at the top: "Shown $X, real worth $Y (-Z%)".

Built for the Superteam x CoinGecko **Long Tail** hackathon, Trading track.
Live demo: LIVE_DEMO_URL (placeholder, added when deployed)
Team on X: TEAM_HANDLES

> Facts, never advice. The page never says what to buy or sell. These are estimates from public pool data; real sales can pay more or less.
> Data by [CoinGecko API](https://www.coingecko.com/en/api)

| Start | A public wallet | Exit plan |
| --- | --- | --- |
| ![Start screen](screenshots/1-start-desktop.png) | ![Wallet result](screenshots/2-wallet-desktop.png) | ![Exit plan](screenshots/3-exit-plan-desktop.png) |

Proof panel: [desktop](screenshots/4-proof-desktop.png). Phone (390 px wide): [start](screenshots/1-start-phone.png), [wallet](screenshots/2-wallet-phone.png), [exit plan](screenshots/3-exit-plan-phone.png), [proof](screenshots/4-proof-phone.png).
The screenshots show real answers (CoinGecko, Solana RPC and Jupiter) recorded on 11 Dec 2026 for a **public, program-owned vault** (an address that no person holds a key to), saved in `test/fixtures/demo`.

## Why this number matters

A tracker multiplies your balance by the last trade price. That is the price of the *next small trade*. Selling a large position moves the price against you, and in a thin pool a "$640" bag can pay $91. Real Worth computes the price of *your whole sale*, and shows how long a patient exit takes.

## How it works

For one holding the server does this (`lib/exit.js`, `lib/estimate.js`):

1. Read the coin's price and its top pools (reserve in USD, DEX, 24 h volume) and the recent trades of the biggest pool(s), all from CoinGecko on-chain data.
2. Model each pool and split the sale across pools by best marginal price (what a router does):

| Pool type (CoinGecko dex id) | Model |
| --- | --- |
| constant product (pumpswap, raydium, meteora-damm-v2, others) | x*y=k, depth = reserve / 2 per side, fee |
| pump.fun bonding curve | constant product with the curve constants; virtual SOL = sqrt(price in SOL x 30 x 1.073e9) |
| Raydium CLMM, Orca Whirlpool, PancakeSwap v3 | constant product with an *empirical* depth: regression of price change on net signed flow over the pool's last 300 trades (falls back to reserve / 2 when the fit is weak) |
| Meteora DLMM | same as CLMM |

The fee is read from the trades (consecutive small buy/sell pairs differ by 2 x fee), default 0.25% (1.25% on the pump.fun curve), plus 0.03% for a SOL hop. Pools whose own price is more than 25% away from the coin's price are ignored (CoinGecko lists look-alike pools with fake reserves). A price-impact number is split from the fees with a tiny-sale baseline.

3. **Days to exit** = position value / (share x USD volume the pools traded in 24 h), rounded up. "Sell in pieces" simulates equal daily pieces against today's pools (pools and price assumed unchanged, so it is a simulation, not a forecast; beyond 90 days only the day count is shown).
4. **Proof**: Jupiter's live quote for exactly the same raw token amount into USDC, then `miss = (our estimate - Jupiter) / Jupiter`.

### How accurate is it

Tested before the app was built (the "spike", `spike/RESULTS.md`): 135 sales of 44 Solana coins ($0.20 to $100,000, from SOL to dying memecoins) compared with live Jupiter quotes taken seconds apart. Run 2 (14 coins, 42 sales) used parameters frozen before it was looked at.

| Set | Sales | Median miss | 90th percentile | Worst |
| --- | --- | --- | --- | --- |
| All, shipped pipeline (`test/accuracy.test.js`) | 135 | **0.65%** | 7.1% | 28.9% |
| Run 2, out-of-sample | 42 | 0.62% | | |

Where it is wrong, and what the page does about it:

* **Liquidity CoinGecko cannot see.** Jupiter also routes through private market makers (BisonFi, Scorch, GoonFi, HumidiFi...) whose inventory is not in pool reserves. For big sales in mid-size coins our number is too *low* (a floor): a $27,000 JTO sale was estimated at $18.2k, Jupiter paid $25.6k (-29%). The proof panel shows it, and says "Jupiter pays more" when we are more than 5% under.
* **Fast memecoins move between the pool read and the quote** (10 to 40 seconds): two memecoins moved 10 to 20% in that time. Every result shows its quote time.
* **Dust pools** (a $1 pool): the answer "you would get almost nothing" is right but meaningless.

## Setup

Needs Node 20 or newer. No build step, no framework, no runtime dependencies.

```bash
git clone <this repo> && cd wispy-real-worth
cp .env.example .env        # then edit it (see below)
npm install                 # only for the screenshots and the browser layout test (playwright-core)
npm run dev                 # http://localhost:3000
npm test                    # unit + accuracy + layout tests, no network
npm run smoke               # live check against the real APIs (15 CoinGecko requests with a key, 24 on the public tier with 429 retries; fails above 30)
npm run shots               # regenerate /screenshots from the recorded real answers
node scripts/record.js      # re-record those answers (live APIs; slow without a CoinGecko key)
```

### .env.example

```
COINGECKO_API_KEY=                                   # your CoinGecko key (empty = free public API)
COINGECKO_BASE=                                      # empty = pro host with a key, public API without one
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
JUPITER_QUOTE_URL=                                   # optional, default https://lite-api.jup.ag/swap/v1/quote
```

* With a CoinGecko key, requests go to `https://pro-api.coingecko.com/api/v3/onchain` with the `x-cg-pro-api-key` header (a free Demo key: set `COINGECKO_BASE=https://api.coingecko.com/api/v3/onchain`, sent as `x-cg-demo-api-key`). The key lives only in the serverless function; the browser never sees it. No secret is in the repository.
* Without a key (and `COINGECKO_BASE` empty) it uses the public `https://api.geckoterminal.com/api/v2` (same data shapes, about 30 requests a minute). The client spaces calls 2.3 s apart and backs off on 429, so a wallet of 12 coins takes several minutes that way. **Use a key for a live demo.**
* `SOLANA_RPC_URL`: the public mainnet endpoint reads wallets (`getBalance`, `getTokenAccountsByOwner`) but is rate limited; any provider endpoint works better.

### Deploy

A Vercel-style project: `public/` is the static site, `api/wallet.js` and `api/token.js` are the serverless functions (Node 20, no dependencies, `maxDuration` 60 s). Set the variables in the project settings. `npm run smoke -- --url https://YOUR_SITE` checks a deployed copy.

## How CoinGecko API is used

CoinGecko on-chain data is the core of every number in the table: price, depth, fee, volume. The client is `lib/gecko.js` (key header, spacing for the free tier, 429 backoff, 60 s cache); calls are in `lib/collect.js` and `lib/handlers.js`.

| Endpoint (network `solana`) | Used for |
| --- | --- |
| `tokens/multi/{addresses}` | one call per 30 coins held: price, name, logo, decimals, total reserve and 24 h volume. This is the first screen of the table and ranks the holdings |
| `tokens/{address}/pools` | the coin's top 20 pools: reserve in USD, DEX (= pool type), both prices (including the native SOL price for pump.fun curve pools), 24 h volume |
| `pools/{pool}/trades` | the last 300 trades of the biggest pool and of concentrated-liquidity pools in the top 3: the empirical impact curve for CLMM / DLMM pools, and the fee read from consecutive buy/sell pairs. `is_anomalous` trades are left out |
| `tokens/{address}` | the price, when it was not just read by the wallet look-up (reused for 2 minutes otherwise) |

Per coin that is about 3 requests (pools, 1 to 3 trade lists); a wallet look-up adds 1 per 30 coins. Everything is cached for 60 seconds, identical requests share one run, and one visitor is limited per minute so the quota lasts. "Data by CoinGecko API" is on the page, in the proof panel footer and in the footer.

Jupiter is only the auditor. No figure in the table, the totals or the exit plan comes from Jupiter; it is shown next to ours so a reader can judge the estimate.

Not used, honestly: the Analyst-tier wallet endpoints (balances, PnL, trades by wallet), liquidity events and OHLCV. No key was available while this was built, so balances come from the Solana RPC. They are the obvious next step (wallet PnL for "bought for / shown / real", liquidity events for "pool now vs. peak", OHLCV for a 7-day volume average).

## How Solana is used

`lib/solana.js` talks plain JSON-RPC (no SDK):

* `getBalance` plus `getTokenAccountsByOwner` (`jsonParsed`) for **both** token programs (SPL Token and Token-2022): everything a wallet holds, read straight from the chain. Several accounts of one coin are merged, native and wrapped SOL are added together, NFTs and empty accounts are skipped, and amounts are exact integers (BigInt) up to 1e30.
* The exact raw integer amount read from the chain is the amount sent to the quote, so the proof panel audits the same sale.
* Jupiter's quote API reads the Solana DEX routes (Raydium, Orca, Meteora, pump.fun and private AMMs) for the live comparison.
* Every wallet links to Solscan so a reader can verify the balances.

No wallet connection, no signature and no transaction: the app only reads public data and never touches funds.

## What was built since 1 Dec

Everything in this repository is new code, written from 1 Dec 2026 in this fresh repo (first commit 11 Dec 2026). It is not a CoinGecko Builder Kit recipe and not a re-skin of one.

* `spike/`: the go/no-go experiment (collector, evaluator, 135 saved sales, results): [spike/RESULTS.md](spike/RESULTS.md)
* `lib/estimate.js`: the pool models and the router split; `lib/exit.js`: real worth, fees vs impact, exit plan, flags
* `lib/gecko.js`, `lib/solana.js`, `lib/jupiter.js`, `lib/collect.js`: data collection (rate limit aware, cached, partial failures survive)
* `lib/handlers.js`, `api/wallet.js`, `api/token.js`, `server.js`: the two endpoints and a dev server
* `public/`: the mobile-first page (360 to 1920 px), self-hosted fonts, no framework, no third-party scripts
* `test/`, `scripts/smoke.js` (live), `scripts/record.js`, `scripts/shots.js`

Honest limits: it reads public data and models pools; it cannot see private liquidity, price moves after the read, or what a real swap's slippage setting would allow. Wallets with thousands of token accounts need a better RPC than the public one, and only the 12 biggest coins (at least $1 each, ranked by what the pools could really absorb) get a full check.

## Tests

```bash
npm test
```

* `test/exit.test.js`: the maths against closed forms (constant product, fees, impact, days to exit, junk pools, huge positions).
* `test/accuracy.test.js`: the 135 saved real sales: median under 2% (measured 0.65%), p90 under 10%, worst under 35%, out-of-sample run under 2%.
* `test/clients.test.js`, `test/handlers.test.js`: CoinGecko client (key header, spacing, cache, 429), Solana wallet reads (merge, native + wrapped SOL, NFTs, big numbers), Jupiter, and the two endpoints (bad input, caches, limits, outages, call order).
* `test/layout.test.js`: Playwright at 360, 390, 768, 1280 and 1920 px on the real recorded answers: no sideways scroll, nothing clipped, wording checked.
* `scripts/smoke.js`: live, against the real APIs.

## Team

TEAM_HANDLES

## License

MIT, see `LICENSE`. Fonts: SIL Open Font License 1.1.

Data by [CoinGecko API](https://www.coingecko.com/en/api)
