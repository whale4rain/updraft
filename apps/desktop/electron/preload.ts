import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CHANNELS, type SpeechMessage, type StateMessage, type UpdraftBridge } from './bridge.js'

/**
 * The only way Updraft's windows reach the main process: a few named calls
 * with plain arguments. Context isolation and the sandbox stay on; nothing
 * else of Electron or Node is exposed.
 */

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '')

const bridge: UpdraftBridge = {
  hello: () => ipcRenderer.invoke(CHANNELS.hello),
  tell: value => ipcRenderer.send(CHANNELS.tell, text(value, 8_000)),
  cancel: id => ipcRenderer.send(CHANNELS.cancel, typeof id === 'string' ? id : undefined),
  go: (id, allowSite) => ipcRenderer.send(CHANNELS.go, text(id, 100), allowSite === true),
  resume: () => ipcRenderer.send(CHANNELS.resume),
  stop: () => ipcRenderer.send(CHANNELS.stop),
  barSize: (width, height) => ipcRenderer.send(CHANNELS.barSize, Number(width) || 0, Number(height) || 0),
  hide: () => ipcRenderer.send(CHANNELS.hide),
  quit: () => ipcRenderer.send(CHANNELS.quit),
  setKey: key => ipcRenderer.invoke(CHANNELS.setKey, text(key, 400)),
  changeKey: () => ipcRenderer.send(CHANNELS.changeKey),
  openScreenSettings: () => ipcRenderer.send(CHANNELS.openScreenSettings),
  transcribe: wav => ipcRenderer.invoke(CHANNELS.transcribe, wav instanceof Uint8Array ? wav : new Uint8Array()),
  speak: value => ipcRenderer.invoke(CHANNELS.speak, text(value, 4_000)),
  stopSpeaking: () => ipcRenderer.send(CHANNELS.stopSpeaking),
  frame: (jpeg, width, height) => ipcRenderer.send(CHANNELS.frame, jpeg instanceof Uint8Array ? jpeg : new Uint8Array(), Number(width) || 0, Number(height) || 0),
  captureFailed: message => ipcRenderer.send(CHANNELS.captureFailed, text(message, 500)),
  onState(listener) {
    const handler = (_event: IpcRendererEvent, message: StateMessage) => listener(message)
    ipcRenderer.on(CHANNELS.state, handler)
    return () => { ipcRenderer.off(CHANNELS.state, handler) }
  },
  onSpeech(listener) {
    const handler = (_event: IpcRendererEvent, message: SpeechMessage) => listener(message)
    ipcRenderer.on(CHANNELS.speech, handler)
    return () => { ipcRenderer.off(CHANNELS.speech, handler) }
  },
}

contextBridge.exposeInMainWorld('updraft', bridge)
