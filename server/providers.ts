// Market data providers. Everything here uses free, keyless public endpoints.

export interface Bar {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface SymbolMeta {
  source: 'binance' | 'yahoo'
  ticker: string
  name: string
  exchange: string
  type: string
  pricePrecision: number
  volumePrecision: number
}

export interface Quote {
  key: string
  price: number | null
  changePct: number | null
}

export const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'] as const
export type Timeframe = (typeof TIMEFRAMES)[number]

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const TF_MS: Record<Timeframe, number> = {
  '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '30m': 30 * MIN,
  '1h': HOUR, '2h': 2 * HOUR, '4h': 4 * HOUR,
  '1D': DAY, '1W': 7 * DAY, '1M': 30 * DAY
}

// ---------- tiny TTL cache that also de-duplicates in-flight requests ----------

const cache = new Map<string, { at: number; value: Promise<unknown> }>()

function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>
  const value = fn()
  cache.set(key, { at: Date.now(), value })
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key)
  })
  if (cache.size > 500) {
    const now = Date.now()
    for (const [k, v] of cache) if (now - v.at > 10 * MIN) cache.delete(k)
  }
  return value
}

// Each feed has a second host serving the same API, used when the first one hiccups.
const MIRRORS: Array<[string, string]> = [
  ['https://api.binance.com', 'https://data-api.binance.vision'],
  ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com']
]

function mirrorOf(url: string): string {
  for (const [main, alt] of MIRRORS) {
    if (url.startsWith(main)) return alt + url.slice(main.length)
    if (url.startsWith(alt)) return main + url.slice(alt.length)
  }
  return url
}

/** Fetch JSON through the shared cache, with retries and the mirror host. */
export function cachedJson(url: string, ttlMs: number): Promise<any> {
  return cached(`json:${url}`, ttlMs, () => getJson(url))
}

async function getJson(url: string, attempt = 0): Promise<any> {
  let res: Response
  try {
    // Yahoo answers 429 to some browser-like user agents, so keep this one plain.
    res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000)
    })
  } catch (err: any) {
    // Dropped connection, DNS blip or timeout: try the other host, then once more.
    if (attempt < 2) {
      await new Promise(r => setTimeout(r, 300 * (attempt + 1)))
      return getJson(mirrorOf(url), attempt + 1)
    }
    const why = err?.cause?.code ?? err?.cause?.message ?? err?.name ?? 'network error'
    throw new Error(`Could not reach ${new URL(url).host} (${why}). Check your internet connection.`)
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 2) {
    await new Promise(r => setTimeout(r, 300 * (attempt + 1)))
    return getJson(mirrorOf(url), attempt + 1)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`${res.status} from ${new URL(url).host}: ${body.trim().slice(0, 200)}`)
  }
  return res.json()
}

// ============================== Binance (crypto) ==============================

const BINANCE = 'https://api.binance.com'
const BINANCE_TF: Record<Timeframe, string> = {
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '2h': '2h', '4h': '4h',
  '1D': '1d', '1W': '1w', '1M': '1M'
}

interface BinanceSymbol {
  symbol: string
  base: string
  quote: string
  pricePrecision: number
  volumePrecision: number
}

function stepPrecision(step: string | undefined, fallback: number): number {
  if (!step) return fallback
  const n = Number(step)
  if (!(n > 0)) return fallback
  return Math.max(0, Math.min(10, Math.round(-Math.log10(n))))
}

function binanceSymbols(): Promise<BinanceSymbol[]> {
  return cached('binance:exchangeInfo', 6 * HOUR, async () => {
    const info = await getJson(`${BINANCE}/api/v3/exchangeInfo?permissions=SPOT`)
    return (info.symbols as any[])
      .filter(s => s.status === 'TRADING')
      .map(s => {
        const price = s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER')
        const lot = s.filters?.find((f: any) => f.filterType === 'LOT_SIZE')
        return {
          symbol: s.symbol as string,
          base: s.baseAsset as string,
          quote: s.quoteAsset as string,
          pricePrecision: stepPrecision(price?.tickSize, 2),
          volumePrecision: stepPrecision(lot?.stepSize, 2)
        }
      })
  })
}

function binanceMeta(s: BinanceSymbol): SymbolMeta {
  return {
    source: 'binance',
    ticker: s.symbol,
    name: `${s.base} / ${s.quote}`,
    exchange: 'Binance',
    type: 'Crypto',
    pricePrecision: s.pricePrecision,
    volumePrecision: Math.min(s.volumePrecision, 4)
  }
}

