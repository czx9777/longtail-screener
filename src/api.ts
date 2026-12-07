// CoinGecko API client + Solana RPC helpers.
// Data attribution: market data shown in this app is provided by CoinGecko API.

export type KeyType = 'pro' | 'demo';

const LS_KEY = 'lt_cg_key';
const LS_KEY_TYPE = 'lt_cg_key_type';

export function storedApiKey(): string {
  try {
    return localStorage.getItem(LS_KEY) || import.meta.env.VITE_COINGECKO_API_KEY || '';
  } catch {
    return import.meta.env.VITE_COINGECKO_API_KEY || '';
  }
}
export function storedKeyType(): KeyType {
  try {
    const t = localStorage.getItem(LS_KEY_TYPE);
    if (t === 'demo' || t === 'pro') return t;
  } catch { /* ignore */ }
  return (import.meta.env.VITE_COINGECKO_KEY_TYPE as KeyType) === 'demo' ? 'demo' : 'pro';
}
export function saveApiKey(key: string, type: KeyType) {
  try {
    localStorage.setItem(LS_KEY, key);
    localStorage.setItem(LS_KEY_TYPE, type);
  } catch { /* ignore */ }
}

export class ApiError extends Error {
  status: number;
  needsKey: boolean;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.needsKey = status === 401;
  }
}

async function cgGet<T>(path: string, params: Record<string, string | number | boolean> = {}): Promise<T> {
  const key = storedApiKey();
  const type = storedKeyType();
  const base = key && type === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
  const url = `${base}${path}?${qs.toString()}`;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (key) headers[type === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = key;
  const res = await fetch(url, { headers });
  if (res.status === 429) throw new ApiError(429, 'CoinGecko rate limit hit (HTTP 429). Wait a minute and retry — a free Analyst key raises this to 500 RPM.');
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      msg = j?.status?.error_message || j?.error || msg;
    } catch { /* keep default */ }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export interface MarketCoin {
  id: string;
  symbol: string;
  name: string;
  image: string;
  current_price: number;
  market_cap: number | null;
  market_cap_rank: number | null;
  fully_diluted_valuation: number | null;
  total_volume: number;
  high_24h: number;
  low_24h: number;
  price_change_percentage_24h: number;
  circulating_supply: number | null;
  total_supply: number | null;
  ath: number;
  ath_change_percentage: number;
  sparkline_in_7d?: { price: number[] };
}

export interface PoolAttrs {
  name: string;
  address: string;
  base_token: { id: string; symbol: string; name: string; address: string };
  quote_token: { id: string; symbol: string; name: string; address: string };
  base_token_price_usd: string;
  quote_token_price_usd: string;
  reserve_in_usd: string;
  fdv_usd: string;
  market_cap_usd: string;
  volume_usd: { h24: string; h6: string; h1: string };
  price_change_percentage: { h1: string; h6: string; h24: string };
  transactions: { h24: { buys: number; sells: number; buyers: number; sellers: number } };
  pool_created_at: string;
}

export interface Pool {
  id: string;
  attributes: PoolAttrs;
}

export interface Series {
  prices: [number, number][];
  market_caps: [number, number][];
  total_volumes: [number, number][];
}

export const cg = {
  markets: (params: { category?: string; perPage?: number; order?: string; page?: number } = {}) =>
    cgGet<MarketCoin[]>('/coins/markets', {
      vs_currency: 'usd',
      per_page: params.perPage ?? 100,
      page: params.page ?? 1,
      order: params.order ?? 'volume_desc',
      sparkline: true,
      price_change_percentage: '24h',
      ...(params.category ? { category: params.category } : {}),
    }),
  trendingPools: (network = 'solana') =>
    cgGet<{ data: Pool[] }>(`/onchain/networks/${network}/trending_pools`, { include: 'attributes' }),
  newPools: (network = 'solana') =>
    cgGet<{ data: Pool[] }>(`/onchain/networks/${network}/new_pools`, { include: 'attributes' }),
  topPoolsForToken: (address: string, network = 'solana') =>
    cgGet<{ data: Pool[] }>(`/onchain/networks/${network}/tokens/${address}/top_pools`, { include: 'attributes' }),
  poolOhlcv: (poolAddress: string, timeframe: string, network = 'solana') =>
    cgGet<{ data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } }>(
      `/onchain/networks/${network}/pools/${poolAddress}/ohlcv`,
      { timeframe, aggregate: 1, currency: 'usd', token: 'both' },
    ),
  tokenInfo: (address: string, network = 'solana') =>
    cgGet<any>(`/onchain/networks/${network}/tokens/${address}/info`, {}),
  securityScores: (address: string, network = 'solana') =>
    cgGet<any>(`/onchain/networks/${network}/tokens/${address}/security-scores`, {}),
  marketChartById: (id: string, days: number) =>
    cgGet<Series>(`/coins/${id}/market_chart`, { vs_currency: 'usd', days, ...(days > 30 ? { interval: 'daily' } : {}) }),
  marketChartByContract: (address: string, days: number, network = 'solana') =>
    cgGet<Series>(`/coins/${network}/contract/${address}/market_chart`, { vs_currency: 'usd', days }),
  search: (query: string) => cgGet<any>('/search', { query }),
  coinDetail: (id: string) =>
    cgGet<any>(`/coins/${id}`, {
      localization: false, tickers: false, market_data: true,
      community_data: false, developer_data: false, sparkline: false,
    }),
  tokenizedStocks: () => cg.markets({ category: 'tokenized-stock', perPage: 100 }),
  solanaEcosystem: () => cg.markets({ category: 'solana-ecosystem', perPage: 100 }),
};

// ---- Solana JSON-RPC (public mainnet-beta by default) ----

const RPC = import.meta.env.VITE_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message || 'RPC error');
  return j.result as T;
}

export const solana = {
  solBalance: (address: string) =>
    rpc<{ value: number }>('getBalance', [address]).then((r) => r.value / 1e9),
  tokenAccounts: (address: string) =>
    rpc<{ value: unknown[] }>('getTokenAccountsByOwner', [
      address,
      { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
      { encoding: 'jsonParsed' },
    ]).then((r) => r.value),
};
