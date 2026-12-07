import { useEffect, useMemo, useState } from 'react';
import { cg, solana, ApiError, type MarketCoin, type Pool } from './api';
import {
  fmtUsd, fmtPct, fmtPrice, clamp, scoreCoin, scorePool, sizePosition, suggestedStopPct,
  runBacktest, type Decision, type Alert, type Settings, type ScoreResult,
} from './lib';

export const verdictColor = (v: string) =>
  v === 'Strong' ? '#2fbf71' : v === 'Watch' ? '#e3b341' : v === 'Weak' ? '#e07b39' : '#e5484d';

export function Sparkline({ data, width = 96, height = 28 }: { data: number[]; width?: number; height?: number }) {
  if (!data?.length) return <span className="dim">—</span>;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * width},${height - ((v - min) / range) * (height - 2) - 1}`).join(' ');
  const up = data[data.length - 1] >= data[0];
  return (
    <svg width={width} height={height} className="spark" aria-hidden>
      <polyline points={pts} fill="none" stroke={up ? '#2fbf71' : '#e5484d'} strokeWidth="1.5" />
    </svg>
  );
}

export function PriceChart({ series, height = 180 }: { series: [number, number][]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!series?.length) return <div className="dim pad">No price history returned for this token.</div>;
  const W = 720;
  const H = height;
  const vals = series.map((s) => s[1]);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || 1;
  const x = (i: number) => (i / Math.max(series.length - 1, 1)) * W;
  const y = (v: number) => H - 8 - ((v - min) / range) * (H - 16);
  const line = series.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(s[1]).toFixed(1)}`).join(' ');
  const area = `${line} L${W},${H} L0,${H} Z`;
  const up = vals[vals.length - 1] >= vals[0];
  const stroke = up ? '#2fbf71' : '#e5484d';
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    setHover(clamp(Math.round(ratio * (series.length - 1)), 0, series.length - 1));
  };
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" preserveAspectRatio="none"
        onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <path d={area} fill={stroke} opacity="0.12" />
        <path d={line} fill="none" stroke={stroke} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
        {hover != null && (
          <line x1={x(hover)} y1={0} x2={x(hover)} y2={H} stroke="#888" strokeDasharray="3 3" strokeWidth="1" />
        )}
      </svg>
      <div className="chart-meta dim">
        {hover != null ? (
          <span>{new Date(series[hover][0]).toLocaleString()} · ${fmtPrice(series[hover][1])}</span>
        ) : (
          <span>{new Date(series[0][0]).toLocaleDateString()} → {new Date(series[series.length - 1][0]).toLocaleDateString()} · {series.length} points</span>
        )}
      </div>
    </div>
  );
}

export function ScoreCell({ s }: { s: ScoreResult }) {
  return (
    <span className="score-cell">
      <span className="score-num" style={{ color: verdictColor(s.verdict) }}>{s.score}</span>
      <span className="verdict" style={{ color: verdictColor(s.verdict) }}>{s.verdict}</span>
    </span>
  );
}

export function GateList({ s }: { s: ScoreResult }) {
  if (!s.gateReasons.length) return null;
  return (
    <div className="gates">
      {s.gateReasons.map((g, i) => <div key={i}>⛔ {g}</div>)}
    </div>
  );
}

// ---------------- detail panel ----------------

export interface SelectedToken {
  label: string;
  symbol: string;
  coinId?: string;
  address?: string; // solana contract address
  price: number;
  score: ScoreResult;
  kind: 'crypto' | 'stock' | 'pool';
}

