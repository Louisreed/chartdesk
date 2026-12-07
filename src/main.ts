import { init } from 'klinecharts'
import type { CandleType, Chart, DeepPartial, Styles } from 'klinecharts'
import { api, debounce, putJson, symKey, TIMEFRAMES, type Bar, type Quote, type Sym, type Timeframe } from './api'
import { createDataLoader, PERIODS } from './datafeed'
import { DrawingManager, type Drawing, type IndexEntry } from './drawings'
import { OutlookView } from './outlook'
import { isCrypto, MarketContext } from './context'
import { bindContext, CONTEXT_INDICATORS, refreshContextIndicators, registerContextIndicators } from './indicators'
import { backtest, readFrames, TF_MS, type FrameRead, type LiveTally, type TrackRecord } from './forecast'
import type { Model } from './learn/model'
import { Alerts, type AlertSettings } from './alerts'
import { crowdSection, eventsSection, framesBanner, framesSection, recordSection, renderMarkets, upcoming, wallsFrom, type LearningInfo } from './insights'
import {
  DEFAULT_PROPS, DOWN, GROUPS, icon, registerCustomOverlays, TOOL_BY_ID, TOOLS, UP, withAlpha,
  type DrawingProps, type Tool
} from './overlays'

// ================================ state ================================

type Scale = 'normal' | 'logarithm' | 'percentage'

interface IndicatorState {
  name: string
  params?: number[]
}

interface AppState {
  symbol: Sym
  tf: Timeframe
  chartType: CandleType
  theme: 'dark' | 'light'
  scale: Scale
  indicators: IndicatorState[]
  watchlist: Sym[]
  magnet: boolean
  stay: boolean
  toolDefaults: Record<string, Partial<DrawingProps>>
  lastTool: Record<string, string>
  sideOpen: boolean
  sideTab: 'watchlist' | 'drawings' | 'outlook' | 'markets'
  outlook: boolean
  alerts: AlertSettings
}

const sym = (source: Sym['source'], ticker: string, name: string, exchange: string, type: string, pricePrecision = 2): Sym =>
  ({ source, ticker, name, exchange, type, pricePrecision, volumePrecision: source === 'binance' ? 3 : 0 })

const DEFAULT_STATE: AppState = {
  symbol: sym('binance', 'BTCUSDT', 'BTC / USDT', 'Binance', 'Crypto'),
  tf: '1D',
  chartType: 'candle_solid',
  theme: 'dark',
  scale: 'normal',
  indicators: [{ name: 'VOL' }],
  watchlist: [
    sym('binance', 'BTCUSDT', 'BTC / USDT', 'Binance', 'Crypto'),
    sym('binance', 'ETHUSDT', 'ETH / USDT', 'Binance', 'Crypto'),
    sym('binance', 'SOLUSDT', 'SOL / USDT', 'Binance', 'Crypto'),
    sym('yahoo', '^GSPC', 'S&P 500', 'SNP', 'Index'),
    sym('yahoo', '^FTSE', 'FTSE 100', 'FTSE', 'Index'),
    sym('yahoo', 'AAPL', 'Apple Inc.', 'NASDAQ', 'Stock'),
    sym('yahoo', 'NVDA', 'NVIDIA Corporation', 'NASDAQ', 'Stock'),
    sym('yahoo', 'GBPUSD=X', 'GBP / USD', 'FX', 'FX', 4),
    sym('yahoo', 'GC=F', 'Gold futures', 'COMEX', 'Futures')
  ],
  magnet: false,
  stay: false,
  toolDefaults: {},
  lastTool: {},
  sideOpen: true,
  sideTab: 'watchlist',
  outlook: true,
  alerts: { allLines: false, outlook: true, sound: true }
}

let state: AppState = structuredClone(DEFAULT_STATE)
let chart: Chart
let drawings: DrawingManager
let outlook: OutlookView
const market = new MarketContext()
let alerts: Alerts
let frames: FrameRead[] | null = null
let testRecord: TrackRecord | null = null
let liveRec: LiveTally | null = null
let learning: LearningInfo | null = null
let cancelBacktest: (() => void) | null = null
let needsRender = false
let index: IndexEntry[] = []
let lastPrice: number | null = null
const quotes = new Map<string, Quote>()

const saveState = debounce(() => {
  putJson('/api/state', state).catch(() => { /* settings are best effort */ })
}, 400)

// ================================ helpers ================================

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

type Child = Node | string | null | undefined | false

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = String(v)
    else if (k === 'html') el.innerHTML = String(v)
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener)
    else if (v === true) el.setAttribute(k, '')
    else el.setAttribute(k, String(v))
  }
  for (const c of children) if (c) el.append(c)
  return el
}

const ICONS = {
  cursor: `<path d="M5 3l10 6.5-4.6 1.1L8 15.5z"/>`,
  magnet: `<path d="M5 3v7a5 5 0 0010 0V3h-3v7a2 2 0 01-4 0V3z"/><path d="M5 6h3M12 6h3"/>`,
  pin: `<rect x="5" y="9" width="10" height="7" rx="1.2"/><path d="M7 9V7a3 3 0 016 0v2"/>`,
  unlock: `<rect x="5" y="9" width="10" height="7" rx="1.2"/><path d="M7 9V7a3 3 0 015.6-1.5"/>`,
  eye: `<path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5z"/><circle cx="10" cy="10" r="2.2"/>`,
  eyeOff: `<path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5z"/><path d="M4 16L16 4"/>`,
  trash: `<path d="M4 6h12M8 6V4h4v2M6 6l.8 10h6.4L14 6"/>`,
  undo: `<path d="M7 5L3 9l4 4M3 9h9a4 4 0 010 8h-2"/>`,
  redo: `<path d="M13 5l4 4-4 4M17 9H8a4 4 0 000 8h2"/>`,
  camera: `<rect x="3" y="6" width="14" height="10" rx="1.5"/><circle cx="10" cy="11" r="2.5"/><path d="M7 6l1-2h4l1 2"/>`,
  theme: `<circle cx="10" cy="10" r="6.5"/><path d="M10 3.5v13a6.5 6.5 0 000-13z" fill="currentColor"/>`,
  menu: `<path d="M4 6h12M4 10h12M4 14h12"/>`,
  panel: `<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="M12.5 4v12"/>`,
  clone: `<rect x="7" y="7" width="9" height="9" rx="1.2"/><path d="M4 13V5a1 1 0 011-1h8"/>`,
  close: `<path d="M5 5l10 10M15 5L5 15"/>`,
  text: `<path d="M5 5h10M10 5v11M8 16h4"/>`,
  bell: `<path d="M5.5 13.5V9a4.5 4.5 0 019 0v4.5l1.5 1.5h-12z"/><path d="M8.5 17a1.6 1.6 0 003 0"/>`
}

const PALETTE = ['#f5a524', '#e5534b', '#2fbf8f', '#3ba7c4', '#5b8def', '#a371f7', '#d264b6', '#dfe4ee', '#6b7486']

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

function formatPrice(value: number, precision: number): string {
  return value.toLocaleString('en-GB', { minimumFractionDigits: precision, maximumFractionDigits: precision })
}

function quotePrecision(price: number): number {
  const a = Math.abs(price)
  return a >= 100 ? 2 : a >= 1 ? 4 : 6
}

// ------------------------------ popover ------------------------------

let popoverCleanup: (() => void) | null = null

function closePopover(): void {
  $('popover').hidden = true
  $('popover').replaceChildren()
  popoverCleanup?.()
  popoverCleanup = null
}

function openPopover(at: HTMLElement | { x: number; y: number }, content: Node[], place: 'below' | 'right' = 'below'): void {
  closePopover()
  const pop = $('popover')
  pop.replaceChildren(...content)
  pop.hidden = false
  let x: number
  let y: number
  if (at instanceof HTMLElement) {
    const r = at.getBoundingClientRect()
    x = place === 'right' ? r.right + 6 : r.left
    y = place === 'right' ? r.top : r.bottom + 6
  } else {
    x = at.x
    y = at.y
  }
  const box = pop.getBoundingClientRect()
  pop.style.left = `${Math.max(6, Math.min(x, window.innerWidth - box.width - 6))}px`
  pop.style.top = `${Math.max(6, Math.min(y, window.innerHeight - box.height - 6))}px`
  const onDown = (e: MouseEvent) => {
    if (!pop.contains(e.target as Node)) closePopover()
  }
  // Defer so the click that opened it does not immediately close it.
  setTimeout(() => document.addEventListener('mousedown', onDown, true), 0)
  popoverCleanup = () => document.removeEventListener('mousedown', onDown, true)
}

function menuItem(label: string, onClick: () => void, opts: { iconBody?: string; key?: string; danger?: boolean; on?: boolean } = {}): HTMLElement {
  return h('button', {
    class: `menu-item${opts.danger ? ' danger' : ''}${opts.on ? ' on' : ''}`,
    onclick: () => {
      closePopover()
      onClick()
    }
  },
  opts.iconBody ? h('span', { html: icon(opts.iconBody) }).firstElementChild : null,
  h('span', {}, label),
  opts.key ? h('span', { class: 'key' }, opts.key) : null)
}

