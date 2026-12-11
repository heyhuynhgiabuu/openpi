import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveLocalFileRequest } from '../electron/services/localFileResolve'
import { localFileUrl } from '../src/lib/localFileUrl'

const pathOf = (url: string) => new URL(url).searchParams.get('path')

describe('localFileUrl', () => {
  it.each([
    '/Users/me/ws/img.png',
    'C:\\Users\\me\\ws\\img.png',
    'assets/logo.png',
    '/ws/a b/100%#?.png',
  ])('round-trips %s through the query', (p) => {
    const url = localFileUrl(p)
    expect(url.startsWith('localfile:///?path=')).toBe(true)
    expect(pathOf(url)).toBe(p)
  })
})

describe('resolveLocalFileRequest', () => {
  let root: string
  let ws: string
  let outside: string

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'localfile-')))
    ws = path.join(root, 'ws')
    outside = path.join(root, 'outside')
    fs.mkdirSync(path.join(ws, 'assets'), { recursive: true })
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(ws, 'assets', 'logo 100%.png'), 'png')
    fs.writeFileSync(path.join(outside, 'secret.png'), 'secret')
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  const inside = () => path.join(ws, 'assets', 'logo 100%.png')

  it('serves an in-workspace file by absolute path', () => {
    expect(resolveLocalFileRequest(localFileUrl(inside()), ws)).toEqual({
      type: 'file',
      filePath: inside(),
    })
  })

  it('resolves a relative tool path against the workspace', () => {
    expect(resolveLocalFileRequest(localFileUrl('assets/logo 100%.png'), ws)).toEqual({
      type: 'file',
      filePath: inside(),
    })
  })

  it('rejects paths outside the workspace, absolute or via ..', () => {
    const abs = resolveLocalFileRequest(localFileUrl(path.join(outside, 'secret.png')), ws)
    const rel = resolveLocalFileRequest(localFileUrl('../outside/secret.png'), ws)
    expect(abs).toMatchObject({ type: 'error', status: 403 })
    expect(rel).toMatchObject({ type: 'error', status: 403 })
  })

  it('answers 403 for a missing outside path too, so existence outside is not probeable', () => {
    const missing = resolveLocalFileRequest(localFileUrl(path.join(outside, 'nope.png')), ws)
    expect(missing).toMatchObject({ type: 'error', status: 403 })
  })

  it('rejects a symlinked directory that escapes the workspace', () => {
    fs.symlinkSync(outside, path.join(ws, 'link'))
    expect(resolveLocalFileRequest(localFileUrl('link/secret.png'), ws)).toMatchObject({
      type: 'error',
      status: 403,
    })
  })

  it('returns 400 for a missing, NUL-bearing, or unparsable URL instead of throwing', () => {
    for (const url of ['localfile:///', 'localfile:///?path=a%00b', 'not a url']) {
      expect(resolveLocalFileRequest(url, ws)).toMatchObject({ type: 'error', status: 400 })
    }
  })

  it('decodes a malformed escape leniently instead of throwing', () => {
    expect(resolveLocalFileRequest('localfile:///?path=%E0%A4%A', ws)).toMatchObject({
      type: 'error',
      status: 404,
      message: 'File not found',
    })
  })

  it('returns 404 with no workspace, a remote workspace, a directory, or a missing file', () => {
    const noWorkspace = { status: 404, message: 'No active workspace' }
    expect(resolveLocalFileRequest(localFileUrl(inside()), null)).toMatchObject(noWorkspace)
    expect(resolveLocalFileRequest(localFileUrl(inside()), `ssh://host${ws}`)).toMatchObject(
      noWorkspace
    )
    expect(resolveLocalFileRequest(localFileUrl('assets'), ws)).toMatchObject({ status: 404 })
    expect(resolveLocalFileRequest(localFileUrl('nope.png'), ws)).toMatchObject({ status: 404 })
  })

  it('keeps a sibling name that merely starts with .. inside the workspace', () => {
    fs.mkdirSync(path.join(ws, '..drafts'))
    fs.writeFileSync(path.join(ws, '..drafts', 'x.png'), 'png')
    expect(resolveLocalFileRequest(localFileUrl('..drafts/x.png'), ws)).toMatchObject({
      type: 'file',
    })
  })

  it('serves relative paths through a symlinked workspace root', () => {
    const linkedRoot = path.join(root, 'ws-link')
    fs.symlinkSync(ws, linkedRoot)
    expect(resolveLocalFileRequest(localFileUrl('assets/logo 100%.png'), linkedRoot)).toEqual({
      type: 'file',
      filePath: path.join(linkedRoot, 'assets', 'logo 100%.png'),
    })
  })

  it('does not serve a symlinked image file, even one pointing inside', () => {
    fs.symlinkSync(inside(), path.join(ws, 'alias.png'))
    expect(resolveLocalFileRequest(localFileUrl('alias.png'), ws)).toMatchObject({
      type: 'error',
      status: 404,
    })
  })
})
