import { browserApi } from './browser'
import { eventsApi } from './events'
import { gitApi } from './git'
import { permissionsApi } from './permissions'
import { remoteApi } from './remote'
import { remoteTargetsApi } from './remoteTargets'
import { resourcesApi } from './resources'
import { sessionApi } from './session'
import { terminalApi } from './terminal'

export const api = {
  ...sessionApi,
  ...remoteApi,
  ...remoteTargetsApi,
  ...terminalApi,
  ...gitApi,
  ...permissionsApi,
  ...resourcesApi,
  ...eventsApi,
  browser: browserApi,
} as const
