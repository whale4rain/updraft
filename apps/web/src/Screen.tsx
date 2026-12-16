import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from 'react'
import type { Intent } from '@updraft/intent'
import { describe } from '@updraft/intent'
import type { FrameEvent } from './api.js'
import { post } from './api.js'
import { fitRect } from './state.js'

interface Props {
  frame: FrameEvent | undefined
  active: Intent | undefined
  /** Where the agent's cursor was before this intent. */
  from: { x: number; y: number } | undefined
  holdMs: number
  /** Esc with a Ready intent cancels it instead of reaching the page. */
  onEscape: () => boolean
}

/**
 * The live page. Pink is always the agent: its target box, its path and its
 * ghost cursor, which glides to the target during the Ready hold. Clicks,
 * wheels and keys here go to the page and take the input from the agent.
 */
export function Screen({ frame, active, from, holdMs, onEscape }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [ghost, setGhost] = useState<{ x: number; y: number; ms: number } | undefined>()
  const wheel = useRef<{ x: number; y: number; dx: number; dy: number; timer?: number }>({ x: 0, y: 0, dx: 0, dy: 0 })

  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const target = active?.target?.box
  const centre = target ? { x: target.x + target.width / 2, y: target.y + target.height / 2 } : undefined
  const glideKey = active && centre ? `${active.id}:${active.state === 'ready' ? 'r' : 'x'}` : ''
  useEffect(() => {
    if (!centre || !active) return
    const start = from ?? { x: centre.x - 120, y: centre.y + 80 }
    // Jump to the start without a transition, then glide to the target.
    setGhost({ ...start, ms: 0 })
    const frameId = requestAnimationFrame(() => setGhost({ ...centre, ms: active.state === 'ready' ? Math.max(180, holdMs) : 120 }))
    return () => cancelAnimationFrame(frameId)
  }, [glideKey])

  const width = frame?.width ?? 1280
  const height = frame?.height ?? 800
  const fit = fitRect(size, { width, height })

  const at = (event: { clientX: number; clientY: number }): { x: number; y: number } | undefined => {
    const rect = box.current?.getBoundingClientRect()
    if (!rect || !fit.width) return undefined
    const x = (event.clientX - rect.left - fit.x) / fit.width
    const y = (event.clientY - rect.top - fit.y) / fit.height
    return x < 0 || y < 0 || x > 1 || y > 1 ? undefined : { x, y }
  }

  const onClick = (event: MouseEvent) => {
    const point = at(event)
    box.current?.focus()
    if (point) void post('input', { kind: 'click', ...point, clickCount: event.detail === 2 ? 2 : 1 })
  }
  const onWheel = (event: WheelEvent) => {
    const point = at(event)
    if (!point) return
    const pending = wheel.current
    pending.x = point.x
    pending.y = point.y
    pending.dx += event.deltaX
    pending.dy += event.deltaY
    if (pending.timer !== undefined) return
    pending.timer = window.setTimeout(() => {
      void post('input', { kind: 'wheel', x: pending.x, y: pending.y, deltaX: pending.dx, deltaY: pending.dy })
      wheel.current = { x: 0, y: 0, dx: 0, dy: 0 }
    }, 80)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && onEscape()) {
      event.preventDefault()
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      if (event.key.length === 1) {
        event.preventDefault()
        void post('input', { kind: 'key', key: `${event.ctrlKey ? 'Control+' : ''}${event.metaKey ? 'Meta+' : ''}${event.altKey ? 'Alt+' : ''}${event.key}` })
      }
      return
    }
    event.preventDefault()
    if (event.key.length === 1) void post('input', { kind: 'text', text: event.key })
    else void post('input', { kind: 'key', key: event.key })
  }

  return (
    <div
      ref={box}
      className="screen"
      tabIndex={0}
      role="application"
      aria-label="Live page. Click or type here to take over from Updraft."
      onClick={onClick}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
    >
      {frame ? (
        <img
          className="frame"
          alt={active ? `Live page; Updraft is about to: ${describe(active)}` : 'Live page'}
          src={`data:image/jpeg;base64,${frame.data}`}
          style={{ left: fit.x, top: fit.y, width: fit.width, height: fit.height }}
          draggable={false}
        />
      ) : (
        <p className="screen-empty">Starting the browser…</p>
      )}
      <svg
        className="overlay"
        viewBox={`0 0 ${width} ${height}`}
        style={{ left: fit.x, top: fit.y, width: fit.width, height: fit.height }}
        aria-hidden="true"
      >
        {active && target && (
          <g className={`aim aim-${active.state}${active.risk === 'high' ? ' aim-risky' : ''}`}>
            {from && <path d={`M ${from.x} ${from.y} Q ${(from.x + centre!.x) / 2} ${Math.min(from.y, centre!.y) - 40} ${centre!.x} ${centre!.y}`} className="aim-path" />}
            <rect x={target.x - 4} y={target.y - 4} width={target.width + 8} height={target.height + 8} rx={7} className="aim-box" />
            <foreignObject x={Math.max(0, Math.min(width - 320, target.x - 4))} y={target.y + target.height + 10 > height - 40 ? target.y - 40 : target.y + target.height + 10} width={320} height={34}>
              <span className="aim-label">{describe(active)}</span>
            </foreignObject>
          </g>
        )}
        {ghost && active && (
          <g className="ghost" style={{ transform: `translate(${ghost.x}px, ${ghost.y}px)`, transitionDuration: `${ghost.ms}ms` }}>
            <path d="M0 0 L0 22 L6 16 L10 26 L14 24 L10 15 L18 15 Z" />
          </g>
        )}
      </svg>
    </div>
  )
}
