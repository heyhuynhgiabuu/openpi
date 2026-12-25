// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileLivePreviews } from '../src/components/mobile/MobileLivePreviews'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { DevPreviewListResult } from '../src/lib/ipc/devPreview'

afterEach(() => {
  cleanup()
  resetRuntimeCapabilities()
  vi.unstubAllGlobals()
})

describe('MobileLivePreviews', () => {
  it('renders top-level target=_blank rel=noopener noreferrer links and supports register/remove', async () => {
    let data: DevPreviewListResult = {
      enabled: true,
      baseDomain: 'hbuu.tech',
      previewPort: 8790,
      items: [
        {
          slug: 'web',
          port: 5173,
          label: 'Web App',
          cwd: '/repo',
          createdAt: '2026-12-25T00:00:00.000Z',
          url: 'https://p-web.hbuu.tech',
        },
      ],
    }
    const list = vi.fn(async () => data)
    const register = vi.fn(async (input: { slug: string; port: number; label?: string }) => {
      const next = {
        slug: input.slug,
        port: input.port,
        label: input.label ?? input.slug,
        cwd: '/repo',
        createdAt: '2026-12-25T00:01:00.000Z',
        url: `https://p-${input.slug}.hbuu.tech`,
      }
      data = { ...data, items: [...data.items, next] }
      return next
    })
    const remove = vi.fn(async (slug: string) => {
      data = { ...data, items: data.items.filter((i) => i.slug !== slug) }
      return { ok: true, slug }
    })

    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    vi.stubGlobal('openpi', { devPreview: { list, register, remove } })

    render(() => <MobileLivePreviews cwd="/repo" />)
    const link = (await screen.findByRole('link', { name: /Open/i })) as HTMLAnchorElement
    expect(link.href).toBe('https://p-web.hbuu.tech/')
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')

    fireEvent.input(screen.getByLabelText('Preview slug'), { target: { value: 'api' } })
    fireEvent.input(screen.getByLabelText('Dev server port'), { target: { value: '3000' } })
    flush()
    const form = screen.getByRole('button', { name: /Register/i }).closest('form')
    if (!form) throw new Error('Expected register form')
    fireEvent.submit(form)
    await waitFor(() =>
      expect(register).toHaveBeenCalledWith({
        slug: 'api',
        port: 3000,
        label: undefined,
        cwd: '/repo',
      })
    )

    const removeBtn = screen.getByLabelText('Remove web') as HTMLButtonElement
    await waitFor(() => expect(removeBtn.disabled).toBe(false))
    fireEvent.click(removeBtn)
    await waitFor(() => expect(remove).toHaveBeenCalledWith('web'))
  })

  it('hides register and remove controls when controlEnabled is false', async () => {
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: false })
    vi.stubGlobal('openpi', {
      devPreview: {
        list: vi.fn(async () => ({
          enabled: true,
          baseDomain: 'hbuu.tech',
          previewPort: 8790,
          items: [
            {
              slug: 'web',
              port: 5173,
              label: 'Web App',
              cwd: null,
              createdAt: '2026-12-25T00:00:00.000Z',
              url: 'https://p-web.hbuu.tech',
            },
          ],
        })),
        register: vi.fn(),
        remove: vi.fn(),
      },
    })

    render(() => <MobileLivePreviews cwd="/repo" />)
    await screen.findByRole('link', { name: /Open/i })
    expect(screen.queryByRole('button', { name: /Register/i })).toBeNull()
    expect(screen.queryByLabelText('Remove web')).toBeNull()
  })
})
