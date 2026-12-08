interface PrunePrebuildsResult {
  kept: string[]
  removed: string[]
}

interface PruneBetterSqliteHook {
  (context: {
    appOutDir: string
    electronPlatformName: string
    arch: number | string
    packager: { appInfo: { productFilename: string } }
  }): Promise<void>
  allowedPrebuilds: (platform: string, arch: number | string) => string[]
  allowedPiEnvDirs: (platform: string, arch: number | string) => string[]
  prunePrebuildsDir: (
    prebuildsDir: string,
    platform: string,
    arch: number | string
  ) => PrunePrebuildsResult
  prunePiEnvBinsDir: (
    binDir: string,
    platform: string,
    arch: number | string
  ) => PrunePrebuildsResult
  resolvePrebuildsDir: (context: {
    appOutDir: string
    electronPlatformName: string
    arch: number | string
    packager: { appInfo: { productFilename: string } }
  }) => string
  resolvePiEnvBinDir: (context: {
    appOutDir: string
    electronPlatformName: string
    arch: number | string
    packager: { appInfo: { productFilename: string } }
  }) => string
}

declare const afterPack: PruneBetterSqliteHook
export = afterPack
