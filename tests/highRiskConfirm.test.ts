import type { BrowserWindow } from 'electron'
import { dialog } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHighRiskConfirm } from '../electron/services/highRiskConfirm'

vi.mock('electron', () => ({
  dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) },
}))

describe('createHighRiskConfirm', () => {
  // SAFETY: showMessageBox is mocked; only a truthy BrowserWindow reference is needed.
  const win = {} as unknown as BrowserWindow

  afterEach(() => {
    vi.mocked(dialog.showMessageBox).mockClear()
  })

  it('never bridges to Remote PWA when localOnly is true', async () => {
    const openBridgeGate = vi.fn(() => null)
    const confirm = createHighRiskConfirm({
      getMainWindow: () => win,
      openBridgeGate,
      settleBridgeGate: vi.fn(() => true),
    })

    await expect(
      confirm({
        title: 'Add local MCP server',
        message: 'Allow?',
        detail: 'Command: npx --token opaque-secret',
        localOnly: true,
      })
    ).resolves.toBe(true)

    expect(openBridgeGate).not.toHaveBeenCalled()
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('opens remote bridge gate when localOnly is omitted', async () => {
    const openBridgeGate = vi.fn(() => null)
    const confirm = createHighRiskConfirm({
      getMainWindow: () => win,
      openBridgeGate,
      settleBridgeGate: vi.fn(() => true),
    })

    await expect(confirm({ title: 'Trust', message: 'Allow?', detail: 'Details' })).resolves.toBe(
      true
    )
    expect(openBridgeGate).toHaveBeenCalledTimes(1)
  })
})
