// Price alerts while the app is open: crossing your own lines, reaching the outlook's
// next stop or its "wrong if" level, and the outlook changing its mind.
import type { LadderRow, Outlook } from './structure'

export interface AlertSettings {
  /** alert on every one of your lines, not just the ones with a bell */
  allLines: boolean
  outlook: boolean
  sound: boolean
}

export interface AlertEntry {
  at: number
  title: string
  body: string
}

const COOLDOWN_MS = 10 * 60_000

export class Alerts {
  log: AlertEntry[] = []
  private prevPrice: number | null = null
  private prevBias: string | null = null
  private prevTarget: number | null = null
  private prevInvalidation: number | null = null
  private cooldown = new Map<string, number>()
  private audio: AudioContext | null = null

  constructor(
    private settings: () => AlertSettings,
    private bellIds: () => Set<string>,
    private onFire: (entry: AlertEntry) => void
  ) {}

  /** Forget the previous price, so switching symbol never looks like a cross. */
  reset(): void {
    this.prevPrice = null
    this.prevBias = null
    this.prevTarget = null
    this.prevInvalidation = null
  }

  check(ticker: string, o: Outlook, format: (n: number) => string): void {
    const price = o.price
    const prev = this.prevPrice
    const s = this.settings()
    if (prev !== null && prev !== price) {
      const crossed = (level: number) => (prev < level && price >= level) || (prev > level && price <= level)
      const bells = this.bellIds()
      for (const row of o.ladder) {
        if (row.source !== 'yours' || !row.drawingId) continue
        if (!s.allLines && !bells.has(row.drawingId)) continue
        if (crossed(row.price)) this.fire(`line:${row.drawingId}`, `${ticker} crossed your line`, `${describe(row)} at ${format(row.price)}. Price is now ${format(price)}, moving ${price > prev ? 'up' : 'down'}.`)
      }
      if (s.outlook && this.prevTarget !== null && crossed(this.prevTarget)) {
        this.fire(`target:${Math.round(this.prevTarget)}`, `${ticker} reached the next stop`, `Price hit ${format(this.prevTarget)}, the level the outlook pointed to. Watch for a pause or a bounce here.`)
      }
      if (s.outlook && this.prevInvalidation !== null && crossed(this.prevInvalidation)) {
        this.fire(`invalid:${Math.round(this.prevInvalidation)}`, `${ticker} broke the "wrong if" level`, `Price passed ${format(this.prevInvalidation)}, so the outlook's last direction no longer holds.`)
      }
    }
    if (s.outlook && this.prevBias !== null && o.biasLabel !== this.prevBias) {
      const word = (b: string) => (b === 'Bullish' ? 'rising' : b === 'Bearish' ? 'falling' : 'sideways')
      this.fire(`bias:${o.biasLabel}`, `${ticker} outlook changed`, `It now reads ${word(o.biasLabel)} (was ${word(this.prevBias)}).`)
    }
    this.prevPrice = price
    this.prevBias = o.biasLabel
    this.prevTarget = o.target?.price ?? null
    this.prevInvalidation = o.invalidation?.price ?? null
  }

  async test(): Promise<void> {
    await this.permission()
    this.fire(`test:${Date.now()}`, 'Chartdesk alerts are on', 'You will see alerts like this while Chartdesk is open in a tab.')
  }

  async permission(): Promise<NotificationPermission | 'unsupported'> {
    if (!('Notification' in window)) return 'unsupported'
    if (Notification.permission === 'default') return Notification.requestPermission()
    return Notification.permission
  }

  private fire(key: string, title: string, body: string): void {
    const now = Date.now()
    if ((this.cooldown.get(key) ?? 0) > now) return
    this.cooldown.set(key, now + COOLDOWN_MS)
    const entry = { at: now, title, body }
    this.log.unshift(entry)
    this.log = this.log.slice(0, 50)
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body, tag: key })
      } catch { /* some browsers only allow notifications from a service worker */ }
    }
    if (this.settings().sound) this.beep()
    this.onFire(entry)
  }

  private beep(): void {
    try {
      this.audio ??= new AudioContext()
      const a = this.audio
      const osc = a.createOscillator()
      const gain = a.createGain()
      osc.frequency.value = 880
      gain.gain.setValueAtTime(0.0001, a.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.15, a.currentTime + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.35)
      osc.connect(gain).connect(a.destination)
      osc.start()
      osc.stop(a.currentTime + 0.4)
    } catch { /* no audio available */ }
  }
}

function describe(row: LadderRow): string {
  return row.label.replace(/^Your /, 'Your ')
}
