import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import { defineExtension, defineTool, Harness, MemoryStorage } from '@earendil-works/pi-durable'
import { obj } from '@earendil-works/pi-schema'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { createMultiHarnessEnvironment } from '../electron/pi/durable/multiHarnessSetup'
import { TOOL_SEARCH_EXTENSION_NAME } from '../electron/pi/durable/toolSearch'

const dirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** Minimal valid 2x2 24-bit uncompressed BMP (70 bytes). */
function makeBmp2x2(): Buffer {
  const buf = Buffer.alloc(70)
  buf.write('BM', 0, 'ascii')
  buf.writeUInt32LE(70, 2)
  buf.writeUInt32LE(54, 10)
  buf.writeUInt32LE(40, 14)
  buf.writeInt32LE(2, 18)
  buf.writeInt32LE(2, 22)
  buf.writeUInt16LE(1, 26)
  buf.writeUInt16LE(24, 28)
  buf.writeUInt32LE(16, 34)
  return buf
}

function makeVisionFaux() {
  const faux = fauxProvider({ models: [{ id: 'faux-vision', input: ['text', 'image'] }] })
  const models = createModels()
  models.setProvider(faux.provider)
  return {
    faux,
    models,
    modelRef: { provider: faux.getModel().provider, modelId: faux.getModel().id },
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('durable image processor wiring (headless)', () => {
  it('converts a .bmp via read on openMultiDurableHarness without browserAgent', async () => {
    const ws = makeTempDir('openpi-read-bmp-')
    const bmpPath = path.join(ws, 'sample.bmp')
    writeFileSync(bmpPath, makeBmp2x2())

    const { faux, models, modelRef } = makeVisionFaux()
    const seen: TranscriptContext[] = []
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('read', { path: bmpPath }, { id: 'r1' })], {
        stopReason: 'toolUse',
      }),
      (context) => {
        seen.push(context)
        return fauxAssistantMessage([fauxText('read ok')], { stopReason: 'stop' })
      },
    ])
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      useLocalDaemon: false,
      codemode: false,
      policy: false,
    })
    try {
      const conv = await harness.createConversation({ cwd: ws, model: modelRef })
      await harness.prompt(conv.conversationId, 'inspect sample.bmp', 'req-bmp')
      await harness.waitIdle()
      const toolResult = seen[0]?.messages.find((m) => m.role === 'toolResult')
      expect(toolResult?.role).toBe('toolResult')
      if (toolResult?.role === 'toolResult') {
        expect(toolResult.isError).toBe(false)
        expect(toolResult.content).toContainEqual(
          expect.objectContaining({ type: 'image', mimeType: 'image/png' })
        )
        expect(JSON.stringify(toolResult.content)).not.toContain('no image processor is configured')
      }
    } finally {
      await harness.close()
    }
  })

  it('fits tool-output BMP images via fit-images without browserAgent in createMultiHarnessEnvironment', async () => {
    const bmpBase64 = makeBmp2x2().toString('base64')
    const { faux, models, modelRef } = makeVisionFaux()
    const seen: TranscriptContext[] = []
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('emit_bmp', {}, { id: 'e1' })], {
        stopReason: 'toolUse',
      }),
      (context) => {
        seen.push(context)
        return fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' })
      },
    ])
    const env = createMultiHarnessEnvironment(
      {
        storage: new MemoryStorage(),
        models,
        useLocalDaemon: false,
        policy: false,
      },
      () => null,
      BACKGROUND_CONTEXT
    )
    await env.installCodingTools()
    env.registry.install(
      defineExtension({
        name: 'test.emit_bmp',
        tools: [
          defineTool({
            name: 'emit_bmp',
            description: 'Return a raw BMP image block.',
            parameters: obj({}),
            execute: async () => ({
              output: [{ type: 'image', data: bmpBase64, mimeType: 'image/bmp' }],
            }),
          }),
        ],
      })
    )
    const harness = await Harness.open(
      new MemoryStorage(),
      { models, registry: env.registry },
      BACKGROUND_CONTEXT
    )
    try {
      const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: modelRef } })
      const sub = await conv.submit({ type: 'input', content: 'run emit_bmp' }, BACKGROUND_CONTEXT)
      await sub.wait(BACKGROUND_CONTEXT)
      const toolResult = seen[0]?.messages.find((m) => m.role === 'toolResult')
      expect(toolResult?.role).toBe('toolResult')
      if (toolResult?.role === 'toolResult') {
        expect(toolResult.isError).toBe(false)
        expect(toolResult.content).toContainEqual(
          expect.objectContaining({ type: 'image', mimeType: 'image/png' })
        )
        expect(JSON.stringify(toolResult.content)).toContain(
          'Converted from image/bmp to image/png.'
        )
      }
    } finally {
      await harness.close(BACKGROUND_CONTEXT)
      await env.envController.close()
    }
  })

  it('installs fit-images in createMultiHarnessEnvironment even without browserAgent', async () => {
    const env = createMultiHarnessEnvironment(
      {
        storage: new MemoryStorage(),
        models: createModels(),
        useLocalDaemon: false,
        policy: false,
      },
      () => null,
      BACKGROUND_CONTEXT
    )
    await env.installCodingTools()
    await env.installDesktopTools()
    const names = env.registry
      .snapshot()
      .installed()
      .map((ext) => ext.name)
    expect(names).toContain('fit-images')
    expect(names).toContain(TOOL_SEARCH_EXTENSION_NAME)
  })
})
