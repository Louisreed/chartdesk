// Client-side store for market context: derivatives, sentiment, order book,
// liquidations, calendar and cross-market prices. Each feed refreshes itself while
// it has users and tells listeners when new data lands.
import { api, type Bar, type Sym, type Timeframe } from './api'

export interface Point {
  t: number
  v: number
}

export interface Derivatives {
  funding: Point[]
  openInterest: Point[]
  longShare: Point[]
  takerRatio: Point[]
  markPrice: number | null
  nextFundingTime: number | null
  liveFunding: number | null
}

export interface FearGreed {
  points: Point[]
  value: number | null
  label: string | null
}

export interface Depth {
  bids: Array<[number, number]>
  asks: Array<[number, number]>
  at: number
}

export interface Liquidation {
  t: number
  price: number
  usd: number
  side: 'long' | 'short'
}

export interface CalendarEvent {
  title: string
  country: string
  t: number
  impact: 'High' | 'Medium'
  forecast: string
  previous: string
}

export interface MarketRow {
  ticker: string
  name: string
  role: string
  price: number | null
  changePct: number | null
  /** correlation of daily returns with the active symbol over the last 30 days */
  corr: number | null
}

export const MARKETS: Array<{ ticker: string; name: string; role: string }> = [
  { ticker: '^GSPC', name: 'S&P 500', role: 'US stocks' },
  { ticker: '^IXIC', name: 'Nasdaq', role: 'Tech stocks' },
  { ticker: 'DX-Y.NYB', name: 'US dollar index', role: 'the dollar' },
  { ticker: '^TNX', name: 'US 10-year yield', role: 'interest rates' },
  { ticker: 'GC=F', name: 'Gold', role: 'gold' },
  { ticker: 'CL=F', name: 'Crude oil', role: 'oil' },
  { ticker: '^VIX', name: 'VIX fear gauge', role: 'stock market fear' }
]

type Listener = () => void

const MIN = 60_000

export function isCrypto(sym: Sym | null): boolean {
  return sym?.source === 'binance'
}

/** Base coin of a Binance pair, used for futures and OKX lookups. */
export function baseOf(sym: Sym): string {
  const name = sym.name.split('/')[0]?.trim()
  if (name && /^[A-Z0-9]+$/.test(name)) return name
  return sym.ticker.replace(/(USDT|USDC|FDUSD|BUSD|USD|EUR|GBP|BTC|ETH)$/, '')
}

/** Currencies whose news moves this symbol. USD always matters. */
export function currenciesFor(sym: Sym): string[] {
  const out = new Set(['USD'])
  const t = sym.ticker.toUpperCase()
  const fx = /^([A-Z]{3})([A-Z]{3})=X$/.exec(t)
  if (fx) {
    out.add(fx[1])
    out.add(fx[2])
  }
  const byIndex: Record<string, string> = { '^FTSE': 'GBP', '^GDAXI': 'EUR', '^FCHI': 'EUR', '^STOXX50E': 'EUR', '^N225': 'JPY', '^HSI': 'CNY' }
  if (byIndex[t]) out.add(byIndex[t])
  if (t.endsWith('.L')) out.add('GBP')
  if (/(EUR)$/.test(t) && sym.source === 'binance') out.add('EUR')
  if (/(GBP)$/.test(t) && sym.source === 'binance') out.add('GBP')
  return [...out]
}

function correlation(a: number[], b: number[]): number | null {
  const n = Math.min(a.length, b.length)
  if (n < 10) return null
  const x = a.slice(-n)
  const y = b.slice(-n)
  const mx = x.reduce((s, v) => s + v, 0) / n
  const my = y.reduce((s, v) => s + v, 0) / n
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my)
    sxx += (x[i] - mx) ** 2
    syy += (y[i] - my) ** 2
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null
}

/** Daily returns keyed by UTC day, so markets with different trading days line up. */
function dailyReturns(bars: Bar[]): Map<number, number> {
  const out = new Map<number, number>()
  for (let i = 1; i < bars.length; i++) {
    const day = Math.floor(bars[i].timestamp / 86_400_000)
    out.set(day, Math.log(bars[i].close / bars[i - 1].close))
  }
  return out
}

