import type { Action } from './state.js'

export interface FrameEvent {
  data: string
  width: number
  height: number
  seq: number
}

export async function post(path: string, body: unknown = {}): Promise<void> {
  await fetch(`/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

/** Follows the server's event stream; reconnects by itself (EventSource does). */
export function connect(onAction: (action: Action) => void, onFrame: (frame: FrameEvent) => void, onOpen: (open: boolean) => void): () => void {
  const source = new EventSource('/api/events')
  const parse = (event: MessageEvent<string>): unknown => JSON.parse(event.data)
  source.addEventListener('open', () => onOpen(true))
  source.addEventListener('error', () => onOpen(false))
  source.addEventListener('frame', event => onFrame(parse(event) as FrameEvent))
  source.addEventListener('loop', event => onAction({ type: 'loop', event: parse(event) as Extract<Action, { type: 'loop' }>['event'] }))
  source.addEventListener('hello', event => onAction({ type: 'hello', ...(parse(event) as Omit<Extract<Action, { type: 'hello' }>, 'type'>) }))
  source.addEventListener('page', event => onAction({ type: 'page', ...(parse(event) as { url: string; title: string }) }))
  source.addEventListener('lease', event => onAction({ type: 'lease', ...(parse(event) as { owner: 'none' | 'agent' | 'human' }) }))
  return () => source.close()
}