const menuSep = () => h('div', { class: 'menu-sep' })

// ------------------------------- modal -------------------------------

let modalClose: (() => void) | null = null

function closeModal(): void {
  const fn = modalClose
  modalClose = null
  $('modal').hidden = true
  $('modal').replaceChildren()
  fn?.()
}

function openModal(dialog: HTMLElement, onClose?: () => void): void {
  closeModal()
  closePopover()
  modalClose = onClose ?? null
  const modal = $('modal')
  modal.replaceChildren(dialog)
  modal.hidden = false
}

function askText(current: string, title: string): Promise<string | null> {
  return new Promise(resolve => {
    let result: string | null = null
    const area = h('textarea', { placeholder: 'Type your note. Enter saves, Shift+Enter adds a line.' })
    area.value = current
    const save = () => {
      result = area.value.trimEnd()
      closeModal()
    }
    area.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        save()
      }
    })
    openModal(
      h('div', { class: 'dialog' },
        h('h2', {}, title),
        h('div', { class: 'body' }, area),
        h('div', { class: 'foot' },
          h('button', { class: 'btn outline', onclick: () => closeModal() }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: save }, 'Save'))),
      () => resolve(result)
    )
    area.focus()
    area.select()
  })
}

function confirmDialog(title: string, message: string, action: string): Promise<boolean> {
  return new Promise(resolve => {
    let ok = false
    const yes = h('button', {
      class: 'btn primary',
      onclick: () => {
        ok = true
        closeModal()
      }
    }, action)
    openModal(
      h('div', { class: 'dialog' },
        h('h2', {}, title),
        h('div', { class: 'body' }, message),
        h('div', { class: 'foot' }, h('button', { class: 'btn outline', onclick: () => closeModal() }, 'Cancel'), yes)),
      () => resolve(ok)
    )
    yes.focus()
  })
}

// ============================== chart styling ==============================

function chartStyles(): DeepPartial<Styles> {
  const dark = state.theme === 'dark'
  const grid = dark ? '#191e27' : '#eef0f4'
  const line = dark ? '#252b36' : '#dde1e8'
  const text = dark ? '#8891a3' : '#6b7486'
  const accent = dark ? '#f5a524' : '#c97a00'
  const flat = '#8891a3'
  return {
    grid: { horizontal: { color: grid }, vertical: { color: grid } },
    candle: {
      type: state.chartType,
      bar: {
        upColor: UP, downColor: DOWN, noChangeColor: flat,
        upBorderColor: UP, downBorderColor: DOWN, noChangeBorderColor: flat,
        upWickColor: UP, downWickColor: DOWN, noChangeWickColor: flat
      },
      area: {
        lineColor: accent,
        lineSize: 2,
        backgroundColor: [{ offset: 0, color: withAlpha(accent, 0.02) }, { offset: 1, color: withAlpha(accent, 0.22) }]
      },
      priceMark: {
        high: { color: text },
        low: { color: text },
        last: { upColor: UP, downColor: DOWN, noChangeColor: flat }
      },
      tooltip: { title: { color: text }, legend: { color: text } }
    },
    indicator: {
      bars: [{ upColor: withAlpha(UP, 0.55), downColor: withAlpha(DOWN, 0.55), noChangeColor: withAlpha(flat, 0.55) }],
      tooltip: { title: { color: text }, legend: { color: text } }
    },
    xAxis: { axisLine: { color: line }, tickLine: { color: line }, tickText: { color: text } },
    yAxis: { axisLine: { color: line }, tickLine: { color: line }, tickText: { color: text } },
    separator: { color: line },
    crosshair: {
      horizontal: { line: { color: text }, text: { backgroundColor: dark ? '#2b3240' : '#4a5263' } },
      vertical: { line: { color: text }, text: { backgroundColor: dark ? '#2b3240' : '#4a5263' } }
    }
  }
}

function applyTheme(): void {
  document.documentElement.dataset.theme = state.theme
  chart.setStyles(state.theme)
  chart.setStyles(chartStyles())
}

// =============================== indicators ===============================

const INDICATORS: Array<{ name: string; label: string; main?: boolean }> = [
  { name: 'MA', label: 'Moving average', main: true },
  { name: 'EMA', label: 'Exponential moving average', main: true },
  { name: 'SMA', label: 'Smoothed moving average', main: true },
  { name: 'BOLL', label: 'Bollinger bands', main: true },
  { name: 'SAR', label: 'Parabolic SAR', main: true },
  { name: 'BBI', label: 'Bull and bear index', main: true },
  { name: 'VOL', label: 'Volume' },
  { name: 'MACD', label: 'MACD' },
  { name: 'RSI', label: 'Relative strength index' },
  { name: 'KDJ', label: 'Stochastic (KDJ)' },
  { name: 'DMI', label: 'Directional movement (ADX)' },
  { name: 'CCI', label: 'Commodity channel index' },
  { name: 'WR', label: 'Williams %R' },
  { name: 'OBV', label: 'On balance volume' },
  { name: 'ROC', label: 'Rate of change' },
  { name: 'MTM', label: 'Momentum' },
  { name: 'TRIX', label: 'TRIX' },
  { name: 'AO', label: 'Awesome oscillator' },
  { name: 'BIAS', label: 'Bias' },
  { name: 'PSY', label: 'Psychological line' },
  { name: 'VR', label: 'Volume ratio' },
  { name: 'EMV', label: 'Ease of movement' },
  { name: 'PVT', label: 'Price volume trend' }
]
const INDICATOR_BY_NAME = new Map<string, { name: string; label: string; main?: boolean; cryptoOnly?: boolean }>([
  ...INDICATORS.map(i => [i.name, i] as const),
  ...CONTEXT_INDICATORS.map(i => [i.name, i] as const)
])
const CONTEXT_BY_NAME = new Map(CONTEXT_INDICATORS.map(i => [i.name, i]))
const MAIN_PANE = 'candle_pane'

function addIndicator(ind: IndicatorState): void {
  const def = INDICATOR_BY_NAME.get(ind.name)
  if (!def) return
  // Futures and sentiment data only exist for crypto; skip them elsewhere.
  if (def.cryptoOnly && !isCrypto(state.symbol)) return
  if (chart.getIndicators({ name: ind.name }).length > 0) return
  const create = { name: ind.name, ...(ind.params?.length ? { calcParams: ind.params } : {}) }
  if (def.main) chart.createIndicator({ ...create, paneId: MAIN_PANE }, true)
  else chart.createIndicator(create)
}

function toggleIndicator(name: string): void {
  const at = state.indicators.findIndex(i => i.name === name)
  if (at >= 0) {
    state.indicators.splice(at, 1)
    chart.removeIndicator({ name })
  } else {
    const ind = { name }
    state.indicators.push(ind)
    addIndicator(ind)
  }
  syncFeeds()
  saveState()
}

/** Tell the context store which feeds the visible layers need. */
function syncFeeds(): void {
  const active = new Set(state.indicators.map(i => i.name))
  const crypto = isCrypto(state.symbol)
  for (const feed of ['derivs', 'depth', 'liquidations'] as const) {
    market.want(feed, crypto && CONTEXT_INDICATORS.some(i => active.has(i.name) && i.feeds.includes(feed)))
  }
  // The outlook's crowd section reads derivatives even without a panel open.
  if (crypto && state.outlook) market.want('derivs', true)
}

/** After a symbol change: drop crypto-only layers on non-crypto symbols and bring them back on crypto. */
function syncContextIndicators(): void {
  for (const def of CONTEXT_INDICATORS) {
    if (!def.cryptoOnly) continue
    const on = state.indicators.some(i => i.name === def.name)
    const shown = chart.getIndicators({ name: def.name }).length > 0
    if (shown && (!on || !isCrypto(state.symbol))) chart.removeIndicator({ name: def.name })
    if (on && isCrypto(state.symbol) && !shown) addIndicator({ name: def.name })
  }
  syncFeeds()
}

function setIndicatorParams(name: string, raw: string): void {
  const ind = state.indicators.find(i => i.name === name)
  const params = raw.split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n) && n > 0)
  if (!ind || params.length === 0) return
  ind.params = params
  chart.overrideIndicator({ name, calcParams: params })
  saveState()
}

