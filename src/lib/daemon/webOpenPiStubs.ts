import type { OpenPiAPI } from '../../../electron/preload'
import type { AppUpdateStatus, WorkbenchContextPayload } from '../ipc'

const noop = () => {}
const noopUnsub = () => noop
const unavailable = (label: string) => async () => {
  throw new Error(`${label} is not available in Web mode yet`)
}

const IDLE_UPDATE: AppUpdateStatus = {
  state: 'idle',
  currentVersion: '',
  latestVersion: null,
  releaseUrl: null,
  checkedAt: null,
  error: null,
}

const EMPTY_CONTEXT: WorkbenchContextPayload = {
  visibleFile: null,
  visibleFileAbs: null,
  terminalOutput: null,
}

export function createWebDesktopStubs() {
  return {
    sendPrompt: unavailable('Legacy prompt channel'),
    exportSessionBundle: unavailable('Session bundle export'),
    revealFile: unavailable('Reveal in file manager'),
    playSoundEffect: async () => undefined,
    checkPiUpdate: async () => ({
      currentVersion: '',
      latestVersion: null,
      packageName: null,
      updateAvailable: false,
      checkedAt: new Date().toISOString(),
      error: 'Updates are managed on the daemon host.',
    }),
    installPiUpdate: unavailable('Pi update install'),
    getOutputBuffer: async () => [],
    onOutputAppend: noopUnsub,
    onRemoteSessionStatus: noopUnsub,
    onRemoteSessionUpdate: noopUnsub,
    onArtifactUpdate: noopUnsub,
    onFileFindShortcut: noopUnsub,
    onSessionError: noopUnsub,
    remoteStatus: async () => ({
      enabled: false,
      port: null,
      controlEnabled: false,
      devices: [],
    }),
    remoteSetEnabled: unavailable('Remote host controls'),
    remoteSetControlEnabled: unavailable('Remote host controls'),
    remoteBeginPairing: unavailable('Remote pairing'),
    remoteCancelPairing: async () => undefined,
    remoteRevokeDevice: unavailable('Device revocation'),
    appUpdate: {
      check: async () => IDLE_UPDATE,
      openRelease: async () => undefined,
      install: unavailable('App update'),
      onStatus: noopUnsub,
    },
    workbenchContext: {
      update: noop,
      get: async () => EMPTY_CONTEXT,
      onChange: noopUnsub,
    },
  } satisfies Partial<OpenPiAPI>
}
