import type { MarketCoin, Pool } from './api';

// ---------- formatting ----------

export const fmtUsd = (n: number | null | undefined, digits = 2): string => {
  if (n == null || !isFinite(n)) return '—';
  if (n === 0) return '$0';
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e4) return `$${(n / 1e3).toFixed(1)}K`;
  if (Math.abs(n) >= 1) return `$${n.toLocaleString('en-US', { maximumFractionDigits: digits })}`;
  if (Math.abs(n) >= 0.0001) return `$${n.toPrecision(4)}`;
  return `$${n.toExponential(2)}`;
};

export const fmtPct = (n: number | null | undefined): string =>
  n == null || !isFinite(n) ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

export const fmtPrice = (n: number): string => {
  if (!isFinite(n)) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 1) return n.toFixed(2);
  if (n >= 0.01) return n.toFixed(4);
  return n.toExponential(2);
};

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// ---------- screener scoring (our own model, NOT a CoinGecko field) ----------
// Differs from the Builder Kit recipe: the recipe score is momentum/liquidity
// weighted with hard gates. Ours adds (a) a volatility penalty, (b) an
// FDV-to-market-cap dilution penalty, (c) pool-age and holder-activity terms
// for pools, and (d) a separate risk profile for tokenized stocks whose
// reference asset trades on equity hours. Gates are stricter: extreme 24h
// pumps are flagged as chase risk, not rewarded.

export interface ScoreResult {
  score: number; // 0-100
  verdict: 'Strong' | 'Watch' | 'Weak' | 'Avoid';
  gateReasons: string[];
  parts: { momentum: number; liquidity: number; volatility: number; dilution: number };
}

export function scoreCoin(c: MarketCoin, kind: 'crypto' | 'stock'): ScoreResult {
  const gates: string[] = [];
  const chg = c.price_change_percentage_24h || 0;
  const vol = c.total_volume || 0;
  const fdvRatio = c.market_cap && c.fully_diluted_valuation ? c.fully_diluted_valuation / c.market_cap : 1;

  // Momentum: saturating curve, capped so vertical pumps stop earning points.
  const momentum = clamp(50 + chg * 4, 0, 100);
  // Liquidity: log scale against $100M/day.
  const liquidity = clamp((Math.log10(Math.max(vol, 1)) - 4) / 4, 0, 1) * 100;
  // Volatility: penalize wide 24h ranges (range relative to price).
  const rangePct = c.current_price > 0 ? ((c.high_24h - c.low_24h) / c.current_price) * 100 : 0;
  const volatility = clamp(100 - rangePct * 6, 0, 100);
  // Dilution: FDV >> market cap means most supply is still locked/unissued.
  const dilution = clamp(100 - Math.max(0, fdvRatio - 1) * 22, 0, 100);

  if (kind === 'crypto') {
    if (vol < 50_000) gates.push(`24h volume ${fmtUsd(vol)} is too thin to exit a real position`);
    if (fdvRatio > 8) gates.push(`FDV is ${fdvRatio.toFixed(1)}x market cap — heavy future dilution`);
    if (chg > 250) gates.push(`+${chg.toFixed(0)}% in 24h — chasing vertical moves is how accounts blow up`);
    if (c.ath_change_percentage != null && c.ath_change_percentage < -99) gates.push('Down >99% from ATH — bagholder graveyard, check it is not dead');
  } else {
    if (vol < 10_000) gates.push('Tokenized-stock volume too thin vs the underlying equity session');
    if (Math.abs(chg) > 15) gates.push('Moving far more than the underlying stock usually does — check reference price');
  }

  const score = Math.round(
    kind === 'crypto'
      ? momentum * 0.35 + liquidity * 0.3 + volatility * 0.2 + dilution * 0.15
      : momentum * 0.3 + liquidity * 0.35 + volatility * 0.2 + dilution * 0.15,
  );
  const verdict: ScoreResult['verdict'] = gates.length
    ? 'Avoid'
    : score >= 70 ? 'Strong' : score >= 50 ? 'Watch' : score >= 35 ? 'Weak' : 'Avoid';
  return { score, verdict, gateReasons: gates, parts: { momentum: Math.round(momentum), liquidity: Math.round(liquidity), volatility: Math.round(volatility), dilution: Math.round(dilution) } };
}