function showIndicatorMenu(): void {
  const build = (): Node[] => {
    const nodes: Node[] = []
    const section = (title: string, main: boolean) => {
      nodes.push(h('div', { class: 'menu-head' }, title))
      for (const def of INDICATORS.filter(i => !!i.main === main)) {
        const active = state.indicators.find(i => i.name === def.name)
        const row = h('div', { class: `menu-item${active ? ' on' : ''}` },
          h('span', { class: 'check' }, active ? '✓' : ''),
          h('span', {}, `${def.label}`),
          h('span', { class: 'muted' }, def.name === def.label ? '' : def.name))
        row.addEventListener('click', e => {
          if ((e.target as HTMLElement).tagName === 'INPUT') return
          toggleIndicator(def.name)
          $('popover').replaceChildren(...build())
        })
        if (active) {
          const current = (chart.getIndicators({ name: def.name })[0]?.calcParams ?? []) as number[]
          if (current.length > 0) {
            const input = h('input', { type: 'text', title: 'Lengths, comma separated. Press Enter to apply.' })
            input.value = current.join(', ')
            input.addEventListener('keydown', e => {
              if (e.key === 'Enter') {
                setIndicatorParams(def.name, input.value)
                input.blur()
              }
              e.stopPropagation()
            })
            input.addEventListener('change', () => setIndicatorParams(def.name, input.value))
            row.append(input)
          }
        }
        nodes.push(row)
      }
    }
    section('On the price chart', true)
    section('In a panel below', false)
    nodes.push(h('div', { class: 'menu-head' }, 'Market context'))
    const crypto = isCrypto(state.symbol)
    for (const def of CONTEXT_INDICATORS) {
      const active = state.indicators.some(i => i.name === def.name)
      const off = def.cryptoOnly && !crypto
      const row = h('div', { class: `menu-item${active ? ' on' : ''}${off ? ' disabled' : ''}`, title: off ? 'Only available for crypto pairs' : '' },
        h('span', { class: 'check' }, active ? '✓' : ''),
        h('span', {}, def.label),
        h('span', { class: 'muted' }, def.cryptoOnly ? (off ? 'crypto only' : 'crypto') : def.main ? 'on chart' : ''))
      row.addEventListener('click', () => {
        if (off) return
        toggleIndicator(def.name)
        $('popover').replaceChildren(...build())
      })
      nodes.push(row)
    }
    return nodes
  }
  openPopover($('indicators-btn'), build())
}

// ================================ top bar ================================

const CHART_TYPES: Array<{ type: CandleType; label: string; body: string }> = [
  { type: 'candle_solid', label: 'Candles', body: `<path d="M6 3v14M14 3v14"/><rect x="4" y="6" width="4" height="7" fill="currentColor"/><rect x="12" y="8" width="4" height="6" fill="currentColor"/>` },
  { type: 'candle_stroke', label: 'Hollow candles', body: `<path d="M6 3v3M6 13v4M14 3v5M14 14v3"/><rect x="4" y="6" width="4" height="7"/><rect x="12" y="8" width="4" height="6"/>` },
  { type: 'ohlc', label: 'Bars', body: `<path d="M6 3v14M3 7h3M6 13h3M14 4v13M11 9h3M14 12h3"/>` },
  { type: 'area', label: 'Line', body: `<path d="M3 14l4-5 4 3 6-7"/>` }
]

function renderTopbar(): void {
  $('symbol-ticker').textContent = state.symbol.ticker
  $('symbol-name').textContent = [state.symbol.name, state.symbol.exchange].filter(Boolean).join(' · ')

  $('timeframes').replaceChildren(...TIMEFRAMES.map(tf =>
    h('button', { class: tf === state.tf ? 'on' : '', onclick: () => setTimeframe(tf) }, tf)))

  $('chart-types').replaceChildren(...CHART_TYPES.map(t =>
    h('button', {
      class: t.type === state.chartType ? 'on' : '',
      title: t.label,
      html: icon(t.body),
      onclick: () => {
        state.chartType = t.type
        chart.setStyles({ candle: { type: t.type } })
        saveState()
        renderTopbar()
      }
    })))

  const scales: Array<[Scale, string, string]> = [['normal', 'Auto', 'Linear price scale'], ['logarithm', 'Log', 'Logarithmic price scale'], ['percentage', '%', 'Percent change scale']]
  $('scales').replaceChildren(...scales.map(([value, label, title]) =>
    h('button', {
      class: value === state.scale ? 'on' : '',
      title,
      onclick: () => {
        state.scale = value
        chart.overrideYAxis({ paneId: MAIN_PANE, name: value })
        saveState()
        renderTopbar()
      }
    }, label)))

  $<HTMLButtonElement>('undo-btn').disabled = !drawings.canUndo
  $<HTMLButtonElement>('redo-btn').disabled = !drawings.canRedo
}

function setTimeframe(tf: Timeframe): void {
  if (tf === state.tf) return
  state.tf = tf
  needsRender = true
  dataReady = false
  alerts.reset()
  testRecord = null
  liveRec = null
  market.setSymbol(state.symbol, tf)
  saveState()
  renderTopbar()
  chart.setPeriod(PERIODS[tf])
}

async function openSymbol(next: Sym): Promise<void> {
  state.symbol = next
  lastPrice = null
  needsRender = true
  dataReady = false
  testRecord = null
  liveRec = null
  frames = null
  alerts?.reset()
  market.setSymbol(next, state.tf)
  syncContextIndicators()
  void loadFrames()
  saveState()
  renderTopbar()
  renderWatchlist()
  showNotice('Loading…', true)
  const [meta] = await Promise.all([
    api<Sym>(`/api/symbol?source=${next.source}&ticker=${encodeURIComponent(next.ticker)}`).catch(() => next),
    drawings.load(next)
  ])
  if (state.symbol !== next) return
  // Keep the object identity (the drawing manager compares by it) but refresh the details.
  next.pricePrecision = meta.pricePrecision
  next.volumePrecision = meta.volumePrecision
  if (meta.name) next.name = meta.name
  if (meta.exchange) next.exchange = meta.exchange
  renderTopbar()
  chart.setSymbol({
    ticker: next.ticker,
    pricePrecision: next.pricePrecision,
    volumePrecision: next.volumePrecision,
    source: next.source
  })
}

// ------------------------------ notices ------------------------------

function showNotice(message: string, quiet = false, retry?: () => void): void {
  const el = $('notice')
  el.className = quiet ? 'quiet' : ''
  el.replaceChildren(h('div', {}, message))
  if (retry) el.append(h('button', { class: 'btn outline', onclick: retry }, 'Try again'))
  el.hidden = false
}

const hideNotice = () => { $('notice').hidden = true }

// ============================== symbol search ==============================

