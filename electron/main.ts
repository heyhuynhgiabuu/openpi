import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import { parseElectronStartupMode } from './services/daemonAttachConfig'
import { startEmbeddedMain } from './services/mainEmbedded'
import { runNonEmbeddedMode } from './services/mainNonEmbedded'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
app.setName('OpenPi')
app.setAppUserModelId('dev.openpi.app')

let startupMode: ReturnType<typeof parseElectronStartupMode> | null = null
try {
  startupMode = parseElectronStartupMode(process.argv, process.env)
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  app.exit(1)
}

if (startupMode) {
  if (startupMode.mode === 'embedded') {
    startEmbeddedMain(currentDir)
  } else {
    void runNonEmbeddedMode({ app, currentDir, startupMode })
  }
}
