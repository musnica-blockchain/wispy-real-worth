# Real Worth by Wispy

**Your wallet says $4,000. Real Worth shows what you would actually get if you sold today, and how long it takes to sell in pieces without crashing the price.**

Built for the Superteam x CoinGecko **Long Tail** hackathon, Trading & Financial Markets track.

* Live demo: https://wispy-real-worth.vercel.app
* Demo video: https://youtu.be/31YTg_SUAXE
* Source: https://github.com/musnica-blockchain/wispy-real-worth

> Facts, never advice. The page never says what to buy or sell. Every number is an estimate from public market data; a real sale can pay more or less.

| Start | A real result | Coin page |
| --- | --- | --- |
| ![Start screen](screenshots/1-start-desktop.png) | ![Wallet result](screenshots/2-wallet-desktop.png) | ![Coin page](screenshots/3-coin-desktop.png) |

| Phone: result | Phone: sell in chunks | Type your coins |
| --- | --- | --- |
| ![Phone result](screenshots/4-result-phone.png) | ![Phone chunks](screenshots/5-chunks-phone.png) | ![Type coins](screenshots/6-typed-desktop.png) |

## What it does

Paste any wallet address, tap Connect wallet (read only), or type the coins you hold on an exchange. For every coin you see:

* **Wallet shows**: amount times price, the number every tracker displays.
* **Really worth**: what you would receive selling everything now, after trading fees, price impact and the network fee, using pool depth and exchange order books together.
* **You lose now**: the gap, in dollars and percent.
* **Sell in chunks**: pick the most you accept losing, or how fast you want out. Every notch is a real option from the coin's sell plan (0.1% to 100% of daily volume per day, up to 10 years), with days, loss and what you keep.
* **Coin page**: why a coin can or cannot sell, exchange vs on-chain split, network fee, a live Jupiter check on Solana, and a price chart scaled to the holding.

Supported: Solana, 16 EVM networks (Ethereum, Base, Arbitrum, BNB Chain, Polygon, Optimism, Avalanche, Linea, zkSync, Unichain, World Chain, HyperEVM, Monad and more), Bitcoin (legacy, SegWit bc1q, Taproot bc1p), Tron, TON, Sui and Hyperliquid. People whose coins sit on an exchange (Coinbase, Binance, Revolut X, ICONOMI) use **Type coins**: no address needed.

Recorded demo wallets (addresses the organisations publish themselves, or the first Bitcoin address) open instantly and are labelled as recorded; pasted wallets are always live.

## How the number is built

For one holding (`lib/exit.js`, `lib/estimate.js`, `lib/cex.js`, `lib/volume.js`):