function openSearch(mode: 'open' | 'watch', initial = ''): void {
  let results: Sym[] = []
  let cursor = 0
  let requestId = 0
  const input = h('input', { class: 'search', placeholder: 'Search a symbol: BTC, AAPL, EURUSD, gold, FTSE…', spellcheck: 'false', autocomplete: 'off' })
  const list = h('div', { class: 'results' })

  const pick = (s: Sym) => {
    closeModal()
    if (mode === 'watch') {
      if (!state.watchlist.some(w => symKey(w) === symKey(s))) {
        state.watchlist.push(s)
        saveState()
        renderWatchlist()
        void refreshQuotes()
      }
    } else {
      // Reuse the watchlist entry when there is one so both stay in step.
      void openSymbol(state.watchlist.find(w => symKey(w) === symKey(s)) ?? s)
    }
  }

  const render = (hint?: string) => {
    if (results.length === 0) {
      list.replaceChildren(h('div', { class: 'empty' }, hint ?? 'Crypto pairs come from Binance; stocks, indices, FX and futures come from Yahoo Finance.'))
      return
    }
    list.replaceChildren(...results.map((s, i) =>
      h('div', { class: `row${i === cursor ? ' on' : ''}`, onclick: () => pick(s) },
        h('div', { class: 'main' },
          h('div', { class: 'title' }, s.ticker),
          h('div', { class: 'sub' }, s.name)),
        h('span', { class: 'tag' }, s.type),
        h('span', { class: 'tag' }, s.exchange))))
    list.querySelector('.row.on')?.scrollIntoView({ block: 'nearest' })
  }

  const search = debounce(async (q: string) => {
    const id = ++requestId
    if (!q.trim()) {
      results = []
      render()
      return
    }
    try {
      const found = await api<Sym[]>(`/api/search?q=${encodeURIComponent(q.trim())}`)
      if (id !== requestId) return
      results = found
      cursor = 0
      render(`Nothing found for "${q.trim()}".`)
    } catch (err) {
      if (id !== requestId) return
      results = []
      render(`Search failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, 180)

  input.addEventListener('input', () => search(input.value))
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (results.length) {
        cursor = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
        render()
      }
    } else if (e.key === 'Enter' && results[cursor]) {
      pick(results[cursor])
    }
  })

  openModal(h('div', { class: 'dialog' },
    h('h2', {}, mode === 'watch' ? 'Add to watchlist' : 'Open symbol'),
    h('div', { class: 'body' }, input),
    list))
  input.value = initial
  render()
  input.focus()
  if (initial) search(initial)
}

// ================================ watchlist ================================

function renderWatchlist(): void {
  const body = $('tab-watchlist')
  const rows = state.watchlist.map(s => {
    const key = symKey(s)
    const q = quotes.get(key)
    const drawn = index.find(e => e.key === key)?.count ?? 0
    const num = h('div', { class: 'num' })
    if (q?.price != null) {
      num.append(h('div', {}, formatPrice(q.price, quotePrecision(q.price))))
      if (q.changePct != null) {
        num.append(h('div', { class: `chg ${q.changePct >= 0 ? 'up' : 'down'}` }, `${q.changePct >= 0 ? '+' : ''}${q.changePct.toFixed(2)}%`))
      }
    }
    return h('div', { class: `row${key === symKey(state.symbol) ? ' on' : ''}`, onclick: () => void openSymbol(s) },
      h('div', { class: 'main' },
        h('div', { class: 'title' }, s.ticker),
        h('div', { class: 'sub' }, drawn ? `${s.name} · ${drawn} drawing${drawn === 1 ? '' : 's'}` : s.name)),
      num,
      h('div', { class: 'actions' },
        h('button', {
          class: 'icon-btn',
          title: 'Remove from watchlist',
          html: icon(ICONS.close),
          onclick: (e: Event) => {
            e.stopPropagation()
            state.watchlist = state.watchlist.filter(w => w !== s)
            saveState()
            renderWatchlist()
          }
        })))
  })
  body.replaceChildren(
    h('div', { class: 'section-head' }, h('span', {}, 'Symbols'), h('button', { onclick: () => openSearch('watch') }, '+ Add')),
    ...(rows.length ? rows : [h('div', { class: 'empty' }, 'Your watchlist is empty.')]))
}

async function refreshQuotes(): Promise<void> {
  if (document.hidden || state.watchlist.length === 0) return
  try {
    const keys = state.watchlist.map(symKey).join(',')
    const list = await api<Quote[]>(`/api/quotes?keys=${encodeURIComponent(keys)}`)
    for (const q of list) quotes.set(q.key, q)
    renderWatchlist()
  } catch { /* quotes are decorative; try again next round */ }
}

// ============================== drawings panel ==============================

function describe(d: Drawing): { title: string; sub: string } {
  const tool = TOOL_BY_ID.get(d.tool)!
  const first = d.points[0]
  const bits: string[] = []
  if (typeof first?.value === 'number') bits.push(formatPrice(first.value, state.symbol.pricePrecision))
  if (typeof first?.timestamp === 'number' && d.tool !== 'hline') {
    bits.push(new Date(first.timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))
  }
  const text = d.text?.split('\n')[0]
  return { title: text ? `${tool.label}: ${text}` : tool.label, sub: bits.join(' · ') }
}

function goToDrawing(d: Drawing): void {
  const ts = d.points.find(p => typeof p.timestamp === 'number')?.timestamp
  if (typeof ts === 'number' && d.tool !== 'hline') chart.scrollToTimestamp(ts + 0, 200)
  drawings.select(d.id)
}

function renderDrawingsPanel(): void {
  const body = $('tab-drawings')
  const list = [...drawings.list].reverse()
  $('drawings-badge').textContent = String(drawings.list.length)

  const rows = list.map(d => {
    const tool = TOOL_BY_ID.get(d.tool)!
    const { title, sub } = describe(d)
    const act = (title: string, body: string, on: boolean, fn: () => void) => h('button', {
      class: `icon-btn${on ? ' on' : ''}`, title, html: icon(body),
      onclick: (e: Event) => {
        e.stopPropagation()
        fn()
      }
    })
    return h('div', { class: `row${d.id === drawings.selectedId ? ' on' : ''}${d.visible ? '' : ' dim'}`, onclick: () => goToDrawing(d) },
      h('span', { class: 'tool-ico', style: `color:${tool.selfStyled ? 'var(--muted)' : d.props.color}`, html: icon(tool.icon) }),
      h('div', { class: 'main' }, h('div', { class: 'title' }, title), h('div', { class: 'sub' }, sub)),
      h('div', { class: `actions${d.lock || !d.visible ? ' pinned' : ''}` },
        act(d.visible ? 'Hide' : 'Show', d.visible ? ICONS.eye : ICONS.eyeOff, !d.visible, () => drawings.update(d.id, { visible: !d.visible })),
        act(d.lock ? 'Unlock' : 'Lock', d.lock ? ICONS.pin : ICONS.unlock, d.lock, () => drawings.update(d.id, { lock: !d.lock })),
        act('Delete', ICONS.trash, false, () => drawings.remove(d.id))))
  })

  const others = index.filter(e => e.key !== symKey(state.symbol))
  const otherRows = others.map(e => {
    const ticker = e.symbol?.ticker ?? e.key.split(':').slice(1).join(':')
    return h('div', {
      class: 'row',
      onclick: () => {
        if (e.symbol) void openSymbol(state.watchlist.find(w => symKey(w) === e.key) ?? e.symbol)
      }
    },
    h('div', { class: 'main' }, h('div', { class: 'title' }, ticker), h('div', { class: 'sub' }, e.symbol?.name ?? e.key)),
    h('div', { class: 'num' }, String(e.count)))
  })

  body.replaceChildren(
    h('div', { class: 'section-head' },
      h('span', {}, `${state.symbol.ticker} · ${drawings.list.length}`),
      drawings.list.length ? h('button', { onclick: () => void removeAllDrawings() }, 'Remove all') : null),
    ...(rows.length ? rows : [h('div', { class: 'empty' }, drawings.loadError
      ? `Could not load drawings: ${drawings.loadError}`
      : 'No drawings on this symbol yet. Pick a tool on the left and click on the chart. There is no limit.')]),
    ...(otherRows.length ? [h('div', { class: 'section-head' }, h('span', {}, 'Other symbols with drawings')), ...otherRows] : []))
}

function renderCounts(): void {
  const here = drawings.list.length
  const elsewhere = index.filter(e => e.key !== symKey(state.symbol)).reduce((n, e) => n + e.count, 0)
  const symbols = new Set(index.map(e => e.key))
  if (here > 0) symbols.add(symKey(state.symbol))
  const total = here + elsewhere
  $('count-status').innerHTML =
    `<b>${here}</b> drawing${here === 1 ? '' : 's'} on ${state.symbol.ticker} · <b>${total}</b> in total across ${symbols.size} symbol${symbols.size === 1 ? '' : 's'} · no limit`
}

async function removeAllDrawings(): Promise<void> {
  const n = drawings.list.length
  if (n === 0) return
  const ok = await confirmDialog('Remove all drawings?', `This removes all ${n} drawings on ${state.symbol.ticker}. You can undo it with ⌘Z while this symbol stays open.`, `Remove ${n}`)
  if (ok) drawings.removeAll()
}

function setSideTab(tab: AppState['sideTab']): void {
  state.sideTab = tab
  for (const b of document.querySelectorAll<HTMLElement>('#side .tab')) b.classList.toggle('on', b.dataset.tab === tab)
  for (const name of ['watchlist', 'drawings', 'outlook', 'markets']) $(`tab-${name}`).hidden = tab !== name
  if (tab === 'markets') paintMarkets()
  saveState()
}

// ================================ tool rail ================================

function defaultsFor(toolId: string): DrawingProps {
  return { ...DEFAULT_PROPS, ...state.toolDefaults[toolId] }
}

function renderTools(): void {
  const rail = $('tools')
  const active = drawings.activeTool
  const railBtn = (title: string, body: string, on: boolean, fn: () => void) =>
    h('div', { class: 'tool-group' }, h('button', { class: `icon-btn${on ? ' on' : ''}`, title, html: icon(body), onclick: fn }))

  const groups = GROUPS.map(g => {
    const tools = TOOLS.filter(t => t.group === g.id)
    const current = tools.find(t => t.id === active) ?? TOOL_BY_ID.get(state.lastTool[g.id] ?? '') ?? tools[0]
    const title = (t: Tool) => t.hotkey ? `${t.label} (⌥${t.hotkey})` : t.label
    const wrap = h('div', { class: 'tool-group' },
      h('button', {
        class: `icon-btn${current.id === active ? ' on' : ''}`,
        title: title(current),
        html: icon(current.icon),
        onclick: () => pickTool(current.id)
      }))
    if (tools.length > 1) {
      const openMenu = (e: Event) => {
        e.preventDefault()
        e.stopPropagation()
        openPopover(wrap, [
          h('div', { class: 'menu-head' }, g.label),
          ...tools.map(t => menuItem(t.label, () => pickTool(t.id), { iconBody: t.icon, key: t.hotkey ? `⌥${t.hotkey}` : undefined, on: t.id === current.id }))
        ], 'right')
      }
      wrap.append(h('button', { class: 'caret', title: `More ${g.label.toLowerCase()}`, onclick: openMenu }, '▸'))
      wrap.addEventListener('contextmenu', openMenu)
    }
    return wrap
  })

  rail.replaceChildren(
    railBtn('Pointer (Esc)', ICONS.cursor, !active, () => drawings.cancelTool()),
    h('div', { class: 'rail-sep' }),
    ...groups,
    h('div', { class: 'rail-sep' }),
    railBtn('Magnet: snap to candle prices', ICONS.magnet, state.magnet, () => {
      state.magnet = !state.magnet
      drawings.setMagnet(state.magnet)
      saveState()
      renderTools()
    }),
    railBtn('Keep the tool active after each drawing', ICONS.pin, state.stay, () => {
      state.stay = !state.stay
      drawings.stayInTool = state.stay
      saveState()
      renderTools()
    }),
    railBtn(drawings.hiddenAll ? 'Show all drawings' : 'Hide all drawings', drawings.hiddenAll ? ICONS.eyeOff : ICONS.eye, drawings.hiddenAll, () => {
      drawings.setHiddenAll(!drawings.hiddenAll)
      renderTools()
    }),
    railBtn('Remove all drawings on this symbol', ICONS.trash, false, () => void removeAllDrawings()))
  $('stage').classList.toggle('drawing', !!active)
}

function pickTool(toolId: string): void {
  const tool = TOOL_BY_ID.get(toolId)
  if (!tool) return
  state.lastTool[tool.group] = toolId
  saveState()
  if (drawings.hiddenAll) drawings.setHiddenAll(false)
  drawings.startTool(toolId)
  renderTools()
}

// ============================ floating style bar ============================

function renderFloatBar(d: Drawing | null): void {
  const bar = $('float-bar')
  if (!d) {
    bar.hidden = true
    bar.replaceChildren()
    return
  }
  const tool = TOOL_BY_ID.get(d.tool)!
  const setProps = (props: Partial<DrawingProps>) => {
    state.toolDefaults[d.tool] = { ...state.toolDefaults[d.tool], ...props }
    saveState()
    drawings.update(d.id, { props })
  }
  const select = (title: string, options: Array<[string, string]>, value: string, fn: (v: string) => void) => {
    const el = h('select', { title, onchange: () => fn(el.value) }, ...options.map(([v, label]) => h('option', { value: v }, label)))
    el.value = value
    return el
  }
  const btn = (title: string, body: string, on: boolean, fn: () => void) =>
    h('button', { class: `icon-btn${on ? ' on' : ''}`, title, html: icon(body), onclick: fn })

  const parts: Child[] = [h('span', { class: 'name' }, tool.label)]
  if (!tool.selfStyled) {
    const custom = h('input', { type: 'color', class: 'swatch-custom', title: 'Custom colour' })
    custom.value = d.props.color
    custom.addEventListener('change', () => setProps({ color: custom.value }))
    parts.push(h('div', { class: 'swatches' },
      ...PALETTE.map(c => h('button', {
        class: `swatch${c === d.props.color ? ' on' : ''}`, style: `background:${c}`, title: c,
        onclick: () => setProps({ color: c })
      })),
      custom))
    if (d.tool === 'text') {
      parts.push(select('Text size', [['12', 'Small'], ['14', 'Medium'], ['18', 'Large'], ['24', 'Huge']], String(d.props.textSize), v => setProps({ textSize: Number(v) })))
    } else {
      parts.push(select('Thickness', [['1', '1 px'], ['2', '2 px'], ['3', '3 px'], ['4', '4 px']], String(d.props.size), v => setProps({ size: Number(v) })))
      parts.push(select('Line style', [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']], d.props.dash, v => setProps({ dash: v as DrawingProps['dash'] })))
    }
    if (tool.fillable) {
      parts.push(select('Fill', [['0', 'No fill'], ['0.08', 'Light fill'], ['0.14', 'Medium fill'], ['0.28', 'Strong fill']], String(d.props.fill), v => setProps({ fill: Number(v) })))
    }
  }
  if (tool.textual) parts.push(btn(d.tool === 'text' ? 'Edit text' : 'Add a label', ICONS.text, false, () => void drawings.editText(d.id)))
  if (ALERTABLE.has(d.tool)) parts.push(btn(d.alert ? 'Alert is on: click to turn off' : 'Alert me when price crosses', ICONS.bell, !!d.alert, () => toggleBell(d)))
  parts.push(
    h('div', { class: 'sep' }),
    btn('Duplicate', ICONS.clone, false, () => drawings.clone(d.id)),
    btn(d.lock ? 'Unlock' : 'Lock in place', d.lock ? ICONS.pin : ICONS.unlock, d.lock, () => drawings.update(d.id, { lock: !d.lock })),
    btn('Hide', ICONS.eye, false, () => {
      drawings.update(d.id, { visible: false })
      drawings.select(null)
    }),
    btn('Delete (⌫)', ICONS.trash, false, () => drawings.remove(d.id)))
  bar.replaceChildren(...(parts.filter(Boolean) as Node[]))
  bar.hidden = false
}

// ============================== context menus ==============================

let overlayMenuAt = 0

function showDrawingMenu(d: Drawing, x: number, y: number): void {
  overlayMenuAt = performance.now()
  const tool = TOOL_BY_ID.get(d.tool)!
  openPopover({ x, y }, [
    h('div', { class: 'menu-head' }, tool.label),
    tool.textual ? menuItem(d.tool === 'text' ? 'Edit text' : 'Edit label', () => void drawings.editText(d.id), { iconBody: ICONS.text }) : null as never,
    ALERTABLE.has(d.tool) ? menuItem(d.alert ? 'Stop alerting on this line' : 'Alert me when price crosses', () => toggleBell(d), { iconBody: ICONS.bell, on: !!d.alert }) : null as never,
    menuItem('Duplicate', () => drawings.clone(d.id), { iconBody: ICONS.clone }),
    menuItem(d.lock ? 'Unlock' : 'Lock in place', () => drawings.update(d.id, { lock: !d.lock }), { iconBody: ICONS.pin }),
    menuItem('Hide', () => drawings.update(d.id, { visible: false }), { iconBody: ICONS.eyeOff }),
    menuSep(),
    menuItem('Delete', () => drawings.remove(d.id), { iconBody: ICONS.trash, key: '⌫', danger: true })
  ].filter(Boolean))
}

function showChartMenu(e: MouseEvent): void {
  const stage = $('chart').getBoundingClientRect()
  const x = e.clientX - stage.left
  const y = e.clientY - stage.top
  const pane = chart.getSize(MAIN_PANE, 'main')
  const items: Node[] = []
  if (pane && y >= pane.top && y <= pane.top + pane.height && x <= pane.left + pane.width) {
    const point = chart.convertFromPixel([{ x, y: y - pane.top }], { paneId: MAIN_PANE })
    const value = (Array.isArray(point) ? point[0] : point)?.value
    if (typeof value === 'number' && Number.isFinite(value)) {
      const price = Number(value.toFixed(state.symbol.pricePrecision))
      items.push(menuItem(`Horizontal line at ${formatPrice(price, state.symbol.pricePrecision)}`, () => {
        drawings.add('hline', [{ timestamp: Date.now(), value: price }])
      }, { iconBody: TOOL_BY_ID.get('hline')!.icon }))
      items.push(menuSep())
    }
  }
  items.push(
    menuItem('Jump to latest bar', () => chart.scrollToRealTime(200)),
    menuItem(drawings.hiddenAll ? 'Show all drawings' : 'Hide all drawings', () => {
      drawings.setHiddenAll(!drawings.hiddenAll)
      renderTools()
    }, { iconBody: ICONS.eye }),
    menuItem('Save chart image', saveImage, { iconBody: ICONS.camera }))
  if (drawings.list.length > 0) {
    items.push(menuSep(), menuItem(`Remove all ${drawings.list.length} drawings…`, () => void removeAllDrawings(), { iconBody: ICONS.trash, danger: true }))
  }
  openPopover({ x: e.clientX, y: e.clientY }, items)
}

// ============================ export / import / misc ============================

function download(name: string, href: string): void {
  const a = h('a', { href, download: name })
  document.body.append(a)
  a.click()
  a.remove()
}

function saveImage(): void {
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#0d1016'
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  download(`${state.symbol.ticker}-${state.tf}-${stamp}.png`, chart.getConvertPictureUrl(true, 'png', bg))
}

async function exportAll(): Promise<void> {
  await drawings.flush()
  const data = await api<unknown>('/api/export')
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }))
  download(`chartdesk-export-${new Date().toISOString().slice(0, 10)}.json`, url)
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function importFile(): void {
  const input = h('input', { type: 'file', accept: 'application/json,.json' })
  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      await drawings.flush()
      const result = await api<{ added: number }>('/api/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: await file.text()
      })
      await drawings.load(state.symbol)
      drawings.render()
      setSaveStatus('saved', `Imported ${result.added} drawing${result.added === 1 ? '' : 's'}`)
    } catch (err) {
      setSaveStatus('error', `Import failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  })
  input.click()
}

function showShortcuts(): void {
  const rows: Array<[string, string]> = [
    ['Open a symbol', 'just start typing'],
    ['Cancel tool / deselect', 'Esc'],
    ['Delete selected drawing', '⌫'],
    ['Undo / redo', '⌘Z / ⇧⌘Z'],
    ...TOOLS.filter(t => t.hotkey).map(t => [t.label, `⌥${t.hotkey}`] as [string, string]),
    ['Drawing menu', 'right-click a drawing'],
    ['Edit a note or line label', 'double-click it'],
    ['Zoom', 'scroll or pinch'],
    ['Pan', 'drag']
  ]
  openModal(h('div', { class: 'dialog' },
    h('h2', {}, 'Shortcuts'),
    h('div', { class: 'body' },
      h('table', { class: 'keys' }, ...rows.map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, h('kbd', {}, b)))))),
    h('div', { class: 'foot' }, h('button', { class: 'btn primary', onclick: () => closeModal() }, 'Close'))))
}

