# Longtail Screener

A Solana token screener with a **risk-sized decision log**, built for the
Long Tail hackathon (Trading & Financial Markets track, Superteam × CoinGecko).

Market data by **CoinGecko API**.

## What it does

1. **Screener** — top markets by volume (CoinGecko `/coins/markets` with 7d sparklines), scored by this app
   (momentum / liquidity / volatility / dilution) with **hard gates** that force `Avoid` regardless of score:
   thin volume, extreme FDV-to-market-cap dilution, vertical 24h pumps, >99%-off-ATH graveyards.
2. **Solana pools** — CoinGecko onchain `trending_pools` and `new_pools` feeds with pool-level gates
   (reserve too thin, brand-new pool already vertical, one-sided flow that smells like wash trading).
3. **Tokenized stocks** — the `tokenized-stock` category scored with a separate stock profile
   (liquidity-weighted, no memecoin momentum chasing).
4. **Token detail** — price chart from CoinGecko `market_chart`; with an API key also top pools per token
   and security scores from the onchain endpoints.
5. **Decision log with position sizing** — the differentiator vs the Builder Kit recipe: enter bankroll and
   risk-per-trade %, and the app derives position size, token amount, stop price (with a volatility-based
   suggestion), target and reward:risk. Every saved decision stores the price/score/gates/sizing snapshot
   plus your written reason, and exports as `.jsonl` for audit.
6. **Backtester without survivorship bias** — momentum rule over real price history with fees + slippage
   shown per side. The preset universe is sampled live from CoinGecko's **new pools** feed (most of those
   pools die within days). Dead tokens are kept in the results — counted as −100% / no-data outcomes —
   instead of being silently dropped, which is exactly how survivorship bias flatters strategies.
   With an Analyst key the same engine can run on pool OHLCV (minute/second history from 2021, dead pools included).
7. **Phantom wallet watchlist** — connect Phantom (browser extension) to scope your watchlist to your
   wallet address and see on-chain SOL/token-account balances via Solana JSON-RPC.
8. **Anomaly alerts** — while the tab is open, the app polls CoinGecko every 60s and flags pool volume
   surges, pools crossing your volume threshold, oversized 24h moves and busy fresh pools.

Scores, sizing and backtest results are computed by this app — they are not CoinGecko API fields.
Reference build studied: Long Tail Builder Kit recipe “Screener with a decision log”
(score + gates + decision log + Telegram alert). This project goes beyond it with sizing math,
the survivorship-aware backtester, wallet-scoped watchlist, tokenized-stock coverage and in-app alerts.

## Quick start

Requirements: Node.js 18+.

```bash
npm install
cp .env.example .env.local   # optional — see below
npm run dev                  # http://localhost:5173
```

Production build (single self-contained HTML file, works from any static host / GitHub Pages):

```bash
npm run build                # writes dist/index.html
npm run preview              # local preview of the build
```

### API key (optional but recommended)

The app runs keyless in **public demo mode** on rate-limited public endpoints
(markets, trending/new pools, market charts). For full Analyst limits and the key-gated onchain
endpoints (top pools per token, pool OHLCV, security scores), set your key in `.env.local`
(see `.env.example`) — or paste it into the app’s “API key settings” panel (stored only in your
browser’s localStorage).

- `VITE_COINGECKO_API_KEY` — your key. **Never commit it.**
- `VITE_COINGECKO_KEY_TYPE` — `pro` for Analyst/Pro keys (`pro-api.coingecko.com`),
  `demo` for Demo keys (`api.coingecko.com`).
- `VITE_SOLANA_RPC_URL` — optional Solana RPC override (defaults to public mainnet-beta).

## How CoinGecko API is used

CoinGecko data is the core of every view:

| View | Endpoint(s) |
| --- | --- |
| Screener (crypto) | `GET /coins/markets` (vs_currency=usd, sparkline=true, price_change_percentage=24h) |
| Tokenized stocks | `GET /coins/markets?category=tokenized-stock` |
| Solana pools | `GET /onchain/networks/solana/trending_pools`, `GET /onchain/networks/solana/new_pools` |
| Token detail chart | `GET /coins/{id}/market_chart`, `GET /coins/solana/contract/{address}/market_chart` |
| Top pools per token (keyed) | `GET /onchain/networks/solana/tokens/{address}/top_pools` |
| Pool OHLCV history (keyed) | `GET /onchain/networks/solana/pools/{address}/ohlcv` |
| Security scores (keyed) | `GET /onchain/networks/solana/tokens/{address}/security-scores` |

Auth: `x-cg-pro-api-key` header against `pro-api.coingecko.com` for Analyst keys
(`x-cg-demo-api-key` for Demo keys). HTTP 429 is surfaced to the user with a retry hint —
the app never hammers the API to work around limits. Attribution: “Market data by CoinGecko API”
is shown in the app footer and on data views, per the CoinGecko attribution guide.

## How Solana is used

- **Onchain pool data**: Solana DEX pools (trending/new/top pools) come from CoinGecko’s onchain API
  with `network=solana`; pool OHLCV backtests target Solana pool history.
- **Wallet connection**: Phantom (`window.phantom.solana`) connect/disconnect; the watchlist is scoped
  per wallet address in localStorage.
- **On-chain reads**: SOL balance (`getBalance`) and SPL token accounts (`getTokenAccountsByOwner`)
  via Solana JSON-RPC for the connected wallet.
- **Token addresses**: any Solana mint address can be pasted into the backtester/detail views;
  contract market charts resolve through CoinGecko’s Solana platform endpoint.

## Screenshots

![Screener](docs/screenshot-screener.png)
![Token detail](docs/screenshot-detail.png)
![Decision sizing](docs/screenshot-decision.png)
![Backtester](docs/screenshot-backtest.png)

## Project notes

- Built from scratch during the Long Tail hackathon (December 2026); no pre-existing codebase.
- No real API keys are committed — `.env.example` documents the variables only.
- Not financial advice. Scores are heuristics to structure decisions, not signals.

## License

MIT — see `LICENSE`.
