# Real Worth spike: can we estimate the real exit value from CoinGecko on-chain data?

Date: 11 Dec 2026. Verdict: **GO**. Median error against live Jupiter quotes is 0.73% (limit was 10%).

## What was built
`spike/lib/estimate.js` turns CoinGecko on-chain data (token price, top pools with reserve and dex id, last 300 trades of the top 3 pools) into "USD you would get by selling N tokens now, into USDC":

| pool type (CoinGecko dex id) | model |
|---|---|
| constant product (pumpswap, raydium, meteora-damm-v2, others) | x*y=k with depth = reserve_in_usd / 2 per side, fee |
| pump.fun bonding curve (pump-fun) | constant product with the curve constants: virtual SOL = sqrt(price_in_SOL x 30 x 1.073e9), no reserve needed |
| Raydium CLMM, Orca Whirlpool, PancakeSwap v3 (clmm) | constant product with an empirical depth: regression of price change on net signed flow over the pool's last 300 trades (ln-price moves by about 2/depth per USD of net flow); if the fit is weak (r < 0.5) or no trades: reserve / 2 |
| Meteora DLMM (dlmm) | same as CLMM |

The fee is read from the trades (consecutive small buy/sell pairs differ by 2 x fee), default 0.25% (1.25% pump.fun curve). Pools are used only if paired with SOL or a stablecoin and priced within 25% of the token price. The sale is then split across all usable pools by greedy best marginal price (what a router does), plus a 0.03% hop cost for SOL-paired routes. Prices are the token's `price_usd` (every pool is aligned to it; per-pool prices were noisier).

## How it was tested
- `spike/collect.js`: per token, CoinGecko token + pools right before 3 live Jupiter quotes (`lite-api.jup.ag`, token to USDC, sale sizes about 0.16%, 0.8% and 4% of the pool liquidity, from $2 to $100,000) and a $3 "fee probe"; trades afterwards. Requests: Jupiter at most 1 per second, CoinGecko public API with 3.5 s gaps (it still answered 429 on about 40% of the calls and the client backed off).
- Run 1 (33 tokens, used to build the estimator, dev/holdout split by token hash) and run 2 (16 NEW tokens picked by address hash, stratified by pool type, estimator parameters frozen = out-of-sample).
- Error = (our estimate - Jupiter out) / Jupiter out, in USD received.
- Tokens dropped: 4 (1b, DERP, MAYHEM, pruple) had no Jupiter route (pump.fun curve tokens that graduated or died while we ran), 1 (CoT) had no pool paired with SOL or a stablecoin. 44 tokens and 135 test sales remain.

## Results (`spike/results.json`)
| set | sales | tokens | median error | mean | 90th pct | worst |
|---|---|---|---|---|---|---|
| run 2, out-of-sample | 42 | 14 | **0.62%** | 1.89% | 3.14% | 13.26% (a 20-cent dust sale) |
| run 1, development | 93 | 31 | 0.80% | 2.68% | 7.85% | 28.87% |
| **all** | **135** | **44** | **0.73%** | 2.44% | 7.10% | **28.87%** |

The median is helped by small sales that lose little. Harder cases: sales where Jupiter itself loses at least 2% (n=63): median error 1.64%. Loss over 5% (n=34): median 1.84%, 90th percentile 13.3%. By dominant pool type (median error): constant product 0.60%, DLMM 0.74%, CLMM 0.80%, pump.fun curve 1.65%. The "impact-only" gap (cost of size beyond a tiny sale, which removes fees and price staleness) has a median of 0.23 percentage points.

## Where it is wrong (say this honestly in the app)
1. **Liquidity CoinGecko does not see.** Jupiter routes much volume through private "prop" AMMs (BisonFi, Scorch, GoonFi, HumidiFi...). Their inventory is not in pool reserves. For big sales in mid-cap tokens our estimate is too LOW (conservative): JTO $27K sale: we say 18.2K, Jupiter pays 25.6K (-28.9%); $87K-$100K sales of ORCA, WBTC, STONK, JUP: -6% to -9%. Product wording: "at least, from the pools CoinGecko tracks".
2. **Fast memecoins move between snapshots** (data is 10-40 s old by the time you compare): BITPE and LOVE (their last trades show a falling price) were about 10% and 20% lower at quote time than at the CoinGecko read the CoinGecko read and the quote (we were +10% and +24% too high). Show "as of HH:MM:SS" and re-fetch right before comparing.
3. **Dust pools** (a $1 pool, 98% loss): right answer, but meaningless.
4. API budget: about 5 CoinGecko calls per token (token, pools, 3 trade lists). A 10-token wallet is about 50 calls, fine with a key (the public tier is not).

