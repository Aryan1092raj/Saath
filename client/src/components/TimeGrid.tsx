import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { formatDay, formatTime, layoutSlots } from '../lib/familyTimeApi'

export interface TimeCell {
  text: string
  /** Read out after the day and time. */
  say: string
  pressed: boolean
  className?: string
  style?: CSSProperties
}

const HOLD_MS = 300
const HOLD_SLOP = 10

interface Drag {
  row: number
  col: number
  on: boolean
  before: Set<string>
  painting: boolean
  x: number
  y: number
  timer?: number
}

/**
 * Days across, times down, in the viewer's zone. With `paint`, slots can be painted: drag with a
 * mouse, hold then drag on a touch screen (a plain swipe scrolls), or Shift with an arrow key.
 */
export function TimeGrid({
  slots,
  label,
  cell,
  onPick,
  paint,
}: {
  slots: string[]
  label: string
  cell: (slot: string) => TimeCell
  /** A click, a tap, Enter or Space. Without `paint`, moving the focus picks too. */
  onPick: (slot: string) => void
  paint?: { selected: Set<string>; onChange: (next: Set<string>) => void }
}) {
  const grid = useMemo(() => layoutSlots(slots), [slots])
  const table = useRef<HTMLTableElement>(null)
  const drag = useRef<Drag | null>(null)
  const painted = useRef(false)
  const [tabSlot, setTabSlot] = useState(slots[0])

  const find = (slot: string | undefined) => {
    for (let row = 0; row < grid.slots.length; row++) {
      const col = slot ? grid.slots[row].indexOf(slot) : -1
      if (col >= 0) return { row, col }
    }
    return null
  }

  const paintTo = (row: number, col: number) => {
    const d = drag.current
    if (!d || !paint) return
    d.painting = true
    painted.current = true
    const next = new Set(d.before)
    for (let r = Math.min(d.row, row); r <= Math.max(d.row, row); r++)
      for (let c = Math.min(d.col, col); c <= Math.max(d.col, col); c++) {
        const slot = grid.slots[r][c]
        if (slot && d.on) next.add(slot)
        else if (slot) next.delete(slot)
      }
    paint.onChange(next)
  }

  const move = (e: globalThis.PointerEvent) => {
    const d = drag.current
    if (!d) return
    if (d.timer !== undefined && !d.painting) {
      // Moved before the hold was up: this is a scroll.
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > HOLD_SLOP) stop()
      return
    }
    // A touch keeps reporting the first cell as its target, so look under the finger.
    const under = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-slot]')
    const to = under && table.current?.contains(under) ? find(under.dataset.slot) : null
    if (to && (d.painting || to.row !== d.row || to.col !== d.col)) paintTo(to.row, to.col)
  }

  const stop = () => {
    window.clearTimeout(drag.current?.timer)
    drag.current = null
  }

  const live = useRef({ move, stop })
  useEffect(() => {
    live.current = { move, stop }
  })

  useEffect(() => {
    const el = table.current
    const onMove = (e: globalThis.PointerEvent) => live.current.move(e)
    const onStop = () => live.current.stop()
    // React's touchmove is passive, and only a native listener can hold the page still while painting.
    const holdPage = (e: TouchEvent) => {
      if (drag.current?.painting) e.preventDefault()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onStop)
    window.addEventListener('pointercancel', onStop)
    el?.addEventListener('touchmove', holdPage, { passive: false })
    return () => {
      onStop()
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onStop)
      window.removeEventListener('pointercancel', onStop)
      el?.removeEventListener('touchmove', holdPage)
    }
  }, [])

  const slotOf = (e: { target: EventTarget }) => (e.target as HTMLElement).closest<HTMLElement>('[data-slot]')?.dataset.slot

  const down = (e: PointerEvent) => {
    painted.current = false
    stop()
    const slot = slotOf(e)
    const from = find(slot)
    if (!paint || !slot || !from || e.button !== 0) return
    drag.current = { ...from, on: !paint.selected.has(slot), before: paint.selected, painting: false, x: e.clientX, y: e.clientY }
    if (e.pointerType === 'touch' || e.pointerType === 'pen')
      drag.current.timer = window.setTimeout(() => paintTo(from.row, from.col), HOLD_MS)
  }

  const click = (e: MouseEvent) => {
    const slot = slotOf(e)
    // The click that ends a drag has already been painted. Keyboard clicks have detail 0.
    if (!slot || (painted.current && e.detail > 0)) return
    onPick(slot)
  }

  const key = (e: KeyboardEvent) => {
    const slot = slotOf(e)
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]
    const from = find(slot)
    if (!step || !from || !slot) return
    e.preventDefault()
    let row = from.row + step[0]
    let col = from.col + step[1]
    while (grid.slots[row]?.[col] === null) {
      row += step[0]
      col += step[1]
    }
    const to = grid.slots[row]?.[col]
    if (!to) return
    if (e.shiftKey && paint) {
      const next = new Set(paint.selected)
      if (next.has(slot)) next.add(to)
      else next.delete(to)
      paint.onChange(next)
    }
    table.current?.querySelector<HTMLElement>(`[data-slot="${to}"]`)?.focus()
  }

  return (
    <div className="time-grid-box">
      <table
        ref={table}
        className="time-grid"
        role="grid"
        aria-label={label}
        onPointerDown={down}
        onClick={click}
        onKeyDown={key}
        onContextMenu={(e) => paint && slotOf(e) && e.preventDefault()}
      >
        <thead>
          <tr>
            <td />
            {grid.days.map((d) => (
              <th key={d.key} scope="col">
                {formatDay(d.sample).replace(', ', ',\n')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.times.map((t, row) => (
            <tr key={t.key} className={t.gap ? 'gap' : undefined}>
              <th scope="row">{formatTime(t.sample)}</th>
              {grid.slots[row].map((slot, col) => {
                if (!slot) return <td key={col} className="time-none" />
                const c = cell(slot)
                return (
                  <td key={col}>
                    <button
                      type="button"
                      className={`time-slot${c.className ? ` ${c.className}` : ''}`}
                      style={c.style}
                      data-slot={slot}
                      tabIndex={slot === tabSlot ? 0 : -1}
                      aria-pressed={c.pressed}
                      aria-label={`${formatDay(slot)}, ${formatTime(slot)}. ${c.say}`}
                      onFocus={() => {
                        setTabSlot(slot)
                        if (!paint) onPick(slot)
                      }}
                    >
                      {c.text}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
