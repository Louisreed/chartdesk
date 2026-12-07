import type { DataLoader, KLineData, Period, SymbolInfo } from 'klinecharts'
import { api, type Bar, type Timeframe } from './api'

export const PERIODS: Record<Timeframe, Period> = {
  '1m': { type: 'minute', span: 1 },
  '5m': { type: 'minute', span: 5 },
  '15m': { type: 'minute', span: 15 },
  '30m': { type: 'minute', span: 30 },
  '1h': { type: 'hour', span: 1 },
  '2h': { type: 'hour', span: 2 },
  '4h': { type: 'hour', span: 4 },
  '1D': { type: 'day', span: 1 },
  '1W': { type: 'week', span: 1 },
  '1M': { type: 'month', span: 1 }
}

export function timeframeOf(period: Period): Timeframe {
  for (const [tf, p] of Object.entries(PERIODS)) {
    if (p.type === period.type && p.span === period.span) return tf as Timeframe
  }
  return '1D'
}

const BINANCE_INTERVAL: Record<Timeframe, string> = {
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '2h': '2h', '4h': '4h',
  '1D': '1d', '1W': '1w', '1M': '1M'
}

interface BarsResponse {
  bars: Bar[]
  more: boolean
}

export interface FeedHooks {
  /** Oldest timestamp any saved drawing needs, so history is loaded far enough back. */
  earliestNeeded: () => number | null
  onLoading: () => void
  onLoaded: (barCount: number) => void
  onError: (message: string) => void
  onTick: (bar: Bar) => void
  /** The live stream dropped and came back; the chart should refetch to fill the gap. */
  onGap: () => void
}

const PAGE = 1000
const MAX_BACKFILL_PAGES = 8
const POLL_MS = 10_000

function fetchBars(symbol: SymbolInfo, tf: Timeframe, to: number | null, limit: number, tail = false): Promise<BarsResponse> {
  const q = new URLSearchParams({ source: String(symbol.source), ticker: symbol.ticker, tf, limit: String(limit) })
  if (to !== null) q.set('to', String(to))
  if (tail) q.set('tail', '1')
  return api<BarsResponse>(`/api/bars?${q}`)
}

export function createDataLoader(hooks: FeedHooks): DataLoader {
  let generation = 0
  let stopLive: (() => void) | null = null

  return {
    getBars: async ({ type, timestamp, symbol, period, callback }) => {
      const tf = timeframeOf(period)
      if (type === 'backward') {
        callback([], false)
        return
      }
      if (type === 'init') {
        const token = ++generation
        hooks.onLoading()
        try {
          let { bars, more } = await fetchBars(symbol, tf, null, PAGE)
          const need = hooks.earliestNeeded()
          for (let page = 0; need !== null && more && bars.length > 0 && bars[0].timestamp > need && page < MAX_BACKFILL_PAGES; page++) {
            const older = await fetchBars(symbol, tf, bars[0].timestamp, PAGE)
            if (older.bars.length === 0) {
              more = false
              break
            }
            bars = older.bars.concat(bars)
            more = older.more
          }
          if (token !== generation) return
          callback(bars as KLineData[], { forward: more, backward: false })
          if (bars.length === 0) hooks.onError('No data for this symbol and timeframe')
          else hooks.onLoaded(bars.length)
        } catch (err) {
          if (token !== generation) return
          callback([], false)
          hooks.onError(err instanceof Error ? err.message : String(err))
        }
        return
      }
      // 'forward' means the chart scrolled to its left edge and wants older bars.
      const token = generation
      try {
        const { bars, more } = timestamp === null ? { bars: [], more: false } : await fetchBars(symbol, tf, timestamp, PAGE)
        if (token !== generation) return
        callback(bars as KLineData[], { forward: more && bars.length > 0, backward: false })
      } catch {
        if (token !== generation) return
        callback([], { forward: false, backward: false })
      }
    },

    subscribeBar: ({ symbol, period, callback }) => {
      stopLive?.()
      const tf = timeframeOf(period)
      const emit = (bar: Bar) => {
        callback(bar as KLineData)
        hooks.onTick(bar)
      }
      stopLive = symbol.source === 'binance'
        ? streamBinance(symbol.ticker, tf, emit, hooks.onGap)
        : pollBars(symbol, tf, emit)
    },

    unsubscribeBar: () => {
      stopLive?.()
      stopLive = null
    }
  }
}

function streamBinance(ticker: string, tf: Timeframe, emit: (bar: Bar) => void, onGap: () => void): () => void {
  let closed = false
  let socket: WebSocket | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  let everOpened = false

  const connect = () => {
    socket = new WebSocket(`wss://stream.binance.com:9443/ws/${ticker.toLowerCase()}@kline_${BINANCE_INTERVAL[tf]}`)
    socket.onopen = () => {
      attempts = 0
      if (everOpened) {
        // Reconnected after a drop: let the chart reload so no bars are missing.
        onGap()
        return
      }
      everOpened = true
    }
    socket.onmessage = event => {
      const k = JSON.parse(event.data as string)?.k
      if (!k) return
      emit({ timestamp: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v })
    }
    socket.onclose = () => {
      if (closed) return
      attempts++
      retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5)))
    }
    socket.onerror = () => socket?.close()
  }
  connect()

  return () => {
    closed = true
    clearTimeout(retry)
    socket?.close()
  }
}

function pollBars(symbol: SymbolInfo, tf: Timeframe, emit: (bar: Bar) => void): () => void {
  let stopped = false
  let lastTs = 0
  const tick = async () => {
    if (stopped || document.hidden) return
    try {
      const { bars } = await fetchBars(symbol, tf, null, 500, true)
      if (stopped) return
      // The first poll only establishes where we are; later polls replay anything newer.
      const from = lastTs === 0 ? bars.length - 1 : bars.findIndex(b => b.timestamp >= lastTs)
      if (from < 0) return
      for (const bar of bars.slice(from)) emit(bar)
      lastTs = bars[bars.length - 1]?.timestamp ?? lastTs
    } catch { /* transient; try again next tick */ }
  }
  const timer = setInterval(tick, POLL_MS)
  const onVisible = () => { if (!document.hidden) void tick() }
  document.addEventListener('visibilitychange', onVisible)
  void tick()
  return () => {
    stopped = true
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