1. **On-chain pools.** Price, top pools, reserves, 24 h volume and recent trades from CoinGecko on-chain data. Each pool is modelled (constant product, pump.fun curve, concentrated liquidity with an empirical depth fitted to the pool's last 300 trades) and the sale is split across pools by best marginal price, the way a router does.
2. **Exchange order books.** CoinGecko ticker depth (the cost to push the price down 2%) for coins listed on exchanges. Only green-rated venues or well-known exchanges count. Depth is never extrapolated: what no venue can absorb is valued by the on-chain model or counted as $0 and flagged.
3. **Network fees.** One swap per sale and one per chunk: Solana lamports, live EVM gas, Bitcoin sat/vB from mempool, plus small fixed costs for Tron, TON, Sui. A $10 coin on Ethereum shows gas eating it.
4. **Coins without a pool or order book.** Instead of "No data", the app estimates from the coin's 24 h volume and recent price swings (square-root market-impact law), bounded by pool depth when a pool exists. It is labelled "Estimated from 24 h volume". A coin with no trades in 24 hours is shown as unsellable.
5. **Sell in chunks.** Never sell more than N% of the combined daily volume per day. Equal pieces are simulated against today's venues (a simulation, not a forecast).
6. **Proof (Solana).** Jupiter's live quote for the same raw amount, with our miss in %.

### How accurate is it

Tested before the app was built (`spike/RESULTS.md`): 135 sales of 44 Solana coins ($0.20 to $100,000) compared with live Jupiter quotes taken seconds apart. Median miss 0.65%, 90th percentile 7.1%, worst 28.9%. `test/accuracy.test.js` re-runs this on the saved sales.

Where it is wrong, and what the page does about it:

* **Liquidity CoinGecko cannot see.** Jupiter also routes through private market makers, so for big sales of mid-size coins our number is a floor.
* **Whale size.** When a position is bigger than all the depth visible, the unsold part is counted as $0 and flagged. The "Really worth" of a 140,000 BTC wallet is therefore a lower bound.
* **Estimates for coins without depth** are model outputs and are marked as such.
* **Fast memecoins** move between the data read and the quote; every result shows its time.

## Setup

Needs Node 20 or newer. No build step, no framework, no runtime dependencies.

```bash
git clone https://github.com/musnica-blockchain/wispy-real-worth && cd wispy-real-worth
cp .env.example .env
npm install
npm run dev
npm test
npm run smoke
npm run shots
node scripts/record.js
```

`npm install` is only for the browser layout tests and screenshots (`playwright-core`). `npm test` needs no network. `npm run smoke` calls the live APIs. See `.env.example` for every variable.

* With a CoinGecko key, requests go to `https://pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header. The key lives only in the serverless functions; the browser never sees it. No secret is in this repository.
* Without a key it falls back to the public GeckoTerminal API (about 30 requests a minute): slow, but the recorded demo wallets work.
* Deploy on Vercel: `public/` is the static site, `api/*.js` are the functions (60 s limit); `server.js` is only the local dev server. Set `COINGECKO_API_KEY` in the project environment.

## How CoinGecko API is used

CoinGecko data is the source of every number. The client is `lib/gecko.js` (key header, pacing, 429 backoff, cache); calls are in `lib/collect.js`, `lib/cex.js`, `lib/native.js`, `lib/history.js`, `lib/logos.js` and `lib/handlers.js`.

| Endpoint | Used for |
| --- | --- |
| `onchain/networks/{network}/tokens/multi/{addresses}` | Solana wallets: price, name, logo, decimals, reserve, 24 h volume |
| `onchain/wallets/{address}/balances` (Analyst) | EVM wallets across 16 networks in one call |
| `onchain/networks/{network}/tokens/{address}/pools` | top pools: reserve, DEX type, prices, volume |
| `onchain/networks/{network}/pools/{pool}/trades` | empirical impact curve and fee for concentrated pools |
| `onchain/networks/{network}/pools/{pool}/ohlcv/{day,hour,minute}` | 7-day volume for the sell plan, chart and volatility |
| `onchain/networks/{network}/tokens/{address}/info` | logos and token details |
| `coins/{id}/tickers?depth=true` | exchange order-book depth, spread, volume |
| `coins/markets`, `search`, `coins/{id}/market_chart` | prices and logos for Bitcoin, Tron, TON, Sui, Hyperliquid and typed coins; search; charts |
| `onchain/wallets/{address}/pnl` (Analyst) | "bought for" on the public demo wallets |

CoinGecko data is attributed in the footer of every page ("Data provided by CoinGecko", "On-chain data provided by GeckoTerminal", both linked). This project is not affiliated with or endorsed by CoinGecko.

## How Solana is used

* `lib/solana.js` reads wallets with plain JSON-RPC: `getBalance` and `getTokenAccountsByOwner` for both the SPL Token and Token-2022 programs, merged and exact (BigInt).
* Solana on-chain pool data and trades drive the sale model (Raydium, Orca, Meteora, pump.fun).
* The exact raw amount read from the chain goes to Jupiter's quote API to audit the same sale on the Solana DEX routes.
* Connect wallet reads the public address from Phantom, Solflare or Backpack. Nothing is ever signed or sent.

## What was built since 1 Dec

Everything here is new code, written in this repository from 11 Dec 2026 (first commit). It is not a Builder Kit recipe.

* `spike/`: the go/no-go experiment on 135 saved sales.
* `lib/`: sale model, exchange depth, fees, volume estimate, native chains, history, wallets.
* `api/`, `server.js`: the endpoints and a dev server.
* `public/`: the mobile-first page with a swipe deck on phones, no framework, no third-party scripts.
* `test/`, `scripts/`: unit, accuracy and layout tests, live smoke test, recording and screenshots.

## Tests

`npm test` runs about 100 tests without network: the maths against closed forms, the 135-sale accuracy set, CoinGecko client behaviour, every address type, exchange depth and fees, the volume estimate, and a Playwright layout run at 360 to 1920 px (no sideways scroll, nothing clipped, numbers never overlap).

## License

MIT, see `LICENSE` (the code). The Wispy name and logo are not covered by it. Fonts: SIL Open Font License 1.1.

Data provided by [CoinGecko](https://www.coingecko.com/?utm_source=wispy-real-worth&utm_medium=referral). On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com/?utm_source=wispy-real-worth&utm_medium=referral).
