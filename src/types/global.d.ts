import type { OpenPiAPI } from '../../electron/preload'

export interface OpenPiAttachAPI {
  readonly isLocalSocket?: boolean
  loadToken(): Promise<string | null>
  saveToken(token: string): Promise<void>
  clearToken(): Promise<void>
}

declare global {
  interface Window {
    openpi: OpenPiAPI
    openpiAttach?: OpenPiAttachAPI
  }
}
