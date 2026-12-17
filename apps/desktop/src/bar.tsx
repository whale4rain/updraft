import { StrictMode, useEffect, useLayoutEffect, useReducer, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe } from '@updraft/intent'
import { spokenLine, voiceCommand } from '@updraft/voice'
import type { StateMessage } from '../electron/bridge.js'
import { activeIntent, initialView, reduce, stateWord, statusWords, upcoming, type View } from './state.js'
import { VoiceMode, type VoicePhase } from './voice.js'
import './bar.css'

const VOICE_WORDS: Record<VoicePhase, string> = {
  off: '',
  starting: 'Starting the microphone…',
  listening: 'Listening',
  hearing: 'Hearing you',
  thinking: 'Got it',
  speaking: 'Speaking',
}

function busy(view: View): boolean {
  return !['idle', 'done', 'error'].includes(view.status)
}

/**
 * The floating bar: type or talk to Updraft, and see the one step that needs
 * you above it. It sits at the bottom of the screen, can be dragged anywhere,
 * and grows upward only when there is something to show.
 */
function Bar() {
  const [view, dispatch] = useReducer(reduce, initialView)
  const [text, setText] = useState('')
  const [key, setKey] = useState('')
  const [keyProblem, setKeyProblem] = useState('')
  const [phase, setPhase] = useState<VoicePhase>('off')
  const [level, setLevel] = useState(0)
  const [caption, setCaption] = useState('')
  const [dismissed, setDismissed] = useState<number>(-1)
  const wrap = useRef<HTMLDivElement>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const voice = useRef<VoiceMode | undefined>(undefined)

  useEffect(() => {
    const mode = new VoiceMode(window.updraft, {
      phase: setPhase,
      level: setLevel,
      problem: setCaption,
      heard: said => {
        setCaption(`“${said}”`)
        const current = viewRef.current
        const ready = activeIntent(current)
        const command = voiceCommand(said, { status: current.status, ready: ready?.state === 'ready', human: current.lease === 'human' })
        if (command.kind === 'go' && ready) window.updraft.go(ready.id)
        else if (command.kind === 'cancel') window.updraft.cancel(ready?.id)
        else if (command.kind === 'stop') window.updraft.stop()
        else if (command.kind === 'resume') window.updraft.resume()
        else if (command.kind === 'tell') window.updraft.tell(command.text)
      },
    })
    voice.current = mode
    // A mirror of the view that is current the moment a message arrives, before React renders.
    let mirror = initialView
    const take = (message: StateMessage) => {
      dispatch(message)
      mirror = reduce(mirror, message)
      if (message.type !== 'loop' || !mode.on) return
      const line = spokenLine(message.event, activeIntent(mirror))
      if (line) void mode.say(line)
    }
    const off = window.updraft.onState(take)
    void window.updraft.hello().then(take)
    return () => {
      off()
      void mode.stop()
    }
  }, [])

  useLayoutEffect(() => {
    const element = wrap.current
    if (!element) return
    const observer = new ResizeObserver(() => window.updraft.barSize(element.offsetWidth, element.offsetHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const active = activeIntent(view)
  const next = upcoming(view)
  const running = busy(view)
  const waitingGo = active?.state === 'ready' && view.status === 'waiting-go'
  const lastLine = view.lines.at(-1)
  const answer = !running && lastLine?.from === 'agent' && lastLine.id !== dismissed ? lastLine : undefined
  const asking = view.status === 'asking' && lastLine?.from === 'agent' ? lastLine : undefined

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (active?.state === 'ready') {
        window.updraft.cancel(active.id)
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const send = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim()) return
    window.updraft.tell(text.trim())
    setText('')
  }
  const saveKey = async (event: FormEvent) => {
    event.preventDefault()
    const ok = await window.updraft.setKey(key)
    setKey('')
    setKeyProblem(ok ? '' : 'This computer has no keychain to keep the key safely; set DEEPSEEK_API_KEY instead.')
  }
  const toggleVoice = () => {
    const mode = voice.current
    if (!mode) return
    setCaption('')
    void (mode.on ? mode.stop() : mode.start())
  }

  let card: ReactElement | undefined
  if (view.needsKey) {
    card = (
      <form className="card" onSubmit={event => { void saveKey(event) }}>
        <p className="card-line"><b>Add your DeepSeek key</b> to start. It stays on this computer, in its keychain.</p>
        <div className="card-row">
          <label className="visually-hidden" htmlFor="key">DeepSeek key</label>
          <input id="key" className="field" type="password" value={key} onChange={event => setKey(event.target.value)} placeholder="sk-…" autoComplete="off" />
          <button type="submit" className="button button-go" disabled={!key.trim()}>Save</button>
          {view.status === 'error' && <button type="button" className="button" onClick={() => dispatch({ type: 'key', needsKey: false })}>Not now</button>}
        </div>
        {keyProblem && <p className="card-why">{keyProblem}</p>}
      </form>
    )
  } else if (view.lease === 'human' || view.status === 'paused') {
    card = (
      <section className="card" aria-live="polite">
        <p className="card-line"><b>You have the computer.</b> Updraft waits until you stop for two seconds.</p>
        <div className="card-row card-actions"><button type="button" className="button" onClick={() => window.updraft.resume()}>Go on now</button></div>
      </section>
    )
  } else if (active) {
    card = (
      <section className={`card card-${active.state}${waitingGo ? ' card-needs-you' : ''}`} aria-live="polite">
        <p className="card-line">
          {waitingGo && <span className="dot dot-you" aria-hidden="true" />}
          <b>{waitingGo ? 'Ready, waiting for your Go' : stateWord(active)}</b> {describe(active)}
        </p>
        <p className="card-why">
          {active.why}{next.length ? ` · then ${next.length} more` : ''}{waitingGo && active.riskWhy ? ` · waits because ${active.riskWhy}` : ''}
        </p>
        {active.state === 'ready' && (
          <div className="card-row card-actions">
            {waitingGo && <button type="button" className="button button-go" onClick={() => window.updraft.go(active.id)}>Go</button>}
            {waitingGo && active.step.do === 'navigate' && <button type="button" className="button" onClick={() => window.updraft.go(active.id, true)}>Go, and allow this site</button>}
            <button type="button" className="button" onClick={() => window.updraft.cancel(active.id)} aria-label="Cancel this step (Esc)">Cancel · Esc</button>
          </div>
        )}
      </section>
    )
  } else if (asking ?? answer) {
    const line = asking ?? answer
    card = (
      <section className={`card${asking ? ' card-needs-you' : ''}`} aria-live="polite">
        <p className="card-line">{asking && <span className="dot dot-you" aria-hidden="true" />}{line?.text}</p>
        {!asking && line && <div className="card-row card-actions"><button type="button" className="button" onClick={() => setDismissed(line.id)}>Dismiss</button></div>}
      </section>
    )
  } else if (view.status === 'error') {
    card = (
      <section className="card card-needs-you" aria-live="polite">
        <p className="card-line"><span className="dot dot-you" aria-hidden="true" />{statusWords(view)}</p>
        <div className="card-row card-actions"><button type="button" className="button" onClick={() => window.updraft.changeKey()}>Change DeepSeek key</button></div>
      </section>
    )
  }

  const listening = phase !== 'off'
  const placeholder = listening ? VOICE_WORDS[phase] : running ? statusWords(view) : 'Ask Updraft to do something'

  return (
    <div className="wrap" ref={wrap}>
      {card}
      {listening && caption && <p className="caption" aria-live="polite">{caption}</p>}
      <form className="pill" onSubmit={send}>
        <span className="grip" title="Drag to move Updraft">
          <span className={`signal signal-${running ? (waitingGo || view.status === 'asking' ? 'you' : 'work') : 'rest'}`} aria-hidden="true" />
          <span className="name">Updraft</span>
        </span>
        <label className="visually-hidden" htmlFor="say">Tell Updraft</label>
        <input id="say" value={text} onChange={event => setText(event.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false} autoFocus />
        <button
          type="button"
          className={`button button-talk${listening ? ' button-on' : ''}`}
          aria-pressed={listening}
          aria-label={listening ? 'Stop talking to Updraft' : 'Talk to Updraft'}
          onClick={toggleVoice}
          style={listening ? { boxShadow: `0 0 0 ${Math.min(6, Math.round(level * 120))}px var(--agent-wash)` } : undefined}
        >
          {listening ? 'Talking' : 'Talk'}
        </button>
        {running
          ? <button type="button" className="button button-stop" onClick={() => window.updraft.stop()}>Stop</button>
          : <button type="submit" className="button button-go" disabled={!text.trim()}>Send</button>}
        <button type="button" className="button button-quiet" onClick={() => window.updraft.hide()} aria-label="Hide Updraft (Ctrl+Shift+Space brings it back)">Hide</button>
      </form>
    </div>
  )
}

createRoot(document.getElementById('root') ?? document.body).render(<StrictMode><Bar /></StrictMode>)