function setSaveStatus(status: 'idle' | 'saving' | 'saved' | 'error', detail?: string): void {
  const el = $('save-status')
  el.className = `save-status ${status}`
  el.textContent = detail ?? (status === 'saving' ? 'Saving…' : status === 'saved' ? 'All drawings saved to disk' : status === 'error' ? 'Save problem' : 'Ready')
  el.title = detail ?? ''
}

function updateTitle(): void {
  document.title = lastPrice === null
    ? `${state.symbol.ticker} · Chartdesk`
    : `${state.symbol.ticker} ${formatPrice(lastPrice, state.symbol.pricePrecision)} · Chartdesk`
}

// The outlook follows the market: edits redraw it straight away, ticks at most every 1.5s.
const scheduleOutlook = debounce(() => {
  outlook?.refresh(true)
  drawEvents()
}, 120)

// ------------------------------ looking-glass extras ------------------------------

function paintMarkets(): void {
  if (state.sideTab !== 'markets') return
  renderMarkets($('tab-markets'), market, state.symbol, price => formatPrice(price, quotePrecision(price)))
}

let framesToken = 0
async function loadFrames(): Promise<void> {
  const token = ++framesToken
  const sym = state.symbol
  const result = await readFrames(sym)
  if (token !== framesToken || sym !== state.symbol) return
  frames = result
  outlook.repaint()
}

