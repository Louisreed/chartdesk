// Market context feeds: derivatives positioning, sentiment, order book, liquidations
// and the economic calendar. All public, keyless endpoints.
import { cachedJson, type Timeframe } from './providers'

const MIN = 60_000

// ------------------------------ derivatives ------------------------------

const FAPI = 'https://fapi.binance.com'

// Binance only keeps these positioning stats at these intervals, for about 30 days.
const STAT_PERIOD: Record<Timeframe, string> = {
  '1m': '5m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '2h': '2h', '4h': '4h',
  '1D': '1d', '1W': '1d', '1M': '1d'
}

export interface Point {
  t: number
  v: number
}

export interface Derivatives {
  /** funding rate per 8h interval, as a fraction (0.0001 = 0.01%) */
  funding: Point[]
  /** open interest in quote currency (USD for USDT pairs) */
  openInterest: Point[]
  /** share of accounts that are net long, 0..1 */
  longShare: Point[]
  /** taker buy volume / taker sell volume */
  takerRatio: Point[]
  markPrice: number | null
  nextFundingTime: number | null
  /** funding rate of the current (not yet settled) interval */
  liveFunding: number | null
}

const settle = <T>(p: Promise<T>, fallback: T): Promise<T> => p.catch(() => fallback)

export async function derivatives(ticker: string, tf: Timeframe): Promise<Derivatives> {
  const symbol = encodeURIComponent(ticker.toUpperCase())
  const period = STAT_PERIOD[tf]
  const stat = (path: string) => `${FAPI}/futures/data/${path}?symbol=${symbol}&period=${period}&limit=500`
  const [funding, oi, ls, taker, premium] = await Promise.all([
    settle(cachedJson(`${FAPI}/fapi/v1/fundingRate?symbol=${symbol}&limit=1000`, 10 * MIN), [] as any[]),
    settle(cachedJson(stat('openInterestHist'), MIN), [] as any[]),
    settle(cachedJson(stat('globalLongShortAccountRatio'), MIN), [] as any[]),
    settle(cachedJson(stat('takerlongshortRatio'), MIN), [] as any[]),
    settle(cachedJson(`${FAPI}/fapi/v1/premiumIndex?symbol=${symbol}`, 15_000), null as any)
  ])
  const list = (rows: unknown) => (Array.isArray(rows) ? rows : [])
  return {
    funding: list(funding).map(r => ({ t: +r.fundingTime, v: +r.fundingRate })),
    openInterest: list(oi).map(r => ({ t: +r.timestamp, v: +r.sumOpenInterestValue })),
    longShare: list(ls).map(r => ({ t: +r.timestamp, v: +r.longAccount })),
    takerRatio: list(taker).map(r => ({ t: +r.timestamp, v: +r.buySellRatio })),
    markPrice: premium?.markPrice ? +premium.markPrice : null,
    nextFundingTime: premium?.nextFundingTime ? +premium.nextFundingTime : null,
    liveFunding: premium?.lastFundingRate ? +premium.lastFundingRate : null
  }
}

// ------------------------------- sentiment -------------------------------

export interface FearGreed {
  points: Point[]
  value: number | null
  label: string | null
}

export async function fearGreed(): Promise<FearGreed> {
  const json = await cachedJson('https://api.alternative.me/fng/?limit=0', 30 * MIN)
  const rows: any[] = Array.isArray(json?.data) ? json.data : []
  const points = rows.map(r => ({ t: +r.timestamp * 1000, v: +r.value })).sort((a, b) => a.t - b.t)
  return { points, value: rows[0] ? +rows[0].value : null, label: rows[0]?.value_classification ?? null }
}

// ------------------------------- order book -------------------------------

export interface Depth {
  bids: Array<[number, number]>
  asks: Array<[number, number]>
  at: number
}

export async function depth(ticker: string): Promise<Depth> {
  const url = `https://api.binance.com/api/v3/depth?symbol=${encodeURIComponent(ticker.toUpperCase())}&limit=5000`
  const json = await cachedJson(url, 3_000)
  const side = (rows: any[]): Array<[number, number]> => (rows ?? []).map(r => [+r[0], +r[1]])
  return { bids: side(json.bids), asks: side(json.asks), at: Date.now() }
}

// ------------------------------ liquidations ------------------------------

export interface Liquidation {
  t: number
  price: number
  /** size in quote currency */
  usd: number
  /** which bets were forced shut */
  side: 'long' | 'short'
}

/** Recent history from OKX. Binance only streams liquidations live, so the browser adds those. */
export async function liquidations(base: string): Promise<Liquidation[]> {
  const uly = `${base.toUpperCase()}-USDT`
  const url = `https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&uly=${encodeURIComponent(uly)}&state=filled&limit=100`
  const [json, inst] = await Promise.all([
    cachedJson(url, 30_000),
    cachedJson(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&uly=${encodeURIComponent(uly)}`, 6 * 60 * MIN).catch(() => null)
  ])
  // OKX sizes swaps in contracts; the contract value converts them to coins.
  const ctVal = Number(inst?.data?.[0]?.ctVal) || 1
  const out: Liquidation[] = []
  for (const group of json?.data ?? []) {
    for (const d of group.details ?? []) {
      const price = +d.bkPx
      const usd = +d.sz * ctVal * price
      if (!(price > 0) || !(usd > 0)) continue
      out.push({ t: +d.ts, price, usd, side: d.posSide === 'short' ? 'short' : 'long' })
    }
  }
  return out.sort((a, b) => a.t - b.t)
}

// --------------------------- economic calendar ---------------------------

export interface CalendarEvent {
  title: string
  country: string
  t: number
  impact: 'High' | 'Medium' | 'Low' | 'Holiday'
  forecast: string
  previous: string
}

export async function calendar(): Promise<CalendarEvent[]> {
  const rows: any[] = await cachedJson('https://nfs.faireconomy.media/ff_calendar_thisweek.json', 60 * MIN)
  return (Array.isArray(rows) ? rows : [])
    .map(r => ({
      title: String(r.title ?? ''),
      country: String(r.country ?? ''),
      t: Date.parse(r.date),
      impact: r.impact,
      forecast: String(r.forecast ?? ''),
      previous: String(r.previous ?? '')
    }))
    .filter(e => Number.isFinite(e.t) && (e.impact === 'High' || e.impact === 'Medium'))
    .sort((a, b) => a.t - b.t)
}
