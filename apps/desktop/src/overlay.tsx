import { StrictMode, useEffect, useReducer } from 'react'
import { createRoot } from 'react-dom/client'
import { describe } from '@updraft/intent'
import { activeIntent, initialView, reduce, stateWord } from './state.js'
import './overlay.css'

/**
 * The see-through layer over the whole screen. It never takes a click: it
 * shows where the agent is going before it gets there (its cursor, its target
 * and what it will do), and a soft glow at the screen's edges while the agent
 * has the screen.
 */
function Overlay() {
  const [view, dispatch] = useReducer(reduce, initialView)
  useEffect(() => {
    const off = window.updraft.onState(dispatch)
    void window.updraft.hello().then(dispatch)
    return off
  }, [])

  const active = activeIntent(view)
  const working = ['thinking', 'acting', 'waiting-go', 'compacting'].includes(view.status)
  const human = view.lease === 'human' || view.status === 'paused'
  // Boxes are in the display's points; the window may sit lower (the menu bar on a Mac).
  const ox = view.origin?.x ?? 0
  const oy = view.origin?.y ?? 0
  const raw = active?.target?.box
  const box = raw ? { x: raw.x - ox, y: raw.y - oy, width: raw.width, height: raw.height } : undefined
  const rest = view.cursor ?? view.bar
  const aim = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : rest ? { x: rest.x - ox, y: rest.y - oy } : undefined
  const glide = active?.state === 'ready' ? Math.max(view.holdMs, 160) : 200
  const waitingGo = active?.state === 'ready' && view.status === 'waiting-go'

  return (
    <>
      <div className={`edge${working && !human ? ' edge-on' : ''}${view.status === 'thinking' ? ' edge-thinking' : ''}`} aria-hidden="true" />
      {box && active && !human && (
        <div
          className={`target target-${active.state}${active.risk !== 'low' ? ' target-risky' : ''}`}
          style={{ left: box.x - 4, top: box.y - 4, width: box.width + 8, height: box.height + 8 }}
          aria-hidden="true"
        />
      )}
      {aim && working && !human && (
        <div className="cursor" style={{ transform: `translate(${aim.x}px, ${aim.y}px)`, transitionDuration: `${glide}ms` }}>
          <svg width="22" height="26" viewBox="0 0 22 26" aria-hidden="true">
            <path d="M2 2 L2 21 L7.5 16 L11 24 L14.5 22.5 L11 15 L19 15 Z" />
          </svg>
          {active && (
            <p className={`chip chip-${active.state}`} role="status">
              <b>{waitingGo ? 'Waiting for your Go' : stateWord(active)}</b> {describe(active)}
              {active.state === 'ready' && !waitingGo && view.holdMs > 0 && <span className="hold" style={{ animationDuration: `${view.holdMs}ms` }} key={active.id} />}
            </p>
          )}
        </div>
      )}
    </>
  )
}

createRoot(document.getElementById('root') ?? document.body).render(<StrictMode><Overlay /></StrictMode>)