/** Replay the outlook on the loaded history and fetch the record of live calls. */
function checkRecord(): void {
  cancelBacktest?.()
  const bars = chart.getDataList() as unknown as Bar[]
  const sym = state.symbol
  const tf = state.tf
  if (bars.length < 150) {
    testRecord = { hits: 0, misses: 0, expired: 0, open: 0, chance: null }
    outlook.repaint()
    return
  }
  cancelBacktest = backtest(bars.slice(), TF_MS[tf], r => {
    if (sym !== state.symbol || tf !== state.tf) return
    testRecord = r
    outlook.repaint()
  })
  api<LiveTally>(`/api/learn/series?key=${encodeURIComponent(symKey(sym))}&tf=${tf}`).then(r => {
    if (sym !== state.symbol || tf !== state.tf) return
    liveRec = r
    outlook.repaint()
  }).catch(() => { /* no record yet */ })
}

const INTRADAY: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '2h', '4h']

/** Mark this week's important news on intraday charts. */
function drawEvents(): void {
  chart.removeOverlay({ groupId: 'cd-events' })
  if (!INTRADAY.includes(state.tf)) return
  const bars = chart.getDataList()
  const last = bars[bars.length - 1]
  if (!last) return
  const events = upcoming(market.eventsFor(state.symbol)).filter(e => e.impact === 'High')
  if (events.length === 0) return
  chart.createOverlay(events.map((e, i) => ({
    name: 'cdEvent',
    id: `event_${i}`,
    groupId: 'cd-events',
    lock: true,
    zLevel: -20,
    points: [{ timestamp: e.t, value: last.close }],
    extendData: { text: `${e.country} ${e.title}`, color: '#e5534b' }
  })))
}

function toast(title: string, body: string): void {
  const node = h('div', { class: 'toast' }, h('b', {}, title), h('span', {}, body))
  $('toasts').append(node)
  setTimeout(() => node.remove(), 9000)
  node.addEventListener('click', () => node.remove())
}

/** False between asking for a new symbol or timeframe and its bars arriving, so stale bars never trigger alerts. */
let dataReady = false
function onOutlookUpdate(o: Parameters<NonNullable<ConstructorParameters<typeof OutlookView>[1]['onUpdate']>>[0]): void {
  if (!dataReady) return
  alerts.check(state.symbol.ticker, o, price => formatPrice(price, state.symbol.pricePrecision))
}

// ------------------------------ learning loop ------------------------------

interface LearnSummary {
  current: number | null
  status: { running: boolean; finishedAt: number | null; error: string | null; progress: string }
  models: Array<Omit<Model, 'mean' | 'std' | 'weights'>>
  live: {
    all: LiveTally
    yours: LiveTally
    total: number
    firstAt: number | null
    series: Array<LiveTally & { key: string; tf: string }>
    weekly: Array<LiveTally & { week: number }>
  }
}

let summary: LearnSummary | null = null

/** Pick up a newly adopted model and the latest training verdict. */
async function loadLearning(): Promise<void> {
  try {
    const [model, sum] = await Promise.all([api<Model | null>('/api/learn/model'), api<LearnSummary>('/api/learn/summary')])
    summary = sum
    const latest = sum.models[0]
    learning = { version: sum.current, latest: latest ? { version: latest.version, createdAt: latest.createdAt, verdict: latest.verdict } : null }
    outlook.setModel(model)
    outlook.repaint()
  } catch { /* server without the learning loop */ }
}

const dayLabel = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const pctOf = (hits: number, n: number) => (n ? `${Math.round((hits / n) * 100)}%` : 'n/a')

function tallyCells(t: LiveTally): HTMLElement[] {
  const decided = t.hits + t.misses
  const rate = decided ? t.hits / decided : null
  const tone = rate === null || decided < 20 ? '' : rate >= t.chance + 0.1 ? 'up' : rate <= t.chance - 0.1 ? 'down' : ''
  return [
    h('td', {}, `${t.hits} / ${decided}`),
    h('td', { class: tone }, rate === null ? 'n/a' : `${Math.round(rate * 100)}%`),
    h('td', { class: 'muted' }, decided ? `${Math.round(t.chance * 100)}%` : 'n/a'),
    h('td', { class: 'muted' }, String(t.open))
  ]
}

