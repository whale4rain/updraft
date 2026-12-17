/// <reference types="vite/client" />
import type { UpdraftBridge } from '../electron/bridge.js'

declare global {
  interface Window {
    updraft: UpdraftBridge
  }
}
