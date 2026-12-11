# Build brief: "Real Worth" by Wispy (Long Tail hackathon, Trading track, Superteam x CoinGecko). Submit by 15 Dec 23:59 UTC.
Read the full plan first: /home/helllo/Claude/wicky/design/money/hackathon/IDEAS.md section 2 "TOP PICK: Real Worth" (what it
does, endpoints, Solana use, demo script, risks, 3-day plan) and the official rules summary in judges.md (same folder).
Pitch: "Your wallet says $4,000. This shows what you'd actually get if you sold today, and how many days it takes to get
out without crashing the price."
WHAT IT IS: a small public web app (no sign-in, no wallet connect needed): paste any Solana wallet address -> per coin:
shown value (price x amount) vs REAL exit value now (after price impact + fees), and a calm exit plan (how many days if
you sell at most N% of daily volume). PROOF PANEL: for each estimate, a live Jupiter quote for the same sale
(public https://lite-api.jup.ag/swap/v1/quote, no key) and our error in %. Totals at the top. "Data by CoinGecko API".
Facts, never advice (never "you should sell"); show the disclaimer.
REUSE (copy, do not import): /home/helllo/Claude/wispy-promise-check has a working CoinGecko client with cache and pacing,
Solana RPC helpers, Vercel-style api/ handlers, the Wispy look (fonts, colours, layout), tests and README skeleton. New git
history in this folder. Keys only from env: COINGECKO_API_KEY (+ COINGECKO_BASE), SOLANA_RPC_URL. No secrets in files.
LOOK: Wispy design (smoke #0F0E14, cinnabar #E5432F, mint/rose for up/down, Newsreader titles, JetBrains Mono numbers),
mobile first (360-1920), branded "Real Worth - by Wispy".
QUALITY: node --test unit tests on the maths with saved fixtures; live smoke script (<= 30 requests); Playwright
screenshots (1280 + 390); README with every required section (setup, .env.example, How CoinGecko API is used, How Solana is
used, screenshots, what was built since 1 Dec, TEAM_HANDLES placeholder, LIVE_DEMO_URL placeholder), LICENSE MIT.
No accounts, no pushing, no posting: the head does that.