/** A small line chart of weekly live hit rate against chance. */
function weeklyChart(weeks: LearnSummary['live']['weekly']): HTMLElement {
  const W = 520
  const H = 120
  const pad = 24
  const pts = weeks.filter(w => w.hits + w.misses > 0)
  if (pts.length < 2) return h('p', { class: 'muted' }, 'The weekly chart appears once there are two weeks of settled live calls.')
  const x = (i: number) => pad + (i / (pts.length - 1)) * (W - pad * 2)
  const y = (v: number) => H - pad - v * (H - pad * 2)
  const path = (f: (w: (typeof pts)[number]) => number) => pts.map((w, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(f(w)).toFixed(1)}`).join(' ')
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Weekly live hit rate against chance">
    <line x1="${pad}" x2="${W - pad}" y1="${y(0.5)}" y2="${y(0.5)}" stroke="currentColor" stroke-opacity="0.15"/>
    <text x="2" y="${y(0.5) + 4}" font-size="10" fill="currentColor" opacity="0.5">50%</text>
    <path d="${path(w => w.chance)}" fill="none" stroke="#8891a3" stroke-width="1.5" stroke-dasharray="4 4"/>
    <path d="${path(w => w.hits / (w.hits + w.misses))}" fill="none" stroke="#2fbf8f" stroke-width="2"/>
  </svg>`
  return h('div', { class: 'weekly', html: svg })
}

async function showScoreboard(): Promise<void> {
  await loadLearning()
  const s = summary
  const body = h('div', { class: 'body scoreboard' })
  const foot = h('div', { class: 'foot' })
  const render = () => {
    if (!s) {
      body.replaceChildren(h('p', {}, 'The learning loop is not available. Restart the server to turn it on.'))
      return
    }
    const latest = s.models[0]
    const parts: Node[] = [
      h('p', {}, 'Every few hours the server makes a call on each chart in your watchlist (1h, 4h and 1D), logs what the chart looked like, and later checks whether price reached the target before the "wrong if" level. Once a day it retrains on years of replayed history plus these live calls. A new model is only used if it beats both chance and the current model on recent data it was not trained on.'),
      h('h3', {}, 'Right now'),
      h('p', { class: s.current ? 'up' : '' }, s.current
        ? `Using model v${s.current}.`
        : 'No model has beaten chance yet, so the outlook shows plain chance odds and says "no clear read" rather than guess.'),
      h('p', { class: 'muted' }, s.status.running ? `Training now: ${s.status.progress}` : s.status.error ? 'The last training run failed. It will try again tomorrow.' : latest ? `Last trained ${dayLabel(latest.createdAt)}. Next run about 24 hours after that, while the server is on.` : 'Not trained yet.')
    ]
    parts.push(h('h3', {}, 'Live calls'))
    if (s.live.total === 0) parts.push(h('p', { class: 'muted' }, 'None logged yet. The first ones appear within an hour of the server starting.'))
    else {
      parts.push(h('p', { class: 'muted' }, `${s.live.total} calls logged since ${dayLabel(s.live.firstAt ?? Date.now())}. Shown below are the calls the app actually displayed.`))
      parts.push(weeklyChart(s.live.weekly))
      const head = h('tr', {}, h('th', {}, 'Chart'), h('th', {}, 'Right'), h('th', {}, 'Hit rate'), h('th', {}, 'Chance'), h('th', {}, 'Open'))
      const rows = [
        h('tr', { class: 'total' }, h('td', {}, 'All charts'), ...tallyCells(s.live.all)),
        h('tr', {}, h('td', {}, 'Targets on your own lines'), ...tallyCells(s.live.yours)),
        ...s.live.series.map(r => h('tr', {}, h('td', {}, `${r.key.split(':')[1]} ${r.tf}`), ...tallyCells(r)))
      ]
      parts.push(h('table', { class: 'grid' }, h('thead', {}, head), h('tbody', {}, ...rows)))
    }
    parts.push(h('h3', {}, 'Training runs'))
    if (s.models.length === 0) parts.push(h('p', { class: 'muted' }, 'None yet.'))
    else {
      const head = h('tr', {}, h('th', {}, 'Model'), h('th', {}, 'Date'), h('th', {}, 'Unseen calls'), h('th', {}, 'Confident calls'), h('th', {}, 'Result'))
      const rows = s.models.slice(0, 12).map(m => {
        const e = m.metrics.edge
        return h('tr', {},
          h('td', {}, `v${m.version}`),
          h('td', {}, dayLabel(m.createdAt)),
          h('td', {}, `${pctOf(m.metrics.hits, m.metrics.n)} hit, chance ${Math.round(m.metrics.chance * 100)}%`),
          h('td', {}, e.n ? `${e.hits} of ${e.n} (${pctOf(e.hits, e.n)}), chance ${Math.round(e.chance * 100)}%` : 'none'),
          h('td', { class: m.adopted ? 'up' : 'muted' }, m.adopted ? 'Adopted' : 'Not adopted'))
      })
      parts.push(h('table', { class: 'grid' }, h('thead', {}, head), h('tbody', {}, ...rows)))
      if (latest) {
        parts.push(h('p', { class: 'muted' }, latest.verdict))
        const kinds = Object.entries(latest.metrics.byKind).sort((a, b) => b[1].n - a[1].n)
        const names: Record<string, string> = { level: 'Floors and ceilings', line: 'Trendlines', volume: 'Busiest prices', yours: 'Your lines', extra: 'Order book walls', swing: 'Last swing', fallback: 'No structure' }
        parts.push(h('h3', {}, 'Which kinds of target work'))
        parts.push(h('table', { class: 'grid' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Target'), h('th', {}, 'Calls'), h('th', {}, 'Hit rate'), h('th', {}, 'Chance'))),
          h('tbody', {}, ...kinds.map(([k, v]) => h('tr', {},
            h('td', {}, names[k] ?? k), h('td', {}, String(v.n)),
            h('td', { class: v.hits / v.n >= v.chance + 0.05 ? 'up' : v.hits / v.n <= v.chance - 0.05 ? 'down' : '' }, pctOf(v.hits, v.n)),
            h('td', { class: 'muted' }, `${Math.round(v.chance * 100)}%`))))))
        if (!latest.metrics.byKind.yours) parts.push(h('p', { class: 'muted' }, 'Your own lines join this table once there are calls that targeted them. In replays only lines that already existed at the time count, so lines drawn with hindsight never flatter the score.'))
      }
    }
    body.replaceChildren(...parts)
  }
  render()
  const train = h('button', {
    class: 'btn outline',
    onclick: async () => {
      await api('/api/learn/train', { method: 'POST' })
      train.textContent = 'Training started'
      ;(train as HTMLButtonElement).disabled = true
    }
  }, s?.status.running ? 'Training…' : 'Train now')
  if (s?.status.running) (train as HTMLButtonElement).disabled = true
  foot.append(train, h('button', { class: 'btn primary', onclick: () => closeModal() }, 'Close'))
  openModal(h('div', { class: 'dialog wide' }, h('h2', {}, 'Learning scoreboard'), body, foot))
}

const ALERTABLE = new Set(['hline', 'hray', 'trend', 'ray', 'extended', 'arrow', 'channel', 'rect'])

function toggleBell(d: Drawing): void {
  drawings.update(d.id, { alert: !d.alert })
  if (!d.alert) return
  void alerts.permission()
  toast('Alert set', `You will be told when ${state.symbol.ticker} crosses this line while Chartdesk is open.`)
}

function showAlertsMenu(): void {
  const toggle = (label: string, key: keyof AlertSettings, note?: string) => {
    const on = state.alerts[key]
    const row = h('div', { class: `menu-item${on ? ' on' : ''}` }, h('span', { class: 'check' }, on ? '✓' : ''), h('span', {}, label))
    row.addEventListener('click', () => {
      state.alerts[key] = !state.alerts[key]
      saveState()
      if (state.alerts[key]) void alerts.permission()
      showAlertsMenu()
    })
    return note ? [row, h('div', { class: 'menu-note' }, note)] : [row]
  }
  const log = alerts.log.slice(0, 6).map(e => h('div', { class: 'alert-log' },
    h('b', {}, e.title), h('span', {}, `${new Date(e.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${e.body}`)))
  const permission = 'Notification' in window ? Notification.permission : 'unsupported'
  openPopover($('alerts-btn'), [
    h('div', { class: 'menu-head' }, 'Alerts'),
    ...toggle('When price crosses any of my lines', 'allLines', 'Off: only lines you put a bell on (right-click a line, or use the bell in its style bar).'),
    ...toggle('When the outlook changes or a level is reached', 'outlook'),
    ...toggle('Play a sound', 'sound'),
    menuItem('Send a test alert', () => void alerts.test()),
    h('div', { class: 'menu-note' }, `Alerts work while Chartdesk is open in a browser tab${permission === 'denied' ? '. Desktop notifications are blocked in this browser, so they show inside the app only.' : '.'}`),
    ...(log.length ? [h('div', { class: 'menu-head' }, 'Recent'), ...log] : [])
  ])
}
let outlookTickAt = 0
function tickOutlook(): void {
  const now = performance.now()
  if (now - outlookTickAt < 1500) return
  outlookTickAt = now
  outlook.refresh()
}

// ------------------------------ staying live ------------------------------
// Three safety nets so the chart and outlook are never quietly out of date:
// a heartbeat that recalculates even without ticks, a watchdog that reloads when the
// feed goes silent (sleep, dropped wifi), and a catch-up whenever the tab is shown again.

let lastDataAt = 0
let lastReloadAt = 0
const STALE_MS = 45_000

function reloadIfStale(limit = STALE_MS): boolean {
  const now = Date.now()
  if (lastDataAt === 0 || now - lastDataAt < limit || now - lastReloadAt < 20_000) return false
  lastReloadAt = now
  chart.resetData() // refetches bars and reopens the live feed; drawings stay put
  return true
}

function renderLiveStatus(): void {
  const el = $('live-status')
  const age = lastDataAt ? Math.round((Date.now() - lastDataAt) / 1000) : null
  const ago = (s: number) => s < 2 ? 'just now' : s < 90 ? `${s}s ago` : `${Math.round(s / 60)}m ago`
  if (age === null) {
    el.className = 'save-status'
    el.textContent = 'Waiting for data'
  } else if (age * 1000 >= STALE_MS) {
    el.className = 'save-status saving'
    el.textContent = `Reconnecting, last price ${ago(age)}`
  } else {
    el.className = 'save-status saved'
    const outlookAge = state.outlook && outlook.updatedAt ? ` · outlook ${ago(Math.round((Date.now() - outlook.updatedAt) / 1000))}` : ''
    el.textContent = `Live · price ${ago(age)}${outlookAge}`
  }
}

function heartbeat(): void {
  if (!document.hidden) {
    if (!reloadIfStale()) outlook.refresh()
  }
  renderLiveStatus()
}

// ================================ keyboard ================================

function onKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (!$('modal').hidden) closeModal()
    else if (!$('popover').hidden) closePopover()
    else if (drawings.activeTool) {
      drawings.cancelTool()
      renderTools()
    } else drawings.select(null)
    return
  }
  if (!$('modal').hidden || isTyping(e.target)) return

  const mod = e.metaKey || e.ctrlKey
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    if (e.shiftKey) drawings.redo()
    else drawings.undo()
    return
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault()
    drawings.redo()
    return
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && drawings.selectedId) {
    e.preventDefault()
    drawings.remove(drawings.selectedId)
    return
  }
  if (e.altKey && !mod && e.code.startsWith('Key')) {
    const tool = TOOLS.find(t => t.hotkey === e.code.slice(3))
    if (tool) {
      e.preventDefault()
      pickTool(tool.id)
    }
    return
  }
  if (!mod && !e.altKey && /^[a-zA-Z^]$/.test(e.key)) {
    e.preventDefault()
    openSearch('open', e.key.toUpperCase())
  }
}

// ================================= boot =================================