const QUOTE_RANK = ['USDT', 'USDC', 'USD', 'GBP', 'EUR', 'BTC', 'ETH']

async function binanceSearch(q: string): Promise<SymbolMeta[]> {
  const needle = q.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!needle) return []
  const all = await binanceSymbols()
  const scored: Array<{ s: BinanceSymbol; score: number }> = []
  for (const s of all) {
    let score = -1
    if (s.symbol === needle) score = 0
    else if (s.base === needle) score = 1
    else if (s.symbol.startsWith(needle)) score = 2
    else if (s.base.startsWith(needle)) score = 3
    else if (s.symbol.includes(needle)) score = 5
    if (score < 0) continue
    const qr = QUOTE_RANK.indexOf(s.quote)
    scored.push({ s, score: score * 10 + (qr < 0 ? 9 : qr) })
  }
  scored.sort((a, b) => a.score - b.score || a.s.symbol.length - b.s.symbol.length)
  return scored.slice(0, 12).map(x => binanceMeta(x.s))
}

async function binanceSymbol(ticker: string): Promise<SymbolMeta> {
  const all = await binanceSymbols()
  const s = all.find(x => x.symbol === ticker.toUpperCase())
  if (!s) throw new Error(`Unknown Binance symbol ${ticker}`)
  return binanceMeta(s)
}

async function binanceBars(ticker: string, tf: Timeframe, to: number | null, limit: number): Promise<{ bars: Bar[]; more: boolean }> {
  const n = Math.max(1, Math.min(1000, limit))
  let url = `${BINANCE}/api/v3/klines?symbol=${encodeURIComponent(ticker)}&interval=${BINANCE_TF[tf]}&limit=${n}`
  if (to !== null) url += `&endTime=${to - 1}`
  const ttl = to === null ? 2_000 : 5 * MIN
  const rows: any[] = await cached(`binance:bars:${url}`, ttl, () => getJson(url))
  const bars = rows.map(r => ({
    timestamp: r[0] as number,
    open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5]
  }))
  return { bars, more: bars.length >= n }
}

async function binanceQuotes(tickers: string[]): Promise<Quote[]> {
  if (tickers.length === 0) return []
  const url = `${BINANCE}/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(tickers))}`
  try {
    const rows: any[] = await cached(`binance:q:${url}`, 5_000, () => getJson(url))
    return rows.map(r => ({ key: `binance:${r.symbol}`, price: +r.lastPrice, changePct: +r.priceChangePercent }))
  } catch {
    return tickers.map(t => ({ key: `binance:${t}`, price: null, changePct: null }))
  }
}

// ============================ Yahoo (stocks, FX, indices, futures) ============================

const YAHOO = 'https://query1.finance.yahoo.com'

interface YahooChart {
  meta: any
  bars: Bar[]
}

async function yahooChart(ticker: string, params: string): Promise<YahooChart> {
  const url = `${YAHOO}/v8/finance/chart/${encodeURIComponent(ticker)}?${params}&includePrePost=false`
  const json = await getJson(url)
  const result = json?.chart?.result?.[0]
  if (!result) throw new Error(json?.chart?.error?.description ?? `No data for ${ticker}`)
  const ts: number[] = result.timestamp ?? []
  const q = result.indicators?.quote?.[0] ?? {}
  const bars: Bar[] = []
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i]
    if (o == null || h == null || l == null || c == null) continue
    bars.push({ timestamp: ts[i] * 1000, open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 })
  }
  return { meta: result.meta ?? {}, bars }
}

function mergeInto(prev: Bar, next: Bar): void {
  prev.high = Math.max(prev.high, next.high)
  prev.low = Math.min(prev.low, next.low)
  prev.close = next.close
  prev.volume = Math.max(prev.volume, next.volume)
}

/**
 * Yahoo stamps the still-forming bar with "now" rather than the bar's start,
 * which would make every poll look like a brand new bar. Snap every timestamp
 * to a stable bucket start and merge anything that lands in the same bucket.
 */
function normalise(bars: Bar[], tf: Timeframe, gmtOffsetSec: number): Bar[] {
  const off = gmtOffsetSec * 1000
  const out: Bar[] = []
  let dayKey = NaN
  let dayStart = 0
  for (const b of bars) {
    const local = b.timestamp + off
    let ts: number
    if (tf === '1D' || tf === '1W' || tf === '1M') {
      // Yahoo gives one UTC offset for the whole series, so bars stamped at local
      // midnight land an hour early across a clock change. Nudge past that.
      const d = new Date(local + 2 * HOUR)
      if (tf === '1D') ts = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
      else if (tf === '1M') ts = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
      else {
        const dow = (d.getUTCDay() + 6) % 7 // Monday = 0
        ts = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow)
      }
    } else {
      const key = Math.floor(local / DAY)
      if (key !== dayKey) {
        dayKey = key
        dayStart = b.timestamp
      }
      const step = TF_MS[tf]
      ts = dayStart + Math.floor((b.timestamp - dayStart) / step) * step
    }
    const last = out[out.length - 1]
    if (last && ts <= last.timestamp) mergeInto(last, b)
    else out.push({ ...b, timestamp: ts })
  }
  return out
}

