import { useCallback, useEffect, useReducer, useRef, useState, type FormEvent } from 'react'
import { describe, type Intent } from '@updraft/intent'
import { connect, post, type FrameEvent } from './api.js'
import { Screen } from './Screen.js'
import { activeIntent, initialView, reduce, stateWord, statusWords, upcoming } from './state.js'

export function App() {
  const [view, dispatch] = useReducer(reduce, initialView)
  const [frame, setFrame] = useState<FrameEvent>()
  const [online, setOnline] = useState(false)
  const [text, setText] = useState('')
  const [address, setAddress] = useState('')
  const lines = useRef<HTMLOListElement>(null)

  useEffect(() => connect(dispatch, setFrame, setOnline), [])
  useEffect(() => { setAddress(view.page.url) }, [view.page.url])
  useEffect(() => { lines.current?.lastElementChild?.scrollIntoView({ block: 'end' }) }, [view.lines.length])

  const active = activeIntent(view)
  const next = upcoming(view)
  const running = !['idle', 'done', 'error'].includes(view.status)
  const waitingGo = active?.state === 'ready' && view.status === 'waiting-go'

  const cancel = useCallback((): boolean => {
    if (!active || active.state !== 'ready') return false
    void post('cancel', { id: active.id })
    return true
  }, [active])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && cancel()) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cancel])

  const send = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim()) return
    void post('tell', { text })
    setText('')
  }
  const navigate = (event: FormEvent) => {
    event.preventDefault()
    if (address.trim()) void post('navigate', { url: address.trim() })
  }

  return (
    <div className="app">
      <header className="top">
        <span className="brand">Updraft</span>
        <form className="address" onSubmit={navigate}>
          <label className="visually-hidden" htmlFor="address">Page address</label>
          <input id="address" value={address} onChange={event => setAddress(event.target.value)} placeholder="Page address" spellCheck={false} />
        </form>
        <span className="status" aria-live="polite">
          <span className={`signal signal-${signalOf(view.status, view.lease, online)}`} aria-hidden="true" />
          {online ? statusWords(view) : 'Reconnecting'}
        </span>
        {view.usage && <span className="speed" title={`${view.usage.promptTokens} tokens in, ${view.usage.cachedTokens} cached`}>{(view.usage.ms / 1000).toFixed(1)} s a step · v{view.version}</span>}
      </header>

      <main className="stage">
        <Screen frame={frame} active={active} from={view.cursor} holdMs={view.holdMs} onEscape={cancel} />
        <aside className="side" aria-label="Conversation and steps">
          <ol className="talk" ref={lines}>
            {view.lines.length === 0 && <li className="talk-empty">Say what to do. Updraft shows each step before it runs; press Esc to cancel one, or just use the page yourself.</li>}
            {view.lines.map(line => <li key={line.id} className={`talk-${line.from}`}>{line.text}</li>)}
          </ol>
          <h2 className="side-title">Steps</h2>
          <ol className="steps">
            {[...view.intents].reverse().slice(0, 30).map(intent => <StepRow key={intent.id} intent={intent} />)}
          </ol>
        </aside>
      </main>

      <footer className="dock">
        <section className={`intent${active ? ` intent-${active.state}` : ''}${waitingGo ? ' intent-hold' : ''}`} aria-live="polite">
          {active ? (
            <>
              <p className="intent-line"><b>{stateWord(active)}</b> {describe(active)}</p>
              <p className="intent-why">
                {active.why}
                {active.expect ? ` · expects “${active.expect}”` : ''}
                {active.riskWhy ? ` · ${active.riskWhy}` : ''}
                {next.length ? ` · then ${next.length} more` : ''}
              </p>
            </>
          ) : (
            <p className="intent-line intent-quiet">{view.lease === 'human' ? 'You have the mouse. Updraft waits until you stop for 2 seconds.' : statusWords(view)}</p>
          )}
          <div className="intent-actions">
            {waitingGo && active && (
              <>
                <button type="button" className="button button-go" onClick={() => void post('go', { id: active.id })}>Go</button>
                {active.step.do === 'navigate' && <button type="button" className="button" onClick={() => void post('go', { id: active.id, allowSite: true })}>Go, and allow this site</button>}
              </>
            )}
            {active?.state === 'ready' && <button type="button" className="button button-cancel" onClick={cancel} aria-label="Cancel this step (Esc)">Cancel · Esc</button>}
            {view.lease === 'human' && <button type="button" className="button" onClick={() => void post('resume')}>Go on</button>}
          </div>
        </section>
        <form className="composer" onSubmit={send}>
          <label className="visually-hidden" htmlFor="say">Tell Updraft</label>
          <input id="say" value={text} onChange={event => setText(event.target.value)} placeholder={running ? 'Correct it, or tell it something new' : 'What should Updraft do?'} autoComplete="off" />
          <button type="submit" className="button button-send" disabled={!text.trim()}>Send</button>
          {running && <button type="button" className="button" onClick={() => void post('stop')}>Stop</button>}
        </form>
      </footer>
    </div>
  )
}

function StepRow({ intent }: { intent: Intent }) {
  return (
    <li className={`step step-${intent.state}`}>
      <span className="step-state">{stateWord(intent)}</span>
      <span className="step-what">{describe(intent)}</span>
      {intent.note && intent.state !== 'done' && <span className="step-note">{intent.note}</span>}
    </li>
  )
}

function signalOf(status: string, lease: string, online: boolean): 'off' | 'work' | 'you' | 'rest' {
  if (!online) return 'off'
  if (status === 'waiting-go' || status === 'asking' || status === 'error' || lease === 'human') return 'you'
  if (status === 'thinking' || status === 'acting' || status === 'compacting') return 'work'
  return 'rest'
}
