export type Source = 'binance' | 'yahoo'

export interface Sym {
  source: Source
  ticker: string
  name: string
  exchange: string
  type: string
  pricePrecision: number
  volumePrecision: number
}

export interface Bar {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface Quote {
  key: string
  price: number | null
  changePct: number | null
}

export const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'] as const
export type Timeframe = (typeof TIMEFRAMES)[number]

export const symKey = (s: Pick<Sym, 'source' | 'ticker'>): string => `${s.source}:${s.ticker}`

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init)
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`
    try {
      const body = await res.json()
      if (body?.error) message = body.error
    } catch { /* keep status text */ }
    throw new Error(message)
  }
  return res.json() as Promise<T>
}

export function putJson<T>(path: string, body: unknown, keepalive = false): Promise<T> {
  return api<T>(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive
  })
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  return (...args: A) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}
