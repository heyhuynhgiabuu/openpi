import type { OpenPiAPI } from '../lib/ipc/api'

declare global {
  interface Window {
    openpi: OpenPiAPI
  }
}