/** Build 2h / 4h bars from hourly ones, chunked from each session's first bar. */
function aggregate(hourly: Bar[], n: number, gmtOffsetSec: number): Bar[] {
  const off = gmtOffsetSec * 1000
  const out: Bar[] = []
  let dayKey = NaN
  let count = 0
  for (const b of hourly) {
    const key = Math.floor((b.timestamp + off) / DAY)
    if (key !== dayKey) {
      dayKey = key
      count = 0
    }
    if (count % n === 0) out.push({ ...b })
    else {
      const cur = out[out.length - 1]
      cur.high = Math.max(cur.high, b.high)
      cur.low = Math.min(cur.low, b.low)
      cur.close = b.close
      cur.volume += b.volume
    }
    count++
  }
  return out
}

const YAHOO_NATIVE: Record<Timeframe, string> = {
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '60m', '2h': '60m', '4h': '60m',
  '1D': '1d', '1W': '1wk', '1M': '1mo'
}
// How far back Yahoo serves each interval.
const YAHOO_FULL_RANGE: Record<Timeframe, string> = {
  '1m': '7d', '5m': '60d', '15m': '60d', '30m': '60d', '1h': '730d', '2h': '730d', '4h': '730d',
  '1D': 'max', '1W': 'max', '1M': 'max'
}
const YAHOO_TAIL_RANGE: Record<Timeframe, string> = {
  '1m': '1d', '5m': '1d', '15m': '1d', '30m': '5d', '1h': '5d', '2h': '5d', '4h': '5d',
  '1D': '5d', '1W': '1mo', '1M': '3mo'
}

async function yahooSeries(ticker: string, tf: Timeframe, tail: boolean): Promise<YahooChart> {
  const interval = YAHOO_NATIVE[tf]
  const load = async (): Promise<YahooChart> => {
    let chart: YahooChart
    if (!tail && tf === '1m') {
      // 1m data only comes in 7-day windows, reaching about 30 days back.
      const now = Math.floor(Date.now() / 1000)
      const week = 7 * 86400
      const windows = [3, 2, 1, 0].map(i =>
        yahooChart(ticker, `interval=1m&period1=${now - (i + 1) * week + 60}&period2=${now - i * week}`).catch(() => null)
      )
      const parts = (await Promise.all(windows)).filter((p): p is YahooChart => p !== null)
      if (parts.length === 0) throw new Error(`No 1m data for ${ticker}`)
      const seen = new Set<number>()
      const bars = parts.flatMap(p => p.bars).filter(b => !seen.has(b.timestamp) && seen.add(b.timestamp))
      bars.sort((a, b) => a.timestamp - b.timestamp)
      chart = { meta: parts[parts.length - 1].meta, bars }
    } else if (!tail && YAHOO_FULL_RANGE[tf] === 'max') {
      chart = await yahooChart(ticker, `interval=${interval}&period1=0&period2=9999999999`)
    } else {
      const range = tail ? YAHOO_TAIL_RANGE[tf] : YAHOO_FULL_RANGE[tf]
      chart = await yahooChart(ticker, `interval=${interval}&range=${range}`)
    }
    const offset = chart.meta.gmtoffset ?? 0
    let bars = normalise(chart.bars, tf === '2h' || tf === '4h' ? '1h' : tf, offset)
    if (tf === '2h') bars = aggregate(bars, 2, offset)
    if (tf === '4h') bars = aggregate(bars, 4, offset)
    return { meta: chart.meta, bars }
  }
  return cached(`yahoo:${ticker}:${tf}:${tail ? 'tail' : 'full'}`, tail ? 4_000 : 60_000, load)
}

async function yahooBars(ticker: string, tf: Timeframe, to: number | null, limit: number, tail: boolean): Promise<{ bars: Bar[]; more: boolean }> {
  const { bars } = await yahooSeries(ticker, tf, tail)
  const end = to === null ? bars.length : lowerBound(bars, to)
  const start = Math.max(0, end - limit)
  return { bars: bars.slice(start, end), more: !tail && start > 0 }
}