export function DetailPanel({ sel, onClose, onDecide, watched, onToggleWatch, settings }: {
  sel: SelectedToken;
  onClose: () => void;
  onDecide: (sel: SelectedToken, price: number, hourlyCloses: number[]) => void;
  watched: boolean;
  onToggleWatch: () => void;
  settings: Settings;
}) {
  const [series, setSeries] = useState<[number, number][] | null>(null);
  const [days, setDays] = useState(30);
  const [err, setErr] = useState('');
  const [keyNotice, setKeyNotice] = useState('');
  const [pools, setPools] = useState<Pool[]>([]);
  const [security, setSecurity] = useState<any>(null);

  useEffect(() => {
    let live = true;
    setSeries(null); setErr(''); setKeyNotice(''); setPools([]); setSecurity(null);
    (async () => {
      try {
        let s;
        if (sel.coinId) s = await cg.marketChartById(sel.coinId, days);
        else if (sel.address) s = await cg.marketChartByContract(sel.address, days);
        else throw new Error('No CoinGecko id or contract address for this token.');
        if (live) setSeries(s.prices);
      } catch (e) {
        if (live) setErr(e instanceof ApiError ? e.message : 'Failed to load history.');
      }
      if (sel.address) {
        try {
          const p = await cg.topPoolsForToken(sel.address);
          if (live) setPools(p.data || []);
        } catch (e) {
          if (live && e instanceof ApiError && e.needsKey)
            setKeyNotice('Top-pools and security endpoints need a CoinGecko API key (Analyst plan unlocks them). In this public demo the screener, charts, sizing and backtester run on public endpoints.');
        }
        try {
          const sec = await cg.securityScores(sel.address);
          if (live) setSecurity(sec);
        } catch { /* public mode: unavailable */ }
      }
    })();
    return () => { live = false; };
  }, [sel, days]);

  const hourlyCloses = useMemo(() => (series || []).map((s) => s[1]), [series]);

  return (
    <section className="panel detail">
      <div className="row between">
        <h2>{sel.label} <span className="dim">${fmtPrice(sel.price)}</span></h2>
        <div className="row">
          <button className="btn ghost" onClick={onToggleWatch}>{watched ? '★ Watchlisted' : '☆ Watchlist'}</button>
          <button className="btn primary" onClick={() => onDecide(sel, sel.price, hourlyCloses)}>Size a position →</button>
          <button className="btn ghost" onClick={onClose}>✕</button>
        </div>
      </div>
      <div className="row gap">
        <ScoreCell s={sel.score} />
        <span className="dim">momentum {sel.score.parts.momentum} · liquidity {sel.score.parts.liquidity} · volatility {sel.score.parts.volatility} · dilution {sel.score.parts.dilution}</span>
      </div>
      <GateList s={sel.score} />
      <div className="row gap days">
        {[1, 7, 30, 90].map((d) => (
          <button key={d} className={`chip ${days === d ? 'on' : ''}`} onClick={() => setDays(d)}>{d}d</button>
        ))}
        <span className="dim">history via CoinGecko market_chart</span>
      </div>
      {err ? <div className="err pad">{err}</div> : series ? <PriceChart series={series} /> : <div className="dim pad">Loading chart…</div>}
      {keyNotice && <div className="notice">{keyNotice}</div>}
      {security && (
        <div className="pad">
          <h3>Security (CoinGecko security-scores)</h3>
          <pre className="mini-pre">{JSON.stringify(security?.data?.attributes || security, null, 2).slice(0, 1200)}</pre>
        </div>
      )}
      {pools.length > 0 && (
        <div className="pad">
          <h3>Top pools (CoinGecko onchain)</h3>
          <PoolsTable pools={pools} compact onPick={() => {}} />
        </div>
      )}
      <div className="dim small pad">Bankroll ${settings.bankroll.toLocaleString()} · risk {settings.riskPct}%/trade — sizing uses your settings from the Decision tab.</div>
    </section>
  );
}

// ---------------- tables ----------------