export class MarketContext {
  sym: Sym | null = null
  tf: Timeframe = '1D'

  derivs: Derivatives | null = null
  fearGreed: FearGreed | null = null
  depth: Depth | null = null
  liquidations: Liquidation[] = []
  calendar: CalendarEvent[] = []
  markets: MarketRow[] = []

  /** feeds that something on screen is currently using */
  private wanted = new Set<'derivs' | 'depth' | 'liquidations'>()
  private listeners = new Set<Listener>()
  private timers: Array<ReturnType<typeof setInterval>> = []
  private liqSocket: WebSocket | null = null
  private generation = 0

  on(fn: Listener): void {
    this.listeners.add(fn)
  }

  private emit(): void {
    for (const fn of this.listeners) fn()
  }

  want(feed: 'derivs' | 'depth' | 'liquidations', on: boolean): void {
    const had = this.wanted.has(feed)
    if (on) this.wanted.add(feed)
    else this.wanted.delete(feed)
    if (on && !had) {
      if (feed === 'derivs') void this.loadDerivs()
      if (feed === 'depth') void this.loadDepth()
      if (feed === 'liquidations') this.startLiquidations()
    }
    if (!on && had && feed === 'liquidations') this.stopLiquidations()
  }

  /** Point the store at a symbol and timeframe. Clears anything symbol-specific. */
  setSymbol(sym: Sym, tf: Timeframe): void {
    const symbolChanged = !this.sym || this.sym.source !== sym.source || this.sym.ticker !== sym.ticker
    this.sym = sym
    this.tf = tf
    this.generation++
    if (symbolChanged) {
      this.derivs = null
      this.depth = null
      this.liquidations = []
      this.stopLiquidations()
      if (this.wanted.has('liquidations')) this.startLiquidations()
      void this.loadMarkets()
    } else {
      this.derivs = null
    }
    if (this.wanted.has('derivs')) void this.loadDerivs()
    if (this.wanted.has('depth')) void this.loadDepth()
    this.emit()
  }

  start(): void {
    void this.loadFearGreed()
    void this.loadCalendar()
    const every = (ms: number, fn: () => void) => this.timers.push(setInterval(() => {
      if (!document.hidden) fn()
    }, ms))
    every(MIN, () => void this.loadDerivs())
    every(5_000, () => void this.loadDepth())
    every(30 * MIN, () => void this.loadFearGreed())
    every(30 * MIN, () => void this.loadCalendar())
    every(2 * MIN, () => void this.loadMarkets())
  }

  // ------------------------------ loaders ------------------------------

  private async loadDerivs(): Promise<void> {
    const sym = this.sym
    if (!sym || !isCrypto(sym) || !this.wanted.has('derivs')) return
    const token = this.generation
    try {
      const d = await api<Derivatives>(`/api/derivatives?ticker=${encodeURIComponent(sym.ticker)}&tf=${this.tf}`)
      if (token !== this.generation) return
      this.derivs = d
      this.emit()
    } catch { /* next round */ }
  }

  private async loadDepth(): Promise<void> {
    const sym = this.sym
    if (!sym || !isCrypto(sym) || !this.wanted.has('depth')) return
    const token = this.generation
    try {
      const d = await api<Depth>(`/api/depth?ticker=${encodeURIComponent(sym.ticker)}`)
      if (token !== this.generation) return
      this.depth = d
      this.emit()
    } catch { /* next round */ }
  }

  private async loadFearGreed(): Promise<void> {
    try {
      this.fearGreed = await api<FearGreed>('/api/fear-greed')
      this.emit()
    } catch { /* next round */ }
  }

  private async loadCalendar(): Promise<void> {
    try {
      this.calendar = await api<CalendarEvent[]>('/api/calendar')
      this.emit()
    } catch { /* next round */ }
  }