function lowerBound(bars: Bar[], ts: number): number {
  let lo = 0
  let hi = bars.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (bars[mid].timestamp < ts) lo = mid + 1
    else hi = mid
  }
  return lo
}

const YAHOO_TYPES: Record<string, string> = {
  EQUITY: 'Stock', ETF: 'ETF', INDEX: 'Index', CURRENCY: 'FX', CRYPTOCURRENCY: 'Crypto',
  FUTURE: 'Futures', MUTUALFUND: 'Fund', OPTION: 'Option'
}

function hintPrecision(hint: unknown, type: string): number {
  const n = typeof hint === 'number' ? hint : type === 'FX' ? 4 : 2
  return Math.max(0, Math.min(8, n))
}

async function yahooSearch(q: string): Promise<SymbolMeta[]> {
  const url = `${YAHOO}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&listsCount=0`
  const json = await cached(`yahoo:search:${q.toLowerCase()}`, 10 * MIN, () => getJson(url))
  return ((json?.quotes ?? []) as any[])
    .filter(r => typeof r.symbol === 'string' && r.quoteType && r.quoteType !== 'OPTION')
    .map(r => {
      const type = YAHOO_TYPES[r.quoteType] ?? r.quoteType
      return {
        source: 'yahoo' as const,
        ticker: r.symbol,
        name: r.longname ?? r.shortname ?? r.symbol,
        exchange: r.exchDisp ?? r.exchange ?? '',
        type,
        pricePrecision: type === 'FX' ? 4 : 2,
        volumePrecision: 0
      }
    })
}

async function yahooSymbol(ticker: string): Promise<SymbolMeta> {
  const { meta } = await yahooSeries(ticker, '1D', true)
  const type = YAHOO_TYPES[meta.instrumentType] ?? meta.instrumentType ?? ''
  return {
    source: 'yahoo',
    ticker: meta.symbol ?? ticker,
    name: meta.longName ?? meta.shortName ?? ticker,
    exchange: meta.fullExchangeName ?? meta.exchangeName ?? '',
    type,
    pricePrecision: hintPrecision(meta.priceHint, type),
    volumePrecision: 0
  }
}

async function yahooQuote(ticker: string): Promise<Quote> {
  const key = `yahoo:${ticker}`
  try {
    const { meta } = await yahooSeries(ticker, '1D', true)
    const price: number | undefined = meta.regularMarketPrice
    const prev: number | undefined = meta.previousClose ?? meta.chartPreviousClose
    // chartPreviousClose is the close before the 5-day window, so prefer the bars.
    const { bars } = await yahooSeries(ticker, '1D', true)
    const prevBar = bars.length >= 2 ? bars[bars.length - 2].close : prev
    const base = prevBar ?? prev
    return {
      key,
      price: price ?? null,
      changePct: price != null && base ? ((price - base) / base) * 100 : null
    }
  } catch {
    return { key, price: null, changePct: null }
  }
}

// ================================== facade ==================================

export function isTimeframe(v: unknown): v is Timeframe {
  return typeof v === 'string' && (TIMEFRAMES as readonly string[]).includes(v)
}

export async function search(q: string): Promise<SymbolMeta[]> {
  const [crypto, other] = await Promise.all([
    binanceSearch(q).catch(() => [] as SymbolMeta[]),
    yahooSearch(q).catch(() => [] as SymbolMeta[])
  ])
  // Interleave lightly: best few of each first so neither feed buries the other.
  return [...other.slice(0, 6), ...crypto.slice(0, 6), ...other.slice(6), ...crypto.slice(6)]
}

export function symbolInfo(source: string, ticker: string): Promise<SymbolMeta> {
  return source === 'binance' ? binanceSymbol(ticker) : yahooSymbol(ticker)
}

export function bars(source: string, ticker: string, tf: Timeframe, to: number | null, limit: number, tail: boolean) {
  return source === 'binance' ? binanceBars(ticker, tf, to, limit) : yahooBars(ticker, tf, to, limit, tail)
}

export async function quotes(keys: string[]): Promise<Quote[]> {
  const binance: string[] = []
  const yahoo: string[] = []
  for (const k of keys) {
    const i = k.indexOf(':')
    if (i < 0) continue
    ;(k.slice(0, i) === 'binance' ? binance : yahoo).push(k.slice(i + 1))
  }
  const [a, b] = await Promise.all([binanceQuotes(binance), Promise.all(yahoo.map(yahooQuote))])
  return [...a, ...b]
}
