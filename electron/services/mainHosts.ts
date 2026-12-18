import type * as GitHost from '../git/gitHost'
import type * as CustomizationsHost from './customizations'
import { closeLocalWorkspaceFileSearch } from './localFileSearch'
import type { PtyHost } from './ptyHost'

type PtyHostInstance = InstanceType<typeof PtyHost>

let customizationsHostPromise: Promise<typeof CustomizationsHost> | null = null
let gitHostPromise: Promise<typeof GitHost> | null = null
let ptyHostPromise: Promise<PtyHostInstance> | null = null

export async function getCustomizationsHost(): Promise<typeof CustomizationsHost> {
  customizationsHostPromise ??= import('./customizations')
  return customizationsHostPromise
}

export async function getGitHost(): Promise<typeof GitHost> {
  gitHostPromise ??= import('../git/gitHost')
  return gitHostPromise
}

export function hasGitHost(): boolean {
  return Boolean(gitHostPromise)
}

export async function getPtyHost(): Promise<PtyHostInstance> {
  ptyHostPromise ??= import('./ptyHost').then((m) => m.ptyHost)
  return ptyHostPromise
}

export function hasPtyHost(): boolean {
  return Boolean(ptyHostPromise)
}

export function destroyLocalSearchHosts(closeConnection = false): void {
  void closeLocalWorkspaceFileSearch(closeConnection)
}