  private async loadMarkets(): Promise<void> {
    const sym = this.sym
    if (!sym) return
    const token = this.generation
    const fetchDaily = (source: string, ticker: string) =>
      api<{ bars: Bar[] }>(`/api/bars?source=${source}&ticker=${encodeURIComponent(ticker)}&tf=1D&limit=60`).then(r => r.bars).catch(() => [] as Bar[])
    const [mine, ...others] = await Promise.all([
      fetchDaily(sym.source, sym.ticker),
      ...MARKETS.map(m => fetchDaily('yahoo', m.ticker))
    ])
    if (token !== this.generation && this.sym !== sym) return
    const myReturns = dailyReturns(mine)
    this.markets = MARKETS.map((m, i) => {
      const bars = others[i]
      const last = bars[bars.length - 1]
      const prev = bars[bars.length - 2]
      const theirs = dailyReturns(bars)
      const a: number[] = []
      const b: number[] = []
      for (const [day, r] of [...theirs].slice(-30)) {
        const mineR = myReturns.get(day)
        if (mineR !== undefined) {
          a.push(mineR)
          b.push(r)
        }
      }
      const same = m.ticker === sym.ticker
      return {
        ...m,
        price: last?.close ?? null,
        changePct: last && prev ? ((last.close - prev.close) / prev.close) * 100 : null,
        corr: same ? null : correlation(a, b)
      }
    })
    this.emit()
  }

  // --------------------------- liquidations ---------------------------

  private startLiquidations(): void {
    const sym = this.sym
    if (!sym || !isCrypto(sym) || this.liqSocket) return
    const token = this.generation
    const base = baseOf(sym)
    api<Liquidation[]>(`/api/liquidations?base=${encodeURIComponent(base)}`)
      .then(list => {
        if (token !== this.generation) return
        this.liquidations = mergeLiqs(list, this.liquidations)
        this.emit()
      })
      .catch(() => { /* live stream still works */ })

    // Binance streams the largest liquidation per symbol each second.
    const futures = `${base}USDT`.toLowerCase()
    let closed = false
    const connect = () => {
      const socket = new WebSocket(`wss://fstream.binance.com/ws/${futures}@forceOrder`)
      this.liqSocket = socket
      socket.onmessage = event => {
        const o = JSON.parse(event.data as string)?.o
        if (!o) return
        const price = +o.ap || +o.p
        const usd = price * +o.z
        if (!(usd > 0)) return
        // A forced SELL closes a long; a forced BUY closes a short.
        this.liquidations = mergeLiqs(this.liquidations, [{ t: +o.T, price, usd, side: o.S === 'SELL' ? 'long' : 'short' }])
        this.emit()
      }
      socket.onclose = () => {
        if (!closed && this.liqSocket === socket) setTimeout(() => this.liqSocket === socket && connect(), 5000)
      }
      socket.onerror = () => socket.close()
    }
    connect()
    this.stopLiquidationsFn = () => {
      closed = true
      this.liqSocket?.close()
      this.liqSocket = null
    }
  }

  private stopLiquidationsFn: (() => void) | null = null

  private stopLiquidations(): void {
    this.stopLiquidationsFn?.()
    this.stopLiquidationsFn = null
    this.liqSocket = null
  }

  // ------------------------------ queries ------------------------------

  /** Value in force at time t: the latest point at or before it. */
  static at(points: Point[] | undefined, t: number): number | null {
    if (!points || points.length === 0 || t < points[0].t) return null
    let lo = 0
    let hi = points.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (points[mid].t <= t) lo = mid
      else hi = mid - 1
    }
    return points[lo].v
  }

  eventsFor(sym: Sym): CalendarEvent[] {
    const wanted = new Set(currenciesFor(sym))
    return this.calendar.filter(e => wanted.has(e.country))
  }
}

function mergeLiqs(a: Liquidation[], b: Liquidation[]): Liquidation[] {
  const seen = new Set<string>()
  const out: Liquidation[] = []
  for (const l of [...a, ...b]) {
    const key = `${l.t}:${l.side}:${l.price}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(l)
  }
  out.sort((x, y) => x.t - y.t)
  // Keep memory bounded: a few days of the biggest stream is plenty.
  return out.length > 20000 ? out.slice(-20000) : out
}
