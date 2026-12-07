// Owns every drawing for the active symbol: creation, editing, undo and saving to disk.
// The list here is the source of truth; chart overlays are just its rendering.
import type { Chart, OverlayCreate, OverlayEvent, OverlayMode } from 'klinecharts'
import { api, putJson, symKey, type Sym } from './api'
import { buildStyles, DEFAULT_PROPS, TOOL_BY_ID, type DrawingProps } from './overlays'

export interface DrawingPoint {
  timestamp?: number
  dataIndex?: number
  value?: number
}

export interface Drawing {
  id: string
  tool: string
  points: DrawingPoint[]
  props: DrawingProps
  text?: string
  lock: boolean
  visible: boolean
  createdAt: number
  /** timeframe it was drawn on, for reference */
  tf?: string
  /** notify when price crosses this line */
  alert?: boolean
}

export interface IndexEntry {
  key: string
  symbol: Sym | null
  count: number
  updatedAt: number
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

export interface DrawingHooks {
  onChange: () => void
  onSelect: (drawing: Drawing | null) => void
  onToolChange: (toolId: string | null) => void
  onContextMenu: (drawing: Drawing, x: number, y: number) => void
  onSaveStatus: (status: SaveStatus, detail?: string) => void
  onIndex: (index: IndexEntry[]) => void
  askText: (current: string, title: string) => Promise<string | null>
  defaultsFor: (toolId: string) => DrawingProps
  currentTimeframe: () => string
}

const UNDO_LIMIT = 200
const SAVE_DELAY_MS = 250

const newId = () => `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

export class DrawingManager {
  list: Drawing[] = []
  selectedId: string | null = null
  activeTool: string | null = null
  hiddenAll = false
  magnet = false
  stayInTool = false
  /** False until the saved drawings for this symbol have loaded; nothing is written before then. */
  loaded = false
  loadError: string | null = null

  private sym: Sym | null = null
  private undoStack: string[] = []
  private redoStack: string[] = []
  private progressId: string | null = null
  private moveSnapshot: string | null = null
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private pendingSave: { sym: Sym; list: Drawing[] } | null = null
  private saveChain: Promise<void> = Promise.resolve()

  constructor(private chart: Chart, private hooks: DrawingHooks) {}

  // ------------------------------ loading ------------------------------

  /** Switch to another symbol's drawings. Rendering happens once chart data is in. */
  async load(sym: Sym): Promise<void> {
    await this.flush()
    this.cancelTool()
    this.sym = sym
    this.loaded = false
    this.loadError = null
    this.list = []
    this.undoStack = []
    this.redoStack = []
    this.select(null)
    this.clearOwnOverlays()
    try {
      const saved = await api<Drawing[]>(`/api/drawings/${encodeURIComponent(symKey(sym))}`)
      if (this.sym !== sym) return
      this.list = saved.filter(d => d && TOOL_BY_ID.has(d.tool) && Array.isArray(d.points)).map(d => ({
        ...d,
        props: { ...DEFAULT_PROPS, ...d.props },
        lock: !!d.lock,
        visible: d.visible !== false
      }))
      this.loaded = true
    } catch (err) {
      if (this.sym !== sym) return
      this.loadError = err instanceof Error ? err.message : String(err)
      this.hooks.onSaveStatus('error', `Could not load drawings: ${this.loadError}`)
    }
    this.hooks.onChange()
    void this.refreshIndex()
  }

  earliestTimestamp(): number | null {
    let min = Infinity
    for (const d of this.list) for (const p of d.points) if (typeof p.timestamp === 'number' && p.timestamp < min) min = p.timestamp
    return Number.isFinite(min) ? min : null
  }

  async refreshIndex(): Promise<void> {
    try {
      this.hooks.onIndex(await api<IndexEntry[]>('/api/drawings'))
    } catch { /* the index is informational only */ }
  }

  // ----------------------------- rendering -----------------------------

  /** Remove the user's drawings from the chart, leaving app-made layers (outlook, events) alone. */
  private clearOwnOverlays(): void {
    for (const o of this.chart.getOverlays()) {
      if (!o.groupId.startsWith('cd-')) this.chart.removeOverlay({ id: o.id })
    }
  }

  /** Rebuild every overlay from the list. */
  render(): void {
    this.progressId = null
    this.clearOwnOverlays()
    if (this.list.length > 0) this.chart.createOverlay(this.list.map(d => this.toOverlay(d)))
    if (this.activeTool) this.beginOverlay(this.activeTool)
  }

  private get mode(): OverlayMode {
    return this.magnet ? 'weak_magnet' : 'normal'
  }

  private stylesFor(d: Pick<Drawing, 'tool' | 'props'>) {
    return buildStyles(d.props, d.tool === 'text' ? d.props.textSize : 12)
  }

  private handlers(id: string): Partial<OverlayCreate> {
    return {
      onDrawEnd: e => this.onDrawEnd(id, e),
      onPressedMoveStart: () => {
        this.moveSnapshot = JSON.stringify(this.list)
      },
      onPressedMoveEnd: e => this.onMoveEnd(id, e),
      onSelected: () => this.select(id),
      onDeselected: () => {
        if (this.selectedId === id) this.select(null)
      },
      onRightClick: e => {
        e.preventDefault?.()
        const d = this.get(id)
        if (d) {
          this.select(id)
          this.hooks.onContextMenu(d, e.pageX ?? 0, e.pageY ?? 0)
        }
      },
      onDoubleClick: () => {
        const d = this.get(id)
        if (d && TOOL_BY_ID.get(d.tool)?.textual) void this.editText(id)
      }
    }
  }

  private toOverlay(d: Drawing): OverlayCreate {
    return {
      name: TOOL_BY_ID.get(d.tool)!.overlay,
      id: d.id,
      points: d.points.map(p => ({ ...p })),
      styles: this.stylesFor(d),
      extendData: { text: d.text },
      lock: d.lock,
      visible: d.visible && !this.hiddenAll,
      mode: this.mode,
      ...this.handlers(d.id)
    } as OverlayCreate
  }

  private refreshOverlay(d: Drawing): void {
    this.chart.overrideOverlay({
      id: d.id,
      styles: this.stylesFor(d),
      extendData: { text: d.text },
      lock: d.lock,
      visible: d.visible && !this.hiddenAll,
      mode: this.mode
    })
  }

  // ------------------------------ drawing ------------------------------

  startTool(toolId: string): void {
    if (!TOOL_BY_ID.has(toolId)) return
    if (!this.loaded) {
      this.hooks.onSaveStatus('error', 'Drawings for this symbol did not load, so drawing is paused to protect the saved file.')
      return
    }
    this.cancelTool()
    this.activeTool = toolId
    this.hooks.onToolChange(toolId)
    this.beginOverlay(toolId)
  }

  private beginOverlay(toolId: string): void {
    const id = newId()
    const props = this.hooks.defaultsFor(toolId)
    this.progressId = id
    this.chart.createOverlay({
      name: TOOL_BY_ID.get(toolId)!.overlay,
      id,
      styles: this.stylesFor({ tool: toolId, props }),
      extendData: {},
      mode: this.mode,
      ...this.handlers(id)
    } as OverlayCreate)
  }

  cancelTool(): void {
    if (this.progressId) {
      this.chart.removeOverlay({ id: this.progressId })
      this.progressId = null
    }
    if (this.activeTool) {
      this.activeTool = null
      this.hooks.onToolChange(null)
    }
  }

  private onDrawEnd(id: string, e: OverlayEvent<unknown>): void {
    if (id !== this.progressId) return
    const toolId = this.activeTool
    this.progressId = null
    if (!toolId) return
    const drawing: Drawing = {
      id,
      tool: toolId,
      points: clonePoints(e.overlay.points),
      props: { ...this.hooks.defaultsFor(toolId) },
      lock: false,
      visible: true,
      createdAt: Date.now(),
      tf: this.hooks.currentTimeframe()
    }
    this.mutate(() => this.list.push(drawing))

    const again = this.stayInTool
    if (!again) {
      this.activeTool = null
      this.hooks.onToolChange(null)
    }
    if (toolId === 'text') {
      void this.editText(id, true).then(() => {
        if (again && this.activeTool === toolId) this.beginOverlay(toolId)
      })
    } else if (again) {
      // Let the chart finish this click before arming the next drawing.
      setTimeout(() => {
        if (this.activeTool === toolId && !this.progressId) this.beginOverlay(toolId)
      }, 0)
    }
  }

  private onMoveEnd(id: string, e: OverlayEvent<unknown>): void {
    const d = this.get(id)
    if (!d) return
    const before = this.moveSnapshot
    this.moveSnapshot = null
    const points = clonePoints(e.overlay.points)
    if (JSON.stringify(points) === JSON.stringify(d.points)) return
    if (before) this.pushUndo(before)
    d.points = points
    this.changed()
  }

  // ------------------------------ editing ------------------------------

  get(id: string | null): Drawing | undefined {
    return id ? this.list.find(d => d.id === id) : undefined
  }

  get selected(): Drawing | undefined {
    return this.get(this.selectedId)
  }

  select(id: string | null): void {
    if (this.selectedId === id) return
    this.selectedId = id
    this.hooks.onSelect(this.get(id) ?? null)
  }

  private pushUndo(snapshot = JSON.stringify(this.list)): void {
    this.undoStack.push(snapshot)
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift()
    this.redoStack = []
  }

  /** Run a change to the list with undo + save + notifications handled. */
  private mutate(fn: () => void): void {
    if (!this.loaded) return
    this.pushUndo()
    fn()
    this.changed()
  }

  private changed(): void {
    this.scheduleSave()
    this.hooks.onChange()
  }

  update(id: string, patch: Partial<Pick<Drawing, 'lock' | 'visible' | 'text' | 'alert'>> & { props?: Partial<DrawingProps> }): void {
    const d = this.get(id)
    if (!d) return
    this.mutate(() => {
      if (patch.props) d.props = { ...d.props, ...patch.props }
      if (patch.lock !== undefined) d.lock = patch.lock
      if (patch.visible !== undefined) d.visible = patch.visible
      if (patch.text !== undefined) d.text = patch.text || undefined
      if (patch.alert !== undefined) d.alert = patch.alert || undefined
    })
    this.refreshOverlay(d)
    if (this.selectedId === id) this.hooks.onSelect(d)
  }

  async editText(id: string, isNew = false): Promise<void> {
    const d = this.get(id)
    if (!d) return
    const tool = TOOL_BY_ID.get(d.tool)!
    const text = await this.hooks.askText(d.text ?? '', isNew ? 'New note' : `${tool.label} text`)
    if (text === null || (d.tool === 'text' && !text.trim())) {
      // A text note with nothing in it is not worth keeping.
      if (isNew || (d.tool === 'text' && text !== null)) this.remove(id, isNew)
      return
    }
    if (isNew) {
      // Fold the text into the creation step so one undo removes the note.
      d.text = text
      this.refreshOverlay(d)
      this.changed()
    } else {
      this.update(id, { text })
    }
  }

  remove(id: string, foldIntoPreviousUndo = false): void {
    if (!this.get(id)) return
    const apply = () => {
      this.list = this.list.filter(d => d.id !== id)
    }
    if (foldIntoPreviousUndo) {
      this.undoStack.pop()
      apply()
      this.changed()
    } else {
      this.mutate(apply)
    }
    this.chart.removeOverlay({ id })
    if (this.selectedId === id) this.select(null)
  }

  clone(id: string): void {
    const d = this.get(id)
    if (!d) return
    const values = d.points.map(p => p.value).filter((v): v is number => typeof v === 'number')
    const span = values.length > 1 ? Math.max(...values) - Math.min(...values) : 0
    const nudge = span > 0 ? span * 0.15 : Math.abs(values[0] ?? 0) * 0.005
    const copy: Drawing = {
      ...structuredClone(d),
      id: newId(),
      lock: false,
      createdAt: Date.now(),
      points: d.points.map(p => ({ ...p, value: typeof p.value === 'number' ? p.value - nudge : p.value }))
    }
    this.mutate(() => this.list.push(copy))
    this.chart.createOverlay(this.toOverlay(copy))
  }

  removeAll(): void {
    if (this.list.length === 0) return
    this.mutate(() => {
      this.list = []
    })
    this.select(null)
    this.render()
  }

  setHiddenAll(hidden: boolean): void {
    this.hiddenAll = hidden
    for (const d of this.list) this.refreshOverlay(d)
    this.hooks.onChange()
  }

  setMagnet(on: boolean): void {
    this.magnet = on
    for (const d of this.list) this.refreshOverlay(d)
    if (this.progressId) this.chart.overrideOverlay({ id: this.progressId, mode: this.mode })
  }

  /** Add a finished drawing directly (used by the chart's right-click menu). */
  add(toolId: string, points: DrawingPoint[]): void {
    if (!this.loaded || !TOOL_BY_ID.has(toolId)) return
    const drawing: Drawing = {
      id: newId(),
      tool: toolId,
      points,
      props: { ...this.hooks.defaultsFor(toolId) },
      lock: false,
      visible: true,
      createdAt: Date.now(),
      tf: this.hooks.currentTimeframe()
    }
    this.mutate(() => this.list.push(drawing))
    this.chart.createOverlay(this.toOverlay(drawing))
  }

  // ----------------------------- undo / redo -----------------------------

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  undo(): void {
    this.restore(this.undoStack, this.redoStack)
  }

  redo(): void {
    this.restore(this.redoStack, this.undoStack)
  }

  private restore(from: string[], to: string[]): void {
    const snapshot = from.pop()
    if (snapshot === undefined || !this.loaded) return
    to.push(JSON.stringify(this.list))
    this.list = JSON.parse(snapshot) as Drawing[]
    const tool = this.activeTool
    this.activeTool = null
    this.select(null)
    this.render()
    if (tool) this.hooks.onToolChange(null)
    this.changed()
  }

  // ------------------------------- saving -------------------------------

  private scheduleSave(): void {
    if (!this.sym || !this.loaded) return
    this.pendingSave = { sym: this.sym, list: this.list }
    this.hooks.onSaveStatus('saving')
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.flush(), SAVE_DELAY_MS)
  }

  /** Write any pending change now. Saves are serialised so they land in order. */
  flush(keepalive = false): Promise<void> {
    clearTimeout(this.saveTimer)
    const job = this.pendingSave
    if (!job) return this.saveChain
    this.pendingSave = null
    const body = { symbol: job.sym, drawings: job.list }
    this.saveChain = this.saveChain.then(async () => {
      try {
        await putJson(`/api/drawings/${encodeURIComponent(symKey(job.sym))}`, body, keepalive)
        if (!this.pendingSave) this.hooks.onSaveStatus('saved')
        void this.refreshIndex()
      } catch (err) {
        // Keep the change queued so the next edit (or retry) writes it.
        if (!this.pendingSave && this.sym === job.sym) this.pendingSave = { sym: job.sym, list: this.list }
        this.hooks.onSaveStatus('error', `Save failed, retrying: ${err instanceof Error ? err.message : String(err)}`)
        clearTimeout(this.saveTimer)
        this.saveTimer = setTimeout(() => void this.flush(), 3000)
      }
    })
    return this.saveChain
  }

  get hasUnsaved(): boolean {
    return this.pendingSave !== null
  }
}

function clonePoints(points: Array<Partial<DrawingPoint>>): DrawingPoint[] {
  return points.map(p => {
    const out: DrawingPoint = {}
    if (typeof p.timestamp === 'number') out.timestamp = p.timestamp
    else if (typeof p.dataIndex === 'number') out.dataIndex = p.dataIndex
    if (typeof p.value === 'number') out.value = p.value
    return out
  })
}