async function boot(): Promise<void> {
  try {
    const saved = await api<Partial<AppState>>('/api/state')
    state = { ...structuredClone(DEFAULT_STATE), ...saved }
    if (!TIMEFRAMES.includes(state.tf)) state.tf = '1D'
    if (!Array.isArray(state.watchlist)) state.watchlist = structuredClone(DEFAULT_STATE.watchlist)
    if (!Array.isArray(state.indicators)) state.indicators = []
    state.alerts = { ...DEFAULT_STATE.alerts, ...state.alerts }
    // Point the active symbol at its watchlist entry so the two stay in step.
    state.symbol = state.watchlist.find(w => symKey(w) === symKey(state.symbol)) ?? state.symbol
  } catch { /* first run, or the server has no state yet */ }

  document.documentElement.dataset.theme = state.theme
  registerCustomOverlays()
  registerContextIndicators()

  // Keep lower panels compact so the price chart stays the star even with several open.
  const created = init($('chart'), { styles: state.theme, layout: { pane: { height: 72, minHeight: 40 } } })
  if (!created) throw new Error('Chart failed to initialise')
  chart = created
  chart.setStyles(chartStyles())

  drawings = new DrawingManager(chart, {
    onChange: () => {
      renderDrawingsPanel()
      renderCounts()
      renderTopbar()
      scheduleOutlook()
    },
    onSelect: d => {
      renderFloatBar(d)
      renderDrawingsPanel()
    },
    onToolChange: () => renderTools(),
    onContextMenu: showDrawingMenu,
    onSaveStatus: setSaveStatus,
    onIndex: entries => {
      index = entries
      renderDrawingsPanel()
      renderCounts()
      renderWatchlist()
    },
    askText,
    defaultsFor,
    currentTimeframe: () => state.tf
  })
  drawings.magnet = state.magnet
  outlook = new OutlookView(chart, {
    panel: $('tab-outlook'),
    banner: $('takeaway'),
    drawings: () => drawings.list,
    timeframe: () => state.tf,
    ticker: () => state.symbol.ticker,
    format: price => formatPrice(price, state.symbol.pricePrecision),
    onPickDrawing: id => {
      const d = drawings.get(id)
      if (d) goToDrawing(d)
    },
    extraLevels: price => state.indicators.some(i => i.name === 'CD_DEPTH') ? wallsFrom(market.depth, price) : [],
    sections: (_o, bars) => [
      framesSection(frames),
      crowdSection(market, state.symbol, bars),
      eventsSection(market.eventsFor(state.symbol)),
      recordSection(testRecord, liveRec, state.tf, learning, () => void showScoreboard())
    ],
    bannerNote: () => framesBanner(frames),
    onUpdate: o => onOutlookUpdate(o)
  })
  alerts = new Alerts(
    () => state.alerts,
    () => new Set(drawings.list.filter(d => d.alert).map(d => d.id)),
    entry => toast(entry.title, entry.body)
  )
  bindContext(market, () => TF_MS[state.tf])
  market.on(() => {
    refreshContextIndicators(chart)
    outlook.refresh()
    paintMarkets()
  })
  let eventsShown = ''
  market.on(() => {
    // Redraw news markers only when the calendar itself changes.
    const sig = String(market.calendar.length) + state.tf
    if (sig !== eventsShown) {
      eventsShown = sig
      drawEvents()
    }
  })
  outlook.enabled = state.outlook
  drawings.stayInTool = state.stay

  let loadingTimer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let autoRetries = 0
  chart.setDataLoader(createDataLoader({
    earliestNeeded: () => drawings.earliestTimestamp(),
    onLoading: () => {
      clearTimeout(loadingTimer)
      loadingTimer = setTimeout(() => showNotice('Loading…', true), 250)
    },
    onLoaded: () => {
      clearTimeout(loadingTimer)
      clearTimeout(retryTimer)
      autoRetries = 0
      lastDataAt = Date.now()
      hideNotice()
      if (needsRender) {
        needsRender = false
        drawings.render()
      }
      // Rendering drawings clears the chart's overlays, so always redraw the outlook after it.
      if (!dataReady) {
        dataReady = true
        alerts.reset()
      }
      outlook.refresh(true)
      drawEvents()
      checkRecord()
      const bars = chart.getDataList()
      lastPrice = bars[bars.length - 1]?.close ?? null
      updateTitle()
    },
    onError: message => {
      clearTimeout(loadingTimer)
      clearTimeout(retryTimer)
      const retry = () => {
        clearTimeout(retryTimer)
        chart.resetData()
      }
      // Blips usually clear on their own, so quietly retry a few times before giving up.
      if (autoRetries < 4) {
        autoRetries++
        showNotice(`Could not load ${state.symbol.ticker} ${state.tf}: ${message} Retrying…`, false, retry)
        retryTimer = setTimeout(retry, 2500 * autoRetries)
      } else {
        showNotice(`Could not load ${state.symbol.ticker} ${state.tf}: ${message}`, false, () => {
          autoRetries = 0
          retry()
        })
      }
    },
    onTick: (bar: Bar) => {
      lastPrice = bar.close
      lastDataAt = Date.now()
      updateTitle()
      tickOutlook()
    },
    onGap: () => chart.resetData()
  }))

  market.setSymbol(state.symbol, state.tf)
  market.start()
  for (const ind of state.indicators) addIndicator(ind)
  syncFeeds()
  void loadFrames()
  setInterval(() => { if (!document.hidden) void loadFrames() }, 2 * 60_000)
  void loadLearning()
  setInterval(() => void loadLearning(), 15 * 60_000)
  if (state.scale !== 'normal') chart.overrideYAxis({ paneId: MAIN_PANE, name: state.scale })
  chart.setPeriod(PERIODS[state.tf])

  // Static chrome
  $('undo-btn').innerHTML = icon(ICONS.undo)
  $('redo-btn').innerHTML = icon(ICONS.redo)
  $('shot-btn').innerHTML = icon(ICONS.camera)
  $('alerts-btn').innerHTML = icon(ICONS.bell)
  $('alerts-btn').onclick = showAlertsMenu
  $('theme-btn').innerHTML = icon(ICONS.theme)
  $('menu-btn').innerHTML = icon(ICONS.menu)
  $('side-btn').innerHTML = icon(ICONS.panel)
  $('undo-btn').onclick = () => drawings.undo()
  $('redo-btn').onclick = () => drawings.redo()
  $('shot-btn').onclick = saveImage
  $('symbol-btn').onclick = () => openSearch('open')
  $('indicators-btn').onclick = showIndicatorMenu
  const applyOutlook = () => $('outlook-btn').classList.toggle('on', state.outlook)
  $('outlook-btn').onclick = () => {
    state.outlook = !state.outlook
    outlook.setEnabled(state.outlook)
    syncFeeds()
    if (state.outlook) {
      state.sideOpen = true
      $('app').classList.remove('side-closed')
      $('side-btn').classList.add('on')
      setSideTab('outlook')
    }
    applyOutlook()
  $('takeaway').onclick = () => {
    state.sideOpen = true
    $('app').classList.remove('side-closed')
    $('side-btn').classList.add('on')
    setSideTab('outlook')
  }
    saveState()
  }
  applyOutlook()
  $('theme-btn').onclick = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark'
    applyTheme()
    saveState()
  }
  $('menu-btn').onclick = () => openPopover($('menu-btn'), [
    menuItem('Learning scoreboard', () => void showScoreboard()),
    menuItem('Export all drawings…', () => void exportAll()),
    menuItem('Import drawings…', importFile),
    menuSep(),
    menuItem('Keyboard shortcuts', showShortcuts)
  ])
  const applySide = () => {
    $('app').classList.toggle('side-closed', !state.sideOpen)
    $('side-btn').classList.toggle('on', state.sideOpen)
  }
  $('side-btn').onclick = () => {
    state.sideOpen = !state.sideOpen
    applySide()
    saveState()
  }
  applySide()
  for (const b of document.querySelectorAll<HTMLElement>('#side .tab')) {
    b.onclick = () => setSideTab(b.dataset.tab as AppState['sideTab'])
  }
  setSideTab(state.sideTab)
  $('modal').addEventListener('mousedown', e => {
    if (e.target === $('modal')) closeModal()
  })

  $('chart').addEventListener('contextmenu', e => {
    e.preventDefault()
    // The chart reports a right-click on a drawing first; only show the chart menu otherwise.
    setTimeout(() => {
      if (performance.now() - overlayMenuAt > 80) showChartMenu(e)
    }, 0)
  })
  new ResizeObserver(() => chart.resize()).observe($('stage'))
  document.addEventListener('keydown', onKeyDown)
  window.addEventListener('beforeunload', () => {
    if (drawings.hasUnsaved) void drawings.flush(true)
  })

  setInterval(() => {
    $('clock').textContent = new Date().toLocaleTimeString('en-GB')
  }, 1000)
  setInterval(() => void refreshQuotes(), 15_000)
  setInterval(heartbeat, 5_000)
  setInterval(renderLiveStatus, 1_000)
  const catchUp = () => {
    if (document.hidden) return
    void refreshQuotes()
    // Coming back to the tab: anything older than 15s gets a full refresh straight away.
    if (!reloadIfStale(15_000)) outlook.refresh(true)
  }
  document.addEventListener('visibilitychange', catchUp)
  window.addEventListener('focus', catchUp)
  window.addEventListener('online', () => reloadIfStale(0))

  setSaveStatus('idle')
  renderTopbar()
  renderTools()
  renderWatchlist()
  renderDrawingsPanel()
  renderCounts()
  void refreshQuotes()
  await openSymbol(state.symbol)
}

boot().catch(err => {
  document.body.innerHTML = `<pre style="padding:24px;color:#e5534b;white-space:pre-wrap">Chartdesk failed to start:\n${String(err?.stack ?? err)}</pre>`
})
