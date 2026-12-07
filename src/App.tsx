import { useEffect, useMemo, useRef, useState } from 'react';
import { cg, storedApiKey, storedKeyType, saveApiKey, ApiError, type MarketCoin, type Pool, type KeyType } from './api';
import {
  scoreCoin, scorePool, fmtUsd, fmtPct,
  loadDecisions, saveDecisions, loadAlerts, saveAlerts, loadSettings, saveSettings,
  loadWatchlist, saveWatchlist, uid,
  type Decision, type Alert, type Settings,
} from './lib';
import {
  MarketsTable, PoolsTable, DetailPanel, DecisionPanel, BacktesterPanel, AlertsPanel, WalletBar,
  type SelectedToken,
} from './components';

type Tab = 'markets' | 'pools' | 'stocks' | 'backtest' | 'decisions' | 'alerts';

export default function App() {
  const [tab, setTab] = useState<Tab>('markets');
  const [coins, setCoins] = useState<MarketCoin[]>([]);
  const [stocks, setStocks] = useState<MarketCoin[]>([]);
  const [trending, setTrending] = useState<Pool[]>([]);
  const [newPools, setNewPools] = useState<Pool[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [needsKey, setNeedsKey] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [poolsError, setPoolsError] = useState('');

  const [wallet, setWallet] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<string[]>(() => loadWatchlist(null));
  const [decisions, setDecisions] = useState<Decision[]>(() => loadDecisions());
  const [alerts, setAlerts] = useState<Alert[]>(() => loadAlerts());
  const [settings, setSettingsState] = useState<Settings>(() => loadSettings());
  const [selected, setSelected] = useState<SelectedToken | null>(null);
  const [pendingDecision, setPendingDecision] = useState<{ sel: SelectedToken; price: number; hourlyCloses: number[] } | null>(null);
  const [showKeySettings, setShowKeySettings] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [keyTypeInput, setKeyTypeInput] = useState<KeyType>('pro');
  const [apiStatus, setApiStatus] = useState<string>('');

  const prevPools = useRef<Map<string, { vol24: number; chg24: number }>>(new Map());
  const prevMarkets = useRef<Map<string, number>>(new Map());

  const setSettings = (s: Settings) => { setSettingsState(s); saveSettings(s); };
  const unread = alerts.filter((a) => !a.read).length;

  const pushAlert = (kind: Alert['kind'], title: string, detail: string) => {
    setAlerts((prev) => {
      const next = [{ id: uid(), ts: Date.now(), kind, title, detail, read: false }, ...prev].slice(0, 200);
      saveAlerts(next);
      return next;
    });
  };

  const toggleWatch = (id: string) => {
    setWatchlist((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      saveWatchlist(wallet, next);
      return next;
    });
  };

  useEffect(() => { setWatchlist(loadWatchlist(wallet)); }, [wallet]);

  const loadPools = async (attempt = 0): Promise<{ trending: Pool[]; fresh: Pool[] }> => {
    try {
      const [t, np] = await Promise.all([cg.trendingPools(), cg.newPools()]);
      setPoolsError('');
      return { trending: t.data || [], fresh: np.data || [] };
    } catch (e) {
      if (e instanceof ApiError && e.status === 429 && attempt < 2) {
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
        return loadPools(attempt + 1);
      }
      setPoolsError(
        e instanceof ApiError && e.needsKey
          ? 'CoinGecko onchain pool feeds (trending / new pools) require an API key — HTTP 401. Paste your Analyst key in “API key settings” above to unlock them. The Screener, charts, sizing and backtester work without a key.'
          : e instanceof ApiError ? e.message : 'Pool feeds failed to load.',
      );
      return { trending: [], fresh: [] };
    }
  };

  const loadAll = async (silent = false) => {
    if (!silent) setLoading(true);
    setError(''); setNeedsKey(false);
    try {
      const [m, st] = await Promise.allSettled([
        cg.markets({ perPage: 100 }),
        cg.tokenizedStocks(),
      ]);
      if (m.status === 'fulfilled') setCoins(m.value); else throw m.reason;
      if (st.status === 'fulfilled') setStocks(st.value);
      const { trending: tp, fresh: fp } = await loadPools();
      setTrending(tp); setNewPools(fp);
      detectAnomalies(tp, fp, m.status === 'fulfilled' ? m.value : []);
      setLastUpdated(new Date());
    } catch (e) {
      if (e instanceof ApiError && e.needsKey) { setNeedsKey(true); setError(''); }
      else setError(e instanceof ApiError ? e.message : 'Failed to load CoinGecko data.');
    } finally { setLoading(false); }
  };

  const detectAnomalies = (trendingPools: Pool[], freshPools: Pool[], marketCoins: MarketCoin[]) => {
    const s = loadSettings();
    for (const p of trendingPools) {
      const a = p.attributes;
      const vol24 = parseFloat(a.volume_usd?.h24 || '0');
      const chg24 = parseFloat(a.price_change_percentage?.h24 || '0');
      const prev = prevPools.current.get(p.id);
      if (prev && vol24 > prev.vol24 * 1.8 && vol24 > 50_000) {
        pushAlert('pool-volume', `Volume surge: ${a.name}`, `24h volume jumped ${fmtUsd(prev.vol24)} → ${fmtUsd(vol24)} (x${(vol24 / Math.max(prev.vol24, 1)).toFixed(1)}) since last poll.`);
      }
      if (vol24 >= s.alertPoolVolumeUsd && (!prev || prev.vol24 < s.alertPoolVolumeUsd)) {
        pushAlert('pool-volume', `Pool over volume threshold: ${a.name}`, `${fmtUsd(vol24)} in 24h volume (threshold ${fmtUsd(s.alertPoolVolumeUsd)}), reserve ${fmtUsd(parseFloat(a.reserve_in_usd || '0'))}.`);
      }
      if (Math.abs(chg24) >= s.alertPriceMovePct && (!prev || Math.abs(prev.chg24) < s.alertPriceMovePct)) {
        pushAlert('pool-price', `Big 24h move: ${a.name}`, `${fmtPct(chg24)} in 24h at ${fmtUsd(vol24)} volume. Check whether liquidity can actually absorb size before acting.`);
      }
      prevPools.current.set(p.id, { vol24, chg24 });
    }
    for (const p of freshPools) {
      const a = p.attributes;
      const vol24 = parseFloat(a.volume_usd?.h24 || '0');
      if (vol24 >= s.alertPoolVolumeUsd) {
        pushAlert('new-pool', `Fresh pool already busy: ${a.name}`, `Created ${a.pool_created_at ? new Date(a.pool_created_at).toLocaleString() : 'recently'}, already ${fmtUsd(vol24)} volume in 24h. New pools are where rugs live — size accordingly.`);
      }
    }
    for (const c of marketCoins) {
      const prev = prevMarkets.current.get(c.id);
      const chg = c.price_change_percentage_24h || 0;
      if (prev != null && Math.abs(chg) >= 30 && Math.abs(prev) < 30) {
        pushAlert('market-move', `${c.name} (${c.symbol.toUpperCase()}) +/−${Math.abs(chg).toFixed(0)}% in 24h`, `Price $${c.current_price.toLocaleString()} · 24h volume ${fmtUsd(c.total_volume)}.`);
      }
      prevMarkets.current.set(c.id, chg);
    }
  };

  useEffect(() => {
    loadAll();
    pushAlert('system', 'Alert engine armed', 'Polling CoinGecko trending/new pools and top markets every 60 seconds while this tab stays open.');
    const id = setInterval(() => loadAll(true), 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveDecision = (d: Decision) => {
    const next = [d, ...decisions];
    setDecisions(next); saveDecisions(next);
  };
  const deleteDecision = (id: string) => {
    const next = decisions.filter((d) => d.id !== id);
    setDecisions(next); saveDecisions(next);
  };
  const exportDecisions = () => {
    const jsonl = decisions.map((d) => JSON.stringify(d)).join('\n');
    const blob = new Blob([jsonl], { type: 'application/jsonl' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'decisions.jsonl'; a.click();
    URL.revokeObjectURL(url);
  };

  const openDecisionFor = (sel: SelectedToken, price: number, hourlyCloses: number[]) => {
    setPendingDecision({ sel, price, hourlyCloses });
    setTab('decisions');
  };

  const applyKey = async () => {
    saveApiKey(keyInput.trim(), keyTypeInput);
    setApiStatus('Saved. Testing…');
    try {
      const key = keyInput.trim();
      const base = key && keyTypeInput === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
      const headers: Record<string, string> = { accept: 'application/json' };
      if (key) headers[keyTypeInput === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = key;
      const res = await fetch(`${base}/ping`, { headers });
      setApiStatus(res.ok ? `Key works (HTTP 200 from ${keyTypeInput === 'pro' ? 'pro-api' : 'api'}). Reloading data…` : `Key rejected (HTTP ${res.status}). Check the key and type.`);
      if (res.ok) loadAll();
    } catch { setApiStatus('Network error while testing the key.'); }
  };

  const hasKey = !!storedApiKey();
  const tabDefs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'markets', label: 'Screener' },
    { id: 'pools', label: 'Solana pools' },
    { id: 'stocks', label: 'Tokenized stocks' },
    { id: 'backtest', label: 'Backtester' },
    { id: 'decisions', label: `Decision log${decisions.length ? ` (${decisions.length})` : ''}` },
    { id: 'alerts', label: 'Alerts', badge: unread },
  ];

  const poolPick = (p: Pool) => {
    const a = p.attributes;
    setSelected({
      label: a.name,
      symbol: a.base_token?.symbol || '',
      address: a.base_token?.address,
      price: parseFloat(a.base_token_price_usd || '0'),
      score: scorePool(p),
      kind: 'pool',
    });
  };
  const coinPick = (c: MarketCoin, kind: 'crypto' | 'stock') => {
    setSelected({
      label: c.name,
      symbol: c.symbol.toUpperCase(),
      coinId: c.id,
      price: c.current_price,
      score: scoreCoin(c, kind),
      kind,
    });
  };

  const headerStats = useMemo(() => {
    const topPoolVol = trending.reduce((sum, p) => sum + parseFloat(p.attributes.volume_usd?.h24 || '0'), 0);
    return { topPoolVol };
  }, [trending]);

  return (
    <div className="app">
      <header>
        <div>
          <h1>Longtail Screener</h1>
          <p className="tagline">Solana token screener with risk-sized decisions — beyond the Builder Kit recipe: position sizing, survivorship-aware backtests, Phantom watchlist, tokenized stocks, anomaly alerts.</p>
        </div>
        <div className="header-right">
          <WalletBar wallet={wallet} setWallet={setWallet} watchlistCount={watchlist.length} />
          <div className="row gap">
            <span className={`pill ${hasKey ? 'ok' : 'warn'}`}>{hasKey ? `CoinGecko key: ${storedKeyType()} mode` : 'Public demo mode (no key)'}</span>
            <button className="btn tiny" onClick={() => { setKeyInput(storedApiKey()); setKeyTypeInput(storedKeyType()); setShowKeySettings((v) => !v); }}>API key settings</button>
          </div>
          {lastUpdated && <div className="dim small">Updated {lastUpdated.toLocaleTimeString()} · auto-refresh 60s · trending-pool volume {fmtUsd(headerStats.topPoolVol)}</div>}
        </div>
      </header>

      {showKeySettings && (
        <section className="panel key-settings">
          <h3>CoinGecko API key (optional)</h3>
          <p className="dim small">
            The public demo runs on rate-limited public endpoints. Paste your own key to unlock onchain endpoints
            (top pools per token, pool OHLCV back to 2021, security scores) at Analyst limits. The key is stored
            only in this browser’s localStorage — never commit it, never share it.
          </p>
          <div className="row gap wrap">
            <input className="input grow" type="password" placeholder="CG-… API key" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} />
            <select className="input inline" value={keyTypeInput} onChange={(e) => setKeyTypeInput(e.target.value as KeyType)}>
              <option value="pro">Analyst / Pro (pro-api)</option>
              <option value="demo">Demo (api)</option>
            </select>
            <button className="btn primary" onClick={applyKey}>Save & test</button>
            <button className="btn ghost" onClick={() => { saveApiKey('', keyTypeInput); setApiStatus('Key cleared. Back to public mode.'); loadAll(); }}>Clear</button>
          </div>
          {apiStatus && <div className="small pad-top">{apiStatus}</div>}
        </section>
      )}

      <nav className="tabs">
        {tabDefs.map((t) => (
          <button key={t.id} className={`tab ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}{t.badge ? <span className="badge">{t.badge}</span> : null}
          </button>
        ))}
      </nav>

      {error && <div className="err banner">{error}</div>}
      {needsKey && (
        <div className="notice banner">
          The endpoints behind this view need a CoinGecko API key. Open “API key settings” above and paste yours —
          or grab a free Analyst key via the hackathon access form. The Screener, tokenized-stock and pool feeds
          above work without a key in public demo mode.
        </div>
      )}
      {loading && <div className="dim pad">Loading CoinGecko data…</div>}

      {(tab === 'markets' || tab === 'pools' || tab === 'stocks') && selected && (
        <DetailPanel
          sel={selected}
          onClose={() => setSelected(null)}
          onDecide={openDecisionFor}
          watched={watchlist.includes(selected.coinId || selected.address || '')}
          onToggleWatch={() => toggleWatch(selected.coinId || selected.address || '')}
          settings={settings}
        />
      )}

      {tab === 'markets' && !loading && (
        <MarketsTable coins={coins} kind="crypto" onPick={(c, s) => coinPick(c, 'crypto')} watchlist={watchlist} onToggleWatch={toggleWatch} />
      )}

      {tab === 'pools' && !loading && (
        <div>
          {poolsError && <div className="err banner">{poolsError} <button className="btn tiny" onClick={() => loadAll(true)}>Retry</button></div>}
          <h2 className="pad-top">Trending pools on Solana <span className="dim small">(CoinGecko onchain · public feed)</span></h2>
          <PoolsTable pools={trending} onPick={poolPick} />
          <h2 className="pad-top">New pools <span className="dim small">(most will die — that is the point of tracking them)</span></h2>
          <PoolsTable pools={newPools} onPick={poolPick} />
        </div>
      )}

      {tab === 'stocks' && !loading && (
        <div>
          <p className="dim pad">
            Tokenized stocks/ETFs on-chain, priced by CoinGecko. Scored with the stock profile (liquidity-weighted,
            no memecoin momentum chasing). Always compare against the underlying equity’s reference price before trading —
            premiums/discounts vs the reference are the trade, not the token’s own 24h wiggle.
          </p>
          <MarketsTable coins={stocks} kind="stock" onPick={(c, s) => coinPick(c, 'stock')} watchlist={watchlist} onToggleWatch={toggleWatch} />
        </div>
      )}

      {tab === 'backtest' && <BacktesterPanel settings={settings} />}

      {tab === 'decisions' && (
        <DecisionPanel
          pending={pendingDecision}
          settings={settings}
          setSettings={setSettings}
          decisions={decisions}
          onSave={(d) => { saveDecision(d); setPendingDecision(null); }}
          onDelete={deleteDecision}
          onExport={exportDecisions}
          clearPending={() => setPendingDecision(null)}
        />
      )}

      {tab === 'alerts' && (
        <AlertsPanel
          alerts={alerts}
          onMarkRead={() => { const next = alerts.map((a) => ({ ...a, read: true })); setAlerts(next); saveAlerts(next); }}
          onClear={() => { setAlerts([]); saveAlerts([]); }}
          settings={settings}
          setSettings={setSettings}
        />
      )}

      <footer>
        <span>Market data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> · Solana balances via public Solana JSON-RPC · Scores, sizing and backtest results are computed by this app, not CoinGecko fields · Reference build studied: Long Tail Builder Kit “Screener with a decision log” — this app goes beyond it (see README).</span>
        <span className="dim">Not financial advice. Paper trading is fine — the FAQ says so too.</span>
      </footer>
    </div>
  );
}