## What is next if GO
Wallet balances (CoinGecko wallet endpoint or Solana RPC), cache per token for 60 s, batch pools with the multi endpoints, the proof panel from `collect.js`'s Jupiter code, the days-to-exit from pool OHLCV volume, UI.

## Files
`spike/lib/estimate.js` (estimator), `spike/lib/gecko.js` (client), `spike/collect.js` (snapshots), `spike/evaluate.js` and `spike/report.js` (comparison), `spike/make-fixtures.js`, `spike/fixtures/run1|run2` (saved raw inputs and Jupiter quotes, so every number reproduces offline: `node spike/report.js`), `spike/test/estimate.test.js` (node --test).

## All test sales
| token | run | sale | est. pool type | Jupiter out $ | our est. $ | error | Jupiter loss | our loss | Jupiter route |
|---|---|---|---|---|---|---|---|---|---|
| ABR | 1 | $190 | cp | 187.93 | 188.87 | +0.50% | 1.09% | 0.60% | Pump.funAmm100 BisonFi100 |
| ABR | 1 | $950 | cp | 928.06 | 932.46 | +0.47% | 2.31% | 1.85% | Pump.funAmm100 BisonFi100 |
| ABR | 1 | $4751 | cp | 4367.64 | 4387.55 | +0.46% | 8.07% | 7.65% | Pump.funAmm100 Scorch64 BisonFi100 |
| BITPE | 1 | $133 | cp | 119.89 | 131.87 | +9.99% | 9.85% | 0.85% | Pump.funAmm100 BisonFi100 |
| BITPE | 1 | $663 | cp | 590.54 | 649.11 | +9.92% | 10.93% | 2.09% | Pump.funAmm100 BisonFi100 |
| BITPE | 1 | $3313 | cp | 2786.00 | 3055.66 | +9.68% | 15.91% | 7.77% | Pump.funAmm100 BisonFi80 Deriverse82 |
| BONK | 1 | $1103 | dlmm | 1100.88 | 1099.98 | -0.08% | 0.19% | 0.27% | Scorch66 Whirlpool32 MeteoraDLMM2 |
| BONK | 1 | $5515 | dlmm | 5487.40 | 5483.43 | -0.07% | 0.50% | 0.57% | Scorch77 Whirlpool20 Whirlpool3 |
| BONK | 1 | $27574 | dlmm | 27294.53 | 27022.21 | -1.00% | 1.01% | 2.00% | Scorch66 MeteoraDLMM22 Whirlpool12 |
| CATE | 1 | $2483 | cp | 2444.41 | 2467.88 | +0.96% | 1.55% | 0.61% | MeteoraDLMM19 Pump.funAmm81 BisonFi100 |
| CATE | 1 | $12416 | cp | 12071.22 | 12202.53 | +1.09% | 2.78% | 1.72% | Pump.funAmm76 MeteoraDLMM24 BisonFi100 |
| CATE | 1 | $62082 | cp | 56999.62 | 57813.28 | +1.43% | 8.19% | 6.88% | MeteoraDLMM28 Pump.funAmm72 BisonFi100 |
| CLAUDIA | 1 | $1390 | cp | 1374.88 | 1380.73 | +0.43% | 1.09% | 0.67% | Pump.funAmm78 MeteoraDLMMPro22 BisonFi100 |
| CLAUDIA | 1 | $6950 | dlmm | 6799.87 | 6849.90 | +0.74% | 2.16% | 1.44% | MeteoraDLMM52 Pump.funAmm48 BisonFi100 |
| CLAUDIA | 1 | $34752 | dlmm | 32543.91 | 33080.69 | +1.65% | 6.35% | 4.81% | MeteoraDLMM60 Pump.funAmm40 BisonFi100 |
| CoT | 1 | $191 | cp | 190.18 | 189.83 | -0.18% | 0.43% | 0.61% | Pump.funAmm100 Deriverse100 |
| CoT | 1 | $955 | cp | 938.70 | 937.21 | -0.16% | 1.71% | 1.86% | Pump.funAmm100 BisonFi100 |
| CoT | 1 | $4776 | cp | 4415.58 | 4409.95 | -0.13% | 7.55% | 7.66% | Pump.funAmm100 BisonFi100 |
| ETCHY | 1 | $830 | dlmm | 823.92 | 819.96 | -0.48% | 0.73% | 1.21% | MeteoraDLMM100 BisonFi100 |
| ETCHY | 1 | $4149 | dlmm | 4059.62 | 4065.58 | +0.15% | 2.15% | 2.01% | MeteoraDLMM82 BisonFi100 MeteoraDAMMv218 |
| ETCHY | 1 | $20744 | dlmm | 19195.14 | 19546.90 | +1.83% | 7.47% | 5.77% | MeteoraDLMM69 BisonFi100 MeteoraDAMMv231 |
| FARTCOIN | 1 | $4000 | cp | 3976.58 | 3981.74 | +0.13% | 0.59% | 0.46% | Raydium71 Scorch18 Whirlpool11 |
| FARTCOIN | 1 | $20000 | cp | 19796.13 | 19759.36 | -0.19% | 1.02% | 1.20% | Raydium50 Scorch44 Whirlpool6 |
| FARTCOIN | 1 | $100000 | cp | 97120.67 | 95229.00 | -1.95% | 2.88% | 4.77% | Scorch38 Raydium58 Whirlpool4 |
| FUNNY | 1 | $65.8 | cp | 65.84 | 65.41 | -0.65% | -0.06% | 0.60% | Pump.funAmm100 Deriverse100 |
| FUNNY | 1 | $329 | cp | 325.04 | 322.92 | -0.65% | 1.20% | 1.85% | Pump.funAmm100 BisonFi100 |
| FUNNY | 1 | $1646 | cp | 1531.08 | 1519.96 | -0.73% | 6.98% | 7.66% | Pump.funAmm100 BisonFi92 Deriverse8 |
| JTO | 1 | $1080 | clmm | 1074.92 | 1056.33 | -1.73% | 0.47% | 2.19% | Whirlpool7 Whirlpool93 JupLendAMM100 |
| JTO | 1 | $5398 | clmm | 5329.33 | 4909.45 | -7.88% | 1.27% | 9.05% | Whirlpool94 JupLendAMM100 Whirlpool6 |
| JTO | 1 | $26989 | clmm | 25551.33 | 18174.39 | -28.87% | 5.33% | 32.66% | Whirlpool100 Whirlpool77 Meteora23 |
| JUP | 1 | $4000 | dlmm | 3995.72 | 3980.27 | -0.39% | 0.11% | 0.49% | Scorch52 Whirlpool48 BisonFi100 |
| JUP | 1 | $20000 | dlmm | 19933.52 | 19629.80 | -1.52% | 0.33% | 1.85% | Scorch50 Whirlpool50 BisonFi66 |
| JUP | 1 | $100000 | dlmm | 98921.63 | 91894.84 | -7.10% | 1.08% | 8.11% | MeteoraDLMM41 Scorch36 Whirlpool23 |
| LOVE | 1 | $2.3 | pumpcurve | 1.82 | 2.27 | +24.29% | 20.67% | 1.40% | Pump.fun100 BisonFi100 |
| LOVE | 1 | $11.5 | pumpcurve | 9.08 | 11.28 | +24.20% | 21.01% | 1.89% | Pump.fun100 BisonFi100 |
| LOVE | 1 | $57.7 | pumpcurve | 44.61 | 55.24 | +23.83% | 22.68% | 4.26% | Pump.fun100 BisonFi100 |
| MEW | 1 | $4000 | clmm | 3964.06 | 3986.07 | +0.56% | 0.90% | 0.35% | Raydium100 BisonFi63 Whirlpool34 |
| MEW | 1 | $20000 | clmm | 19701.90 | 19877.82 | +0.89% | 1.49% | 0.61% | Raydium100 BisonFi97 Scorch3 |
| MEW | 1 | $100000 | clmm | 95546.11 | 98096.00 | +2.67% | 4.45% | 1.90% | Raydium100 BisonFi99 GoonFiV21 |
| Nuanju | 1 | $2.1 | pumpcurve | 2.04 | 2.07 | +1.64% | 2.99% | 1.40% | Pump.fun100 RaydiumCLMM100 Byreal100 |
| Nuanju | 1 | $10.3 | pumpcurve | 9.94 | 10.11 | +1.65% | 3.45% | 1.86% | Pump.fun100 PancakeSwap100 |
| Nuanju | 1 | $51.4 | pumpcurve | 48.49 | 49.30 | +1.66% | 5.66% | 4.09% | Pump.fun100 BisonFi100 Byreal100 |
| ORCA | 1 | $3487 | clmm | 3476.04 | 3463.56 | -0.36% | 0.31% | 0.67% | Whirlpool77 Scorch51 Archer49 |
| ORCA | 1 | $17435 | clmm | 17243.45 | 17023.26 | -1.28% | 1.10% | 2.36% | Whirlpool83 Scorch52 Deriverse100 |
| ORCA | 1 | $87173 | clmm | 83437.07 | 78454.68 | -5.97% | 4.29% | 10.00% | Whirlpool74 OrcaV214 OrcaV212 |
| PENGUIN | 1 | $583 | clmm | 566.16 | 578.09 | +2.11% | 2.89% | 0.84% | Pump.funAmm100 BisonFi100 |
| PENGUIN | 1 | $2914 | cp | 2742.05 | 2842.61 | +3.67% | 5.90% | 2.45% | Pump.funAmm100 BisonFi95 BisonFi5 |
| PENGUIN | 1 | $14571 | cp | 11871.26 | 13156.19 | +10.82% | 18.53% | 9.71% | Pump.funAmm100 BisonFi89 BisonFi11 |
| POPCAT | 1 | $3951 | cp | 3935.63 | 3927.32 | -0.21% | 0.39% | 0.60% | Raydium17 Raydium83 BisonFi71 |
| POPCAT | 1 | $19757 | cp | 19422.59 | 19384.30 | -0.20% | 1.69% | 1.89% | Raydium18 Raydium82 BisonFi92 |
| POPCAT | 1 | $98785 | cp | 91150.62 | 91028.80 | -0.13% | 7.73% | 7.85% | Raydium18 Raydium82 BisonFi98 |
| PYTH | 1 | $613 | clmm | 611.81 | 611.36 | -0.07% | 0.19% | 0.27% | RaydiumCLMM100 Scorch100 |
| PYTH | 1 | $3066 | clmm | 3055.17 | 3051.26 | -0.13% | 0.35% | 0.48% | RaydiumCLMM82 Whirlpool18 Scorch43 |
| PYTH | 1 | $15329 | clmm | 15138.44 | 15094.77 | -0.29% | 1.24% | 1.53% | Whirlpool16 RaydiumCLMM84 BisonFi91 |
| Poppy | 1 | $122 | dlmm | 118.97 | 121.16 | +1.84% | 2.49% | 0.69% | Pump.funAmm100 BisonFi100 |
| Poppy | 1 | $609 | dlmm | 582.67 | 598.52 | +2.72% | 4.32% | 1.72% | Pump.funAmm100 BisonFi100 |
| Poppy | 1 | $3047 | cp | 2749.67 | 2850.11 | +3.65% | 9.76% | 6.46% | MeteoraDLMM32 Pump.funAmm68 BisonFi100 |
| Punch | 1 | $1771 | cp | 1745.42 | 1755.82 | +0.60% | 1.44% | 0.86% | MeteoraDLMM21 Pump.funAmm79 BisonFi100 |
| Punch | 1 | $8855 | cp | 8538.24 | 8621.62 | +0.98% | 3.58% | 2.64% | Pump.funAmm75 MeteoraDLMM25 BisonFi100 |
| Punch | 1 | $44273 | cp | 38967.00 | 39743.60 | +1.99% | 11.98% | 10.23% | Pump.funAmm64 MeteoraDLMM36 BisonFi100 |
| RAY | 1 | $4000 | cp | 3989.48 | 3989.75 | +0.01% | 0.26% | 0.26% | Raydium53 RaydiumCLMM34 Whirlpool100 |
| RAY | 1 | $20000 | cp | 19897.65 | 19888.35 | -0.05% | 0.51% | 0.56% | Raydium42 RaydiumCLMM47 BisonFi100 |
| RAY | 1 | $100000 | cp | 98418.50 | 98038.60 | -0.39% | 1.58% | 1.96% | RaydiumCLMM46 Raydium36 Raydium18 |
| SOL | 1 | $4000 | clmm | 3979.88 | 3988.95 | +0.23% | 0.50% | 0.28% | BisonFi100 |
| SOL | 1 | $20000 | clmm | 19899.92 | 19923.79 | +0.12% | 0.50% | 0.38% | BisonFi97 Scorch3 |
| SOL | 1 | $100000 | clmm | 99483.91 | 99098.19 | -0.39% | 0.52% | 0.90% | BisonFi98 Scorch1 BisonFi1 |
| SPCX | 1 | $4000 | clmm | 3991.73 | 3982.34 | -0.24% | 0.21% | 0.44% | GoonFiV254 Scorch41 Whirlpool5 |
| SPCX | 1 | $20000 | clmm | 19946.04 | 19784.14 | -0.81% | 0.27% | 1.08% | GoonFiV269 Scorch28 Whirlpool3 |
| SPCX | 1 | $100000 | clmm | 99460.16 | 95850.45 | -3.63% | 0.54% | 4.15% | GoonFiV241 RaydiumCLMM30 Scorch100 |
| STONK | 1 | $4000 | clmm | 3930.12 | 3961.56 | +0.80% | 1.75% | 0.96% | MeteoraDLMM29 Whirlpool71 Whirlpool55 |
| STONK | 1 | $20000 | clmm | 19598.55 | 19430.77 | -0.86% | 2.01% | 2.85% | Whirlpool82 MeteoraDLMM15 BisonFi85 |
| STONK | 1 | $100000 | clmm | 96335.00 | 88776.39 | -7.85% | 3.66% | 11.22% | Whirlpool79 MeteoraDLMM19 BisonFi100 |
| TOWN | 1 | $79.7 | cp | 79.10 | 79.20 | +0.13% | 0.75% | 0.62% | Pump.funAmm100 BisonFi100 Deriverse100 |
| TOWN | 1 | $399 | cp | 390.99 | 391.53 | +0.14% | 2.01% | 1.87% | Pump.funAmm100 BisonFi100 Deriverse100 |
| TOWN | 1 | $1993 | cp | 1837.56 | 1840.13 | +0.14% | 7.80% | 7.67% | Pump.funAmm100 BisonFi100 Deriverse100 |
| TRUMP | 1 | $4000 | dlmm | 3982.62 | 3986.51 | +0.10% | 0.43% | 0.34% | Scorch75 MeteoraDLMM22 RaydiumCLMM3 |
| TRUMP | 1 | $20000 | dlmm | 19876.90 | 19783.73 | -0.47% | 0.62% | 1.08% | Scorch82 MeteoraDLMM18 |
| TRUMP | 1 | $100000 | dlmm | 96811.28 | 95372.34 | -1.49% | 3.19% | 4.63% | Scorch38 MeteoraDLMM45 Whirlpool17 |
| TWO | 1 | $320 | cp | 314.79 | 316.41 | +0.51% | 1.63% | 1.12% | Pump.funAmm100 BisonFi100 |
| TWO | 1 | $1599 | cp | 1547.19 | 1550.09 | +0.19% | 3.24% | 3.06% | Pump.funAmm60 MeteoraDLMMPro40 BisonFi100 |
| TWO | 1 | $7997 | cp | 7111.47 | 7179.34 | +0.95% | 11.07% | 10.22% | Pump.funAmm53 MeteoraDLMM47 BisonFi100 |
| WBTC | 1 | $4000 | clmm | 3969.01 | 3978.13 | +0.23% | 0.77% | 0.55% | Whirlpool94 BisonFi100 MeteoraDLMM4 |
| WBTC | 1 | $20000 | clmm | 19838.14 | 19568.24 | -1.36% | 0.81% | 2.16% | RaydiumCLMM2 Whirlpool98 BisonFi95 |
| WBTC | 1 | $100000 | clmm | 99164.42 | 90521.50 | -8.72% | 0.84% | 9.48% | Whirlpool95 BisonFi60 Scorch40 |
| WIF | 1 | $4000 | cp | 3964.49 | 3979.27 | +0.37% | 0.89% | 0.52% | Whirlpool6 Raydium94 BisonFi79 |
| WIF | 1 | $20000 | cp | 19636.57 | 19710.68 | +0.38% | 1.82% | 1.45% | Raydium95 Whirlpool5 BisonFi72 |
| WIF | 1 | $100000 | cp | 93592.24 | 94165.80 | +0.61% | 6.41% | 5.83% | Raydium100 BisonFi76 BisonFi24 |
| ape | 1 | $2.4 | pumpcurve | 2.33 | 2.37 | +1.58% | 2.94% | 1.40% | Pump.fun100 BisonFi100 Deriverse100 |
| ape | 1 | $11.9 | pumpcurve | 11.49 | 11.67 | +1.63% | 3.47% | 1.90% | Pump.fun100 PancakeSwap100 |
| ape | 1 | $59.4 | pumpcurve | 55.82 | 56.85 | +1.86% | 6.03% | 4.29% | Pump.fun100 Whirlpool100 |
| bob | 1 | $89 | cp | 86.83 | 87.63 | +0.92% | 2.43% | 1.54% | Pump.funAmm100 BisonFi100 |
| bob | 1 | $445 | cp | 420.22 | 423.76 | +0.84% | 5.57% | 4.77% | Pump.funAmm100 BisonFi100 |
| bob | 1 | $2226 | cp | 1819.69 | 1820.43 | +0.04% | 18.25% | 18.22% | Pump.funAmm98 MeteoraDLMM2 BisonFi100 |
| AU79 | 2 | $2.5 | cp | 2.45 | 2.47 | +0.73% | 1.98% | 1.26% | Pump.funAmm100 PancakeSwap100 |
| AU79 | 2 | $12.5 | cp | 12.16 | 12.19 | +0.20% | 2.69% | 2.50% | Pump.funAmm100 RaydiumCLMM100 Deriverse100 |
| AU79 | 2 | $62.3 | cp | 58.55 | 57.18 | -2.35% | 6.01% | 8.23% | Pump.funAmm100 BisonFi100 |
| CASH | 2 | $4000 | clmm | 3989.81 | 3986.65 | -0.08% | 0.25% | 0.33% | Whirlpool89 MeteoraDLMMPro11 |
| CASH | 2 | $20000 | clmm | 19948.88 | 19704.90 | -1.22% | 0.26% | 1.48% | Whirlpool100 |
| CASH | 2 | $100000 | clmm | 99742.70 | 93190.39 | -6.57% | 0.26% | 6.81% | Whirlpool100 |
| KMNO | 2 | $2247 | clmm | 2242.27 | 2237.53 | -0.21% | 0.21% | 0.42% | Whirlpool95 Whirlpool5 JupLendAMM100 |
| KMNO | 2 | $11234 | clmm | 11162.71 | 11025.80 | -1.23% | 0.63% | 1.85% | Whirlpool89 Whirlpool5 JupLendAMM100 |
| KMNO | 2 | $56169 | clmm | 50641.51 | 51436.54 | +1.57% | 9.84% | 8.43% | Whirlpool30 MeteoraDLMM53 Whirlpool100 |
| OTUS | 2 | $2 | pumpcurve | 1.97 | 1.97 | +0.29% | 1.68% | 1.39% | Pump.fun100 BisonFi100 Deriverse100 |
| OTUS | 2 | $10.1 | pumpcurve | 9.88 | 9.91 | +0.31% | 2.15% | 1.85% | Pump.fun100 RaydiumCLMM100 Deriverse100 |
| OTUS | 2 | $50.7 | pumpcurve | 48.47 | 48.63 | +0.34% | 4.41% | 4.08% | Pump.fun100 MeteoraDLMMPro100 Whirlpool100 |
| PUMP | 2 | $4000 | clmm | 3979.62 | 3989.59 | +0.25% | 0.51% | 0.26% | Scorch85 Deriverse100 RaydiumCLMM15 |
| PUMP | 2 | $20000 | cp | 19880.38 | 19924.60 | +0.22% | 0.60% | 0.38% | Scorch43 Pump.funAmm32 Whirlpool25 |
| PUMP | 2 | $100000 | cp | 99184.09 | 99103.55 | -0.08% | 0.82% | 0.90% | Scorch44 Pump.funAmm31 Whirlpool25 |
| Pumpball | 2 | $1.9 | cp | 1.89 | 1.89 | -0.26% | 0.35% | 0.60% | Pump.funAmm100 1DEX100 |
| Pumpball | 2 | $9.3 | cp | 9.20 | 9.13 | -0.81% | 1.04% | 1.84% | Pump.funAmm100 BisonFi100 Deriverse100 |
| Pumpball | 2 | $46.6 | cp | 44.57 | 43.04 | -3.44% | 4.35% | 7.64% | Pump.funAmm100 Deriverse100 |
| Punch | 2 | $29.3 | cp | 28.23 | 29.11 | +3.14% | 3.66% | 0.64% | Pump.funAmm100 MeteoraDLMMPro100 |
| Punch | 2 | $147 | cp | 141.35 | 144.22 | +2.03% | 3.84% | 1.89% | Pump.funAmm100 Whirlpool100 Whirlpool100 |
| Punch | 2 | $733 | cp | 666.45 | 676.67 | +1.53% | 9.08% | 7.68% | Pump.funAmm100 BisonFi100 Deriverse100 |
| QBTC | 2 | $2 | cp | 1.97 | 1.99 | +1.13% | 1.71% | 0.59% | Pump.funAmm100 BisonFi100 Byreal100 |
| QBTC | 2 | $10.1 | cp | 9.86 | 9.91 | +0.59% | 2.42% | 1.84% | Pump.funAmm100 Whirlpool100 |
| QBTC | 2 | $50.6 | cp | 47.68 | 46.73 | -2.00% | 5.77% | 7.65% | Pump.funAmm100 Deriverse100 |
| Suzy | 2 | $53.4 | cp | 52.84 | 52.75 | -0.16% | 1.05% | 1.21% | Pump.funAmm100 PancakeSwap100 |
| Suzy | 2 | $267 | cp | 258.13 | 257.89 | -0.09% | 3.32% | 3.41% | Pump.funAmm100 BisonFi100 |
| Suzy | 2 | $1335 | cp | 1157.32 | 1160.36 | +0.26% | 13.31% | 13.08% | Pump.funAmm100 BisonFi89 BisonFi11 |
| WETH | 2 | $4000 | clmm | 3976.37 | 3988.30 | +0.30% | 0.59% | 0.29% | Scorch98 BisonFi2 |
| WETH | 2 | $20000 | clmm | 19880.03 | 19931.39 | +0.26% | 0.60% | 0.34% | Scorch81 BisonFi15 GoonFiV24 |
| WETH | 2 | $100000 | clmm | 99326.34 | 99405.64 | +0.08% | 0.67% | 0.59% | Scorch49 Whirlpool24 BisonFi100 |
| YGNEEGY | 2 | $0.8 | cp | 0.19 | 0.21 | +13.07% | 76.62% | 73.56% | MeteoraDAMMv2100 Deriverse100 |
| YGNEEGY | 2 | $4 | cp | 0.24 | 0.27 | +13.24% | 94.07% | 93.29% | MeteoraDAMMv2100 1DEX100 |
| YGNEEGY | 2 | $20 | cp | 0.25 | 0.28 | +13.26% | 98.75% | 98.58% | MeteoraDAMMv2100 PancakeSwap100 BisonFi100 |
| ZEC | 2 | $4000 | clmm | 3974.16 | 3989.46 | +0.38% | 0.65% | 0.26% | Scorch58 Whirlpool34 MeteoraDLMM8 |
| ZEC | 2 | $20000 | clmm | 19864.66 | 19854.86 | -0.05% | 0.68% | 0.73% | Scorch62 Whirlpool22 BisonFi100 |
| ZEC | 2 | $100000 | clmm | 99230.87 | 97067.57 | -2.18% | 0.77% | 2.93% | Scorch51 GoonFiV228 Whirlpool21 |
| cbBTC | 2 | $4000 | clmm | 4001.00 | 3987.80 | -0.33% | -0.02% | 0.30% | Whirlpool39 BisonFi47 Scorch14 |
| cbBTC | 2 | $20000 | clmm | 20011.92 | 19865.43 | -0.73% | -0.06% | 0.67% | BisonFi97 Scorch3 Deriverse100 |
| cbBTC | 2 | $100000 | clmm | 100015.89 | 97587.17 | -2.43% | -0.02% | 2.41% | BisonFi78 Scorch20 Whirlpool2 |
| mihao | 2 | $1017 | dlmm | 1017.00 | 1006.06 | -1.08% | 0.00% | 1.08% | MeteoraDLMM23 Pump.funAmm77 Whirlpool100 |
| mihao | 2 | $5085 | dlmm | 4992.10 | 4960.31 | -0.64% | 1.83% | 2.45% | MeteoraDLMM55 Pump.funAmm45 Whirlpool37 |
| mihao | 2 | $25426 | dlmm | 23330.16 | 23240.79 | -0.38% | 8.24% | 8.59% | Pump.funAmm33 MeteoraDLMM67 BisonFi75 |