export function scorePool(p: Pool): ScoreResult {
  const a = p.attributes;
  const gates: string[] = [];
  const vol24 = parseFloat(a.volume_usd?.h24 || '0');
  const reserve = parseFloat(a.reserve_in_usd || '0');
  const chg24 = parseFloat(a.price_change_percentage?.h24 || '0');
  const fdv = parseFloat(a.fdv_usd || '0');
  const mcap = parseFloat(a.market_cap_usd || '0');
  const fdvRatio = mcap > 0 ? fdv / mcap : 1;
  const ageDays = a.pool_created_at ? (Date.now() - new Date(a.pool_created_at).getTime()) / 86400000 : 0;
  const txns = a.transactions?.h24;
  const buyRatio = txns && txns.buys + txns.sells > 0 ? txns.buys / (txns.buys + txns.sells) : 0.5;

  const momentum = clamp(50 + chg24 * 3, 0, 100);
  const liquidity = clamp((Math.log10(Math.max(reserve, 1)) - 3) / 4, 0, 1) * 100;
  const activity = clamp(buyRatio * 100, 0, 100);
  const dilution = clamp(100 - Math.max(0, fdvRatio - 1) * 22, 0, 100);

  if (vol24 < 10_000) gates.push(`Pool did only ${fmtUsd(vol24)} in 24h volume`);
  if (reserve < 25_000) gates.push(`Pool reserve ${fmtUsd(reserve)} — slippage will eat the trade`);
  if (fdvRatio > 8) gates.push(`FDV ${fdvRatio.toFixed(1)}x market cap`);
  if (ageDays < 0.25 && chg24 > 150) gates.push('Brand-new pool already vertical — classic launch-and-dump shape');
  if (buyRatio > 0.92 && (txns?.buys || 0) > 200) gates.push('Buys are >92% of flow — possible wash/manipulation, verify');

  const score = Math.round(momentum * 0.3 + liquidity * 0.3 + activity * 0.15 + dilution * 0.15 + clamp(ageDays * 2, 0, 10));
  const verdict: ScoreResult['verdict'] = gates.length
    ? 'Avoid'
    : score >= 70 ? 'Strong' : score >= 50 ? 'Watch' : score >= 35 ? 'Weak' : 'Avoid';
  return { score, verdict, gateReasons: gates, parts: { momentum: Math.round(momentum), liquidity: Math.round(liquidity), volatility: Math.round(activity), dilution: Math.round(dilution) } };
}

// ---------- position sizing (the part the recipe does not do) ----------

export interface Sizing {
  riskUsd: number;
  positionUsd: number;
  tokens: number;
  maxLossUsd: number;
  rewardUsd: number;
  rr: number; // reward : risk to target
  stopPrice: number;
  targetPrice: number;
  suggestedStopPct: number;
}

export function sizePosition(opts: {
  bankroll: number;
  riskPct: number; // % of bankroll risked per trade
  entry: number;
  stopPct: number; // % below entry
  targetMultiple: number; // e.g. 2 = +100%
}): Sizing {
  const riskUsd = (opts.bankroll * opts.riskPct) / 100;
  const stopPrice = opts.entry * (1 - opts.stopPct / 100);
  const perTokenRisk = Math.max(opts.entry - stopPrice, 1e-12);
  const tokens = riskUsd / perTokenRisk;
  const positionUsd = tokens * opts.entry;
  const targetPrice = opts.entry * opts.targetMultiple;
  const rewardUsd = tokens * (targetPrice - opts.entry);
  return {
    riskUsd,
    positionUsd,
    tokens,
    maxLossUsd: riskUsd,
    rewardUsd,
    rr: riskUsd > 0 ? rewardUsd / riskUsd : 0,
    stopPrice,
    targetPrice,
    suggestedStopPct: opts.stopPct,
  };
}

/** Volatility-based suggested stop: 2x the average hourly absolute move (in %). */
export function suggestedStopPct(hourlyCloses: number[]): number {
  if (hourlyCloses.length < 8) return 12;
  let sum = 0;
  let n = 0;
  for (let i = 1; i < hourlyCloses.length; i++) {
    const prev = hourlyCloses[i - 1];
    if (prev > 0) { sum += Math.abs(hourlyCloses[i] / prev - 1) * 100; n++; }
  }
  if (!n) return 12;
  return clamp((sum / n) * 2, 4, 40);
}

// ---------- backtester (survivorship-bias aware) ----------

export interface BacktestParams {
  lookbackBars: number; // momentum window in bars
  thresholdPct: number; // buy when momentum over window >= threshold
  holdBars: number;
  feePct: number; // per side, shown next to every result
  slippagePct: number; // per side
  initialUsd: number;
}

export interface Trade {
  entryIdx: number;
  entryTime: number;
  entryPrice: number;
  exitPrice: number;
  exitTime: number;
  pnlPct: number;
  forcedExit?: 'end-of-data' | 'dead';
}

export interface BacktestResult {
  trades: Trade[];
  finalUsd: number;
  returnPct: number;
  winRate: number;
  maxDrawdownPct: number;
  bars: number;
  dead: boolean; // true when the series ends near zero / data missing — kept, not dropped
  note: string;
}

