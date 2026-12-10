export interface AfterPackContext {
  electronPlatformName: string
  arch: number | string
  appOutDir: string
  packager: {
    appInfo: {
      productFilename: string
    }
  }
}

export interface PruneResult {
  kept: string[]
  removed: string[]
}

export interface PruneNativePrebuildsHook {
  (context: AfterPackContext): Promise<void>
  allowedPiEnvDirs: (platform: string, arch: number | string) => string[]
  archivePiEnvDaemons: (binDir: string, outDir: string) => string[]
  prunePiEnvBinsDir: (binDir: string, platform: string, arch: number | string) => PruneResult
  resolvePiEnvBinDir: (context: AfterPackContext) => string
  resolvePiEnvDaemonsDir: (context: AfterPackContext) => string
}

declare const afterPack: PruneNativePrebuildsHook
export default afterPack
