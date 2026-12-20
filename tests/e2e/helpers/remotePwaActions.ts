import { execFileSync } from 'node:child_process'
import { _electron as electron, expect, type Page } from '@playwright/test'
import { z } from 'zod'
import { buildCleanE2eEnv } from './remotePwaStub'

const gatesResponseSchema = z.object({
  gates: z.array(z.object({ id: z.string(), gateToken: z.string(), kind: z.string().optional() })),
})

export function launchOpenPiForE2e(
  userDataDir: string,
  homeDir: string,
  extraEnv: Record<string, string>
) {
  return electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: buildCleanE2eEnv({
      HOME: homeDir,
      USERPROFILE: homeDir,
      OPENPI_DISABLE_AUTO_UPDATE: '1',
      PI_SKIP_VERSION_CHECK: '1',
      ...extraEnv,
    }),
  })
}

export async function openRemoteSettingsDialog(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'OpenPi Settings' })
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await dialog.getByRole('button', { name: /Remote & Network/ }).click()
  await expect(dialog.getByRole('heading', { name: 'Remote Access (Mobile PWA)' })).toBeVisible({
    timeout: 10_000,
  })
  return dialog
}

export async function enableRemoteAndGetCode(page: Page): Promise<{ port: number; code: string }> {
  const dialog = await openRemoteSettingsDialog(page)
  await dialog.getByRole('switch', { name: 'Remote monitoring' }).click()
  const servingPill = dialog.getByText(/^Serving :\d+$/)
  await expect(servingPill).toBeVisible({ timeout: 10_000 })
  const port = Number(((await servingPill.textContent()) ?? '').replace('Serving :', '').trim())
  expect(port).toBeGreaterThan(0)
  await dialog.getByRole('button', { name: 'Show code' }).click()
  const code = ((await dialog.locator('.osp-remote-code').textContent()) ?? '').trim()
  expect(code).toMatch(/^\d{6}$/)
  await dialog.getByRole('button', { name: 'Close settings' }).click()
  await expect(dialog).toBeHidden()
  return { port, code }
}

export async function openSandboxedPwaWindow(
  app: Awaited<ReturnType<typeof electron.launch>>,
  url: string
): Promise<Page> {
  const [pwaPage] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ BrowserWindow }, targetUrl) => {
      const win = new BrowserWindow({
        width: 412,
        height: 844,
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition: 'pwa-e2e',
        },
      })
      void win.loadURL(targetUrl)
    }, url),
  ])
  return pwaPage
}

export async function assertCustomOtherForbiddenWhenControlOff(
  pwaPage: Page,
  baseUrl: string
): Promise<void> {
  const token = await pwaPage.evaluate(() => localStorage.getItem('openpi-remote-token'))
  expect(token).toBeTruthy()
  const headers = { authorization: `Bearer ${token ?? ''}` }
  const gatesRes = await fetch(`${baseUrl}/api/gates`, { headers })
  expect(gatesRes.status).toBe(200)
  const pendingGate = gatesResponseSchema
    .parse(await gatesRes.json())
    .gates.find((g) => g.kind === 'input')
  expect(pendingGate).toBeDefined()
  const probeRes = await fetch(`${baseUrl}/api/gates/${pendingGate?.id ?? ''}/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl, ...headers },
    body: JSON.stringify({
      gateToken: pendingGate?.gateToken ?? '',
      answers: [{ questionIndex: 0, selected: [], other: 'blocked custom text', skipped: false }],
    }),
  })
  expect(probeRes.status).toBe(403)
  expect(await probeRes.json()).toEqual({ error: 'remote_control_disabled' })
  const stillPendingRes = await fetch(`${baseUrl}/api/gates`, { headers })
  expect(
    gatesResponseSchema
      .parse(await stillPendingRes.json())
      .gates.some((g) => g.id === pendingGate?.id)
  ).toBe(true)
}

export function readGitCommitSnapshot(workspace: string) {
  return {
    subject: execFileSync('git', ['log', '-1', '--format=%s'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim(),
    committed: execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], {
      cwd: workspace,
      encoding: 'utf8',
    }).trim(),
    status: execFileSync('git', ['status', '--porcelain'], {
      cwd: workspace,
      encoding: 'utf8',
    }).replace(/\r?\n$/, ''),
  }
}