export function runBacktest(
  times: number[],
  closes: number[],
  p: BacktestParams,
): BacktestResult {
  const costPerSide = (p.feePct + p.slippagePct) / 100;
  let cash = p.initialUsd;
  let peak = cash;
  let maxDd = 0;
  const trades: Trade[] = [];
  let i = p.lookbackBars;
  const last = closes[closes.length - 1] || 0;
  const dead = closes.length === 0 || (closes.length > 10 && last <= closes[0] * 0.02 && last < 1e-9 ? true : closes.length > 10 && last <= closes[0] * 0.02);

  while (i < closes.length) {
    const ref = closes[i - p.lookbackBars];
    const mom = ref > 0 ? (closes[i] / ref - 1) * 100 : 0;
    if (mom >= p.thresholdPct) {
      const entryIdx = i;
      const entryPrice = closes[i] * (1 + costPerSide);
      const exitIdx = Math.min(i + p.holdBars, closes.length - 1);
      const exitPrice = closes[exitIdx] * (1 - costPerSide);
      const tokens = cash / entryPrice;
      const proceeds = tokens * exitPrice;
      const pnlPct = (proceeds / cash - 1) * 100;
      trades.push({
        entryIdx, entryTime: times[entryIdx], entryPrice, exitPrice,
        exitTime: times[exitIdx], pnlPct,
        ...(exitIdx === closes.length - 1 && i + p.holdBars > exitIdx ? { forcedExit: 'end-of-data' as const } : {}),
      });
      cash = proceeds;
      peak = Math.max(peak, cash);
      maxDd = Math.max(maxDd, (peak - cash) / peak * 100);
      i = exitIdx + 1;
    } else {
      i++;
    }
  }
  // If the token died while we were flat, the honest result is "capital preserved by staying out" —
  // but if we were holding at the end, the last trade already reflects the dead price.
  const wins = trades.filter((t) => t.pnlPct > 0).length;
  return {
    trades,
    finalUsd: cash,
    returnPct: (cash / p.initialUsd - 1) * 100,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    maxDrawdownPct: maxDd,
    bars: closes.length,
    dead,
    note: dead
      ? 'This series ends near zero (dead token/pool). It is kept in the results on purpose — dropping it would flatter the strategy (survivorship bias).'
      : 'Series still alive at the end of the window.',
  };
}

// ---------- storage: decisions, watchlist, alerts ----------

export interface Decision {
  id: string;
  ts: number;
  tokenLabel: string;
  address?: string;
  coinId?: string;
  priceAtDecision: number;
  score: number;
  verdict: string;
  gates: string[];
  reasons: string;
  bankroll: number;
  riskPct: number;
  stopPct: number;
  targetMultiple: number;
  sizing: Sizing;
}

const LS_DECISIONS = 'lt_decisions_v1';
const LS_ALERTS = 'lt_alerts_v1';
const LS_SETTINGS = 'lt_settings_v1';

export function loadDecisions(): Decision[] {
  try { return JSON.parse(localStorage.getItem(LS_DECISIONS) || '[]'); } catch { return []; }
}
export function saveDecisions(d: Decision[]) {
  try { localStorage.setItem(LS_DECISIONS, JSON.stringify(d)); } catch { /* ignore */ }
}

export interface Alert {
  id: string;
  ts: number;
  kind: 'pool-volume' | 'pool-price' | 'market-move' | 'new-pool' | 'system';
  title: string;
  detail: string;
  read: boolean;
}

export function loadAlerts(): Alert[] {
  try { return JSON.parse(localStorage.getItem(LS_ALERTS) || '[]'); } catch { return []; }
}
export function saveAlerts(a: Alert[]) {
  try { localStorage.setItem(LS_ALERTS, JSON.stringify(a.slice(0, 200))); } catch { /* ignore */ }
}

export interface Settings {
  bankroll: number;
  riskPct: number;
  alertPoolVolumeUsd: number;
  alertPriceMovePct: number;
}

export function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
    return { bankroll: s.bankroll ?? 10000, riskPct: s.riskPct ?? 1, alertPoolVolumeUsd: s.alertPoolVolumeUsd ?? 250000, alertPriceMovePct: s.alertPriceMovePct ?? 25 };
  } catch {
    return { bankroll: 10000, riskPct: 1, alertPoolVolumeUsd: 250000, alertPriceMovePct: 25 };
  }
}
export function saveSettings(s: Settings) {
  try { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); } catch { /* ignore */ }
}

export function watchlistKey(wallet: string | null): string {
  return `lt_watchlist_${wallet ? wallet.slice(0, 8) : 'local'}`;
}
export function loadWatchlist(wallet: string | null): string[] {
  try { return JSON.parse(localStorage.getItem(watchlistKey(wallet)) || '[]'); } catch { return []; }
}
export function saveWatchlist(wallet: string | null, items: string[]) {
  try { localStorage.setItem(watchlistKey(wallet), JSON.stringify(items)); } catch { /* ignore */ }
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