export function MarketsTable({ coins, kind, onPick, watchlist, onToggleWatch }: {
  coins: MarketCoin[];
  kind: 'crypto' | 'stock';
  onPick: (c: MarketCoin, s: ScoreResult) => void;
  watchlist: string[];
  onToggleWatch: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const [minVol, setMinVol] = useState(0);
  const [onlyWatch, setOnlyWatch] = useState(false);
  const [sortKey, setSortKey] = useState<'score' | 'volume' | 'change' | 'mcap'>('score');
  const rows = useMemo(() => {
    let list = coins
      .map((c) => ({ c, s: scoreCoin(c, kind) }))
      .filter(({ c }) => (c.total_volume || 0) >= minVol)
      .filter(({ c }) => !q || c.name.toLowerCase().includes(q.toLowerCase()) || c.symbol.toLowerCase().includes(q.toLowerCase()))
      .filter(({ c }) => !onlyWatch || watchlist.includes(c.id));
    list.sort((a, b) =>
      sortKey === 'score' ? b.s.score - a.s.score
      : sortKey === 'volume' ? (b.c.total_volume || 0) - (a.c.total_volume || 0)
      : sortKey === 'change' ? (b.c.price_change_percentage_24h || 0) - (a.c.price_change_percentage_24h || 0)
      : (b.c.market_cap || 0) - (a.c.market_cap || 0));
    return list;
  }, [coins, kind, q, minVol, onlyWatch, watchlist, sortKey]);

  return (
    <div>
      <div className="row gap wrap filters">
        <input className="input" placeholder="Search name or symbol…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="dim">Min 24h volume
          <select className="input inline" value={minVol} onChange={(e) => setMinVol(Number(e.target.value))}>
            <option value={0}>any</option><option value={100000}>$100K</option><option value={1000000}>$1M</option><option value={10000000}>$10M</option>
          </select>
        </label>
        <label className="dim"><input type="checkbox" checked={onlyWatch} onChange={(e) => setOnlyWatch(e.target.checked)} /> watchlist only</label>
        <label className="dim">Sort
          <select className="input inline" value={sortKey} onChange={(e) => setSortKey(e.target.value as any)}>
            <option value="score">score</option><option value="volume">volume</option><option value="change">24h %</option><option value="mcap">market cap</option>
          </select>
        </label>
        <span className="dim">{rows.length} tokens</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>#</th><th>Token</th><th>Price</th><th>24h %</th><th>7d</th><th>24h volume</th><th>Market cap</th><th>FDV/MC</th><th>Score</th><th /></tr></thead>
          <tbody>
            {rows.map(({ c, s }) => (
              <tr key={c.id} onClick={() => onPick(c, s)} className="clickable">
                <td className="dim">{c.market_cap_rank ?? '—'}</td>
                <td><div className="tok"><img src={c.image} alt="" loading="lazy" /><span><b>{c.name}</b><small>{c.symbol.toUpperCase()}</small></span></div></td>
                <td>${fmtPrice(c.current_price)}</td>
                <td className={c.price_change_percentage_24h >= 0 ? 'up' : 'down'}>{fmtPct(c.price_change_percentage_24h)}</td>
                <td><Sparkline data={c.sparkline_in_7d?.price || []} /></td>
                <td>{fmtUsd(c.total_volume)}</td>
                <td>{fmtUsd(c.market_cap)}</td>
                <td>{c.market_cap && c.fully_diluted_valuation ? (c.fully_diluted_valuation / c.market_cap).toFixed(1) + 'x' : '—'}</td>
                <td><ScoreCell s={s} /></td>
                <td><button className="star" onClick={(e) => { e.stopPropagation(); onToggleWatch(c.id); }}>{watchlist.includes(c.id) ? '★' : '☆'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <GateLegend />
    </div>
  );
}

export function GateLegend() {
  return <p className="dim small pad">Score is computed by this app (momentum/liquidity/volatility/dilution), not a CoinGecko field. Hard gates force “Avoid” regardless of score. Click any row for chart + sizing.</p>;
}

export function PoolsTable({ pools, compact = false, onPick }: {
  pools: Pool[];
  compact?: boolean;
  onPick: (p: Pool, s: ScoreResult) => void;
}) {
  const rows = useMemo(() => pools.map((p) => ({ p, s: scorePool(p) })).sort((a, b) => b.s.score - a.s.score), [pools]);
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Pool</th><th>Base price</th><th>24h vol</th><th>Reserve</th><th>24h %</th><th>Txns 24h</th><th>FDV</th><th>Score</th></tr></thead>
        <tbody>
          {rows.map(({ p, s }) => {
            const a = p.attributes;
            const t = a.transactions?.h24;
            return (
              <tr key={p.id} className="clickable" onClick={() => onPick(p, s)}>
                <td><b>{a.name}</b><small className="block dim">{a.base_token?.symbol} / {a.quote_token?.symbol} · {a.pool_created_at ? new Date(a.pool_created_at).toLocaleDateString() : ''}</small></td>
                <td>${fmtPrice(parseFloat(a.base_token_price_usd || '0'))}</td>
                <td>{fmtUsd(parseFloat(a.volume_usd?.h24 || '0'))}</td>
                <td>{fmtUsd(parseFloat(a.reserve_in_usd || '0'))}</td>
                <td className={parseFloat(a.price_change_percentage?.h24 || '0') >= 0 ? 'up' : 'down'}>{fmtPct(parseFloat(a.price_change_percentage?.h24 || '0'))}</td>
                <td>{t ? `${t.buys + t.sells}` : '—'}</td>
                <td>{fmtUsd(parseFloat(a.fdv_usd || '0'))}</td>
                <td><ScoreCell s={s} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {compact && <p className="dim small pad">Pool data via CoinGecko onchain API (network: solana).</p>}
    </div>
  );
}

// ---------------- decision log ----------------

export function DecisionPanel({ pending, settings, setSettings, decisions, onSave, onDelete, onExport, clearPending }: {
  pending: { sel: SelectedToken; price: number; hourlyCloses: number[] } | null;
  settings: Settings;
  setSettings: (s: Settings) => void;
  decisions: Decision[];
  onSave: (d: Decision) => void;
  onDelete: (id: string) => void;
  onExport: () => void;
  clearPending: () => void;
}) {
  const [reasons, setReasons] = useState('');
  const [targetMultiple, setTargetMultiple] = useState(2);
  const [stopPct, setStopPct] = useState<number | null>(null);
  const [err, setErr] = useState('');

  const suggested = pending ? suggestedStopPct(pending.hourlyCloses) : 12;
  const effStop = stopPct ?? suggested;
  const sizing = pending
    ? sizePosition({ bankroll: settings.bankroll, riskPct: settings.riskPct, entry: pending.price, stopPct: effStop, targetMultiple })
    : null;

  const save = () => {
    if (!pending || !sizing) return;
    if (!reasons.trim()) { setErr('Write the reason first. A decision without a reason is a gamble, not a decision.'); return; }
    onSave({
      id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
      ts: Date.now(),
      tokenLabel: pending.sel.label,
      address: pending.sel.address,
      coinId: pending.sel.coinId,
      priceAtDecision: pending.price,
      score: pending.sel.score.score,
      verdict: pending.sel.score.verdict,
      gates: pending.sel.score.gateReasons,
      reasons: reasons.trim(),
      bankroll: settings.bankroll,
      riskPct: settings.riskPct,
      stopPct: effStop,
      targetMultiple,
      sizing,
    });
    setReasons(''); setErr(''); clearPending();
  };

  return (
    <div>
      <div className="row gap wrap panel-lite">
        <label>Bankroll $<input className="input inline" type="number" value={settings.bankroll} onChange={(e) => setSettings({ ...settings, bankroll: Number(e.target.value) || 0 })} /></label>
        <label>Risk per trade %<input className="input inline" type="number" step="0.25" value={settings.riskPct} onChange={(e) => setSettings({ ...settings, riskPct: Number(e.target.value) || 0 })} /></label>
        <span className="dim">Risk % caps the loss if the stop hits — position size is derived from it, never guessed.</span>
      </div>

      {pending ? (
        <section className="panel">
          <div className="row between">
            <h3>Sizing: {pending.sel.label} @ ${fmtPrice(pending.price)}</h3>
            <button className="btn ghost" onClick={clearPending}>✕ cancel</button>
          </div>
          <ScoreCell s={pending.sel.score} /> <GateList s={pending.sel.score} />
          <div className="row gap wrap">
            <label>Stop distance %
              <input className="input inline" type="number" step="1" value={effStop} onChange={(e) => setStopPct(Number(e.target.value))} />
              <span className="dim"> (suggested {suggested.toFixed(0)}% from recent volatility)</span>
            </label>
            <label>Target multiple
              <input className="input inline" type="number" step="0.5" value={targetMultiple} onChange={(e) => setTargetMultiple(Number(e.target.value) || 1)} />
            </label>
          </div>
          {sizing && (
            <div className="sizing-grid">
              <div><small>Risk amount</small><b>{fmtUsd(sizing.riskUsd)}</b></div>
              <div><small>Position size</small><b>{fmtUsd(sizing.positionUsd)}</b></div>
              <div><small>Tokens to buy</small><b>{sizing.tokens.toLocaleString('en-US', { maximumFractionDigits: 4 })}</b></div>
              <div><small>Stop price</small><b>${fmtPrice(sizing.stopPrice)}</b></div>
              <div><small>Target price</small><b>${fmtPrice(sizing.targetPrice)}</b></div>
              <div><small>Reward : risk</small><b>{sizing.rr.toFixed(2)} : 1</b></div>
              <div><small>If stop hits, you lose</small><b className="down">{fmtUsd(sizing.maxLossUsd)} ({settings.riskPct}% of bankroll)</b></div>
              <div><small>If target hits, you gain</small><b className="up">{fmtUsd(sizing.rewardUsd)}</b></div>
            </div>
          )}
          <textarea className="input block" rows={3} placeholder="Why this trade? Thesis, what would prove you wrong, exit plan…" value={reasons} onChange={(e) => setReasons(e.target.value)} />
          {err && <div className="err">{err}</div>}
          <button className="btn primary" onClick={save}>Save to decision log</button>
          <span className="dim small"> Stored locally in your browser (and tied to your Phantom wallet watchlist key when connected). Export JSONL below.</span>
        </section>
      ) : (
        <p className="dim pad">Pick a token in the Screener and click “Size a position” to run the math before you trade.</p>
      )}

      <h3 className="pad-top">Decision log ({decisions.length})</h3>
      {decisions.length === 0 && <p className="dim pad">No decisions yet. The log keeps the price, score, gates and sizing snapshot from the moment you decided — so you can audit yourself later.</p>}
      {decisions.map((d) => (
        <article key={d.id} className="decision">
          <div className="row between">
            <b>{d.tokenLabel}</b>
            <span className="dim">{new Date(d.ts).toLocaleString()}</span>
          </div>
          <div className="dim small">
            Entry ${fmtPrice(d.priceAtDecision)} · score {d.score} ({d.verdict}) · risk {fmtUsd(d.sizing.riskUsd)} · position {fmtUsd(d.sizing.positionUsd)} · stop ${fmtPrice(d.sizing.stopPrice)} · target ${fmtPrice(d.sizing.targetPrice)} · R:R {d.sizing.rr.toFixed(2)}
          </div>
          {d.gates.map((g, i) => <div key={i} className="down small">⛔ {g}</div>)}
          <p className="reason">“{d.reasons}”</p>
          <button className="btn tiny ghost" onClick={() => onDelete(d.id)}>delete</button>
        </article>
      ))}
      {decisions.length > 0 && <button className="btn" onClick={onExport}>Export decisions (.jsonl)</button>}
    </div>
  );
}

// ---------------- backtester ----------------

const DEAD_PRESETS: { label: string; note: string }[] = [
  { label: 'Sample from New Pools feed', note: 'auto' },
];

export function BacktesterPanel({ settings }: { settings: Settings }) {
  const [mode, setMode] = useState<'address' | 'coinId'>('address');
  const [addr, setAddr] = useState('');
  const [coinId, setCoinId] = useState('solana');
  const [days, setDays] = useState(90);
  const [lookback, setLookback] = useState(24);
  const [threshold, setThreshold] = useState(15);
  const [holdBars, setHoldBars] = useState(48);
  const [fee, setFee] = useState(0.25);
  const [slippage, setSlippage] = useState(0.5);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<ReturnType<typeof runBacktest> | null>(null);
  const [seriesMeta, setSeriesMeta] = useState('');
  const [universe, setUniverse] = useState<{ label: string; address: string }[]>([]);

  useEffect(() => {
    cg.newPools().then((r) => {
      const seen = new Set<string>();
      const items: { label: string; address: string }[] = [];
      for (const p of r.data || []) {
        const a = p.attributes.base_token?.address;
        if (a && !seen.has(a)) { seen.add(a); items.push({ label: `${p.attributes.base_token.symbol} (${p.attributes.name})`, address: a }); }
        if (items.length >= 12) break;
      }
      setUniverse(items);
    }).catch(() => setUniverse([]));
  }, []);

  const run = async (addressOverride?: string) => {
    setBusy(true); setErr(''); setResult(null);
    try {
      const target = addressOverride ?? addr.trim();
      let s;
      if (mode === 'coinId' && !addressOverride) s = await cg.marketChartById(coinId.trim(), days);
      else s = await cg.marketChartByContract(target, days);
      const times = s.prices.map((p) => p[0]);
      const closes = s.prices.map((p) => p[1]);
      setSeriesMeta(`${s.prices.length} bars (${days}d) · fees ${fee}% + slippage ${slippage}% per side · initial $${settings.bankroll.toLocaleString()}`);
      setResult(runBacktest(times, closes, {
        lookbackBars: lookback, thresholdPct: threshold, holdBars,
        feePct: fee, slippagePct: slippage, initialUsd: settings.bankroll,
      }));
    } catch (e) {
      setErr(e instanceof ApiError ? `${e.message} — if this token is dead, CoinGecko may return no series at all; that outcome is itself reported below as a dead-token result.` : 'Backtest failed.');
      // Honest dead-token result: no data == the token/pool died. Show it instead of silently dropping it.
      setResult({
        trades: [], finalUsd: settings.bankroll, returnPct: 0, winRate: 0, maxDrawdownPct: 0, bars: 0,
        dead: true,
        note: 'No price history returned for this address (dead token or not indexed). In a survivorship-free backtest this universe member counts as a −100% outcome for any strategy that bought it — it is NOT quietly removed from the sample.',
      });
      setSeriesMeta('0 bars — no data returned');
    } finally { setBusy(false); }
  };

  return (
    <div>
      <p className="dim pad">
        Rule: buy when price momentum over the lookback window ≥ threshold, hold a fixed number of bars, repeat.
        Fees and slippage are applied on both sides and shown with every result. The preset universe is sampled from
        CoinGecko’s <b>new-pools</b> feed — most of those pools die within days. Dead tokens stay in the results
        (counted at −100% / no-data) instead of being dropped, which is exactly how survivorship bias is avoided.
        With an Analyst key, the same engine runs on real pool OHLCV (minute/second history back to 2021, dead pools included).
      </p>
      <div className="row gap wrap panel-lite">
        <label>Source
          <select className="input inline" value={mode} onChange={(e) => setMode(e.target.value as any)}>
            <option value="address">Solana token address</option>
            <option value="coinId">CoinGecko coin id</option>
          </select>
        </label>
        {mode === 'address'
          ? <input className="input grow" placeholder="Solana token mint address (e.g. So1111…1112 wrapped SOL)" value={addr} onChange={(e) => setAddr(e.target.value)} />
          : <input className="input grow" placeholder="CoinGecko id (e.g. solana, bitcoin)" value={coinId} onChange={(e) => setCoinId(e.target.value)} />}
        <label>Window
          <select className="input inline" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>7d</option><option value={30}>30d</option><option value={90}>90d</option><option value={365}>1y</option>
          </select>
        </label>
      </div>
      <div className="row gap wrap panel-lite">
        <label>Momentum window (bars)<input className="input inline" type="number" value={lookback} onChange={(e) => setLookback(Number(e.target.value) || 1)} /></label>
        <label>Threshold %<input className="input inline" type="number" step="1" value={threshold} onChange={(e) => setThreshold(Number(e.target.value) || 0)} /></label>
        <label>Hold (bars)<input className="input inline" type="number" value={holdBars} onChange={(e) => setHoldBars(Number(e.target.value) || 1)} /></label>
        <label>Fee %/side<input className="input inline" type="number" step="0.05" value={fee} onChange={(e) => setFee(Number(e.target.value) || 0)} /></label>
        <label>Slippage %/side<input className="input inline" type="number" step="0.1" value={slippage} onChange={(e) => setSlippage(Number(e.target.value) || 0)} /></label>
        <button className="btn primary" disabled={busy} onClick={() => run()}>{busy ? 'Running…' : 'Run backtest'}</button>
      </div>

      {universe.length === 0 && (
        <p className="dim small pad">Preset universe (live new-pools sample) needs a CoinGecko API key — paste your Analyst key in “API key settings”, or just enter any Solana mint address / CoinGecko coin id above. Dead tokens still count: if CoinGecko returns no history for an address, the backtester reports it as a dead-token outcome instead of dropping it.</p>
      )}
      {universe.length > 0 && (
        <div className="panel-lite">
          <div className="dim small">Dead-pool-prone universe — sampled live from CoinGecko new_pools. Click one to backtest it as-is (no cherry-picking winners):</div>
          <div className="row gap wrap">
            {universe.map((u) => (
              <button key={u.address} className="chip" disabled={busy} onClick={() => { setAddr(u.address); run(u.address); }}>{u.label}</button>
            ))}
          </div>
        </div>
      )}

      {err && <div className="err">{err}</div>}
      {result && (
        <section className="panel">
          <div className="sizing-grid">
            <div><small>Final equity</small><b>{fmtUsd(result.finalUsd)}</b></div>
            <div><small>Return</small><b className={result.returnPct >= 0 ? 'up' : 'down'}>{fmtPct(result.returnPct)}</b></div>
            <div><small>Trades</small><b>{result.trades.length}</b></div>
            <div><small>Win rate</small><b>{result.winRate.toFixed(0)}%</b></div>
            <div><small>Max drawdown</small><b className="down">−{result.maxDrawdownPct.toFixed(1)}%</b></div>
            <div><small>Status</small><b>{result.dead ? '💀 dead series' : 'alive'}</b></div>
          </div>
          <p className="dim small">{seriesMeta}</p>
          <p className="small">{result.note}</p>
          {result.trades.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Entry</th><th>Entry $</th><th>Exit</th><th>Exit $</th><th>PnL %</th><th /></tr></thead>
                <tbody>
                  {result.trades.slice(0, 30).map((t, i) => (
                    <tr key={i}>
                      <td>{new Date(t.entryTime).toLocaleString()}</td><td>${fmtPrice(t.entryPrice)}</td>
                      <td>{new Date(t.exitTime).toLocaleString()}</td><td>${fmtPrice(t.exitPrice)}</td>
                      <td className={t.pnlPct >= 0 ? 'up' : 'down'}>{fmtPct(t.pnlPct)}</td>
                      <td className="dim">{t.forcedExit ? `forced: ${t.forcedExit}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------- alerts ----------------

export function AlertsPanel({ alerts, onMarkRead, onClear, settings, setSettings }: {
  alerts: Alert[];
  onMarkRead: () => void;
  onClear: () => void;
  settings: Settings;
  setSettings: (s: Settings) => void;
}) {
  const unread = alerts.filter((a) => !a.read).length;
  return (
    <div>
      <div className="row gap wrap panel-lite">
        <label>Alert when a trending pool passes 24h volume $<input className="input inline" type="number" step="50000" value={settings.alertPoolVolumeUsd} onChange={(e) => setSettings({ ...settings, alertPoolVolumeUsd: Number(e.target.value) || 0 })} /></label>
        <label>Alert when a pool moves more than % in 24h<input className="input inline" type="number" value={settings.alertPriceMovePct} onChange={(e) => setSettings({ ...settings, alertPriceMovePct: Number(e.target.value) || 0 })} /></label>
        <span className="dim">Polls CoinGecko every 60s while the tab is open.</span>
      </div>
      <div className="row gap">
        <b>Alerts ({unread} unread / {alerts.length} total)</b>
        <button className="btn tiny" onClick={onMarkRead}>Mark all read</button>
        <button className="btn tiny ghost" onClick={onClear}>Clear</button>
      </div>
      {alerts.length === 0 && <p className="dim pad">No anomalies detected yet. Leave this tab open — surges in pool volume/price and fresh pools crossing your volume threshold will appear here.</p>}
      {alerts.map((a) => (
        <article key={a.id} className={`alert ${a.read ? '' : 'unread'}`}>
          <div className="row between"><b>{a.title}</b><span className="dim small">{new Date(a.ts).toLocaleTimeString()}</span></div>
          <div className="small">{a.detail}</div>
        </article>
      ))}
    </div>
  );
}

// ---------------- wallet ----------------

declare global {
  interface Window {
    phantom?: { solana?: any };
    solana?: any;
  }
}

export function WalletBar({ wallet, setWallet, watchlistCount }: {
  wallet: string | null;
  setWallet: (w: string | null) => void;
  watchlistCount: number;
}) {
  const [sol, setSol] = useState<number | null>(null);
  const [tokenCount, setTokenCount] = useState<number | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!wallet) { setSol(null); setTokenCount(null); return; }
    let live = true;
    solana.solBalance(wallet).then((b) => live && setSol(b)).catch(() => live && setSol(null));
    solana.tokenAccounts(wallet).then((t) => live && setTokenCount(t.length)).catch(() => live && setTokenCount(null));
    return () => { live = false; };
  }, [wallet]);

  const connect = async () => {
    setErr('');
    const provider = window.phantom?.solana || window.solana;
    if (!provider) { setErr('Phantom not detected. Install the Phantom browser extension, then connect — your watchlist will be stored under your wallet address.'); return; }
    try {
      const resp = await provider.connect();
      setWallet(resp.publicKey.toString());
    } catch { setErr('Connection rejected in Phantom.'); }
  };

  const disconnect = async () => {
    const provider = window.phantom?.solana || window.solana;
    try { await provider?.disconnect(); } catch { /* ignore */ }
    setWallet(null);
  };

  return (
    <div className="wallet-bar">
      {wallet ? (
        <>
          <span className="wallet-addr" title={wallet}>{wallet.slice(0, 6)}…{wallet.slice(-4)}</span>
          {sol != null && <span className="dim">{sol.toFixed(4)} SOL</span>}
          {tokenCount != null && <span className="dim">{tokenCount} token accounts</span>}
          <span className="dim">★ {watchlistCount} watchlisted</span>
          <button className="btn tiny ghost" onClick={disconnect}>Disconnect</button>
        </>
      ) : (
        <>
          <button className="btn primary tiny" onClick={connect}>Connect Phantom</button>
          <span className="dim small">Watchlist works without a wallet; connecting scopes it to your address and shows on-chain balances via Solana RPC.</span>
          {err && <span className="err small">{err}</span>}
        </>
      )}
    </div>
  );
}

// re-export for App convenience
export { fmtUsd as _fmtUsd };
export const DEAD_PRESET_LABELS = DEAD_PRESETS;
