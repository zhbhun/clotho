// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getPluginDirectory } from './plugin-directory'

const plugin = {
  name: 'superpowers',
  displayName: 'Superpowers',
  description: 'Skills for development',
  version: '7.0.2',
  category: 'developer-tools',
  source: { type: 'directory' },
  license: 'MIT',
}
let dir: string
let file: string
const fetchMock = vi.fn<typeof fetch>()

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'clotho-plugin-directory-'))
  file = path.join(dir, 'plugins', 'index.json')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => Response.json([plugin]))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

async function seed(value: unknown = [plugin]) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(value))
}

describe('plugin directory', () => {
  it('prefetches a missing cache and shares the successful update across callers until restart', async () => {
    expect(await getPluginDirectory('cache', dir)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    const entries = await getPluginDirectory('prefetch', dir)
    expect(entries).toEqual([
      {
        pluginId: 'superpowers@anthropic-plugin-directory',
        name: 'superpowers',
        displayName: 'Superpowers',
        description: plugin.description,
        version: '7.0.2',
        marketplaceName: 'anthropic-plugin-directory',
        category: 'developer-tools',
      },
    ])
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([plugin])
    expect(fetchMock).toHaveBeenCalledWith(
      'https://github.com/zhbhun/clotho-data/raw/refs/heads/main/lib/plugins/index.json',
      { signal: expect.any(AbortSignal) },
    )
    await Promise.all([getPluginDirectory('refresh', dir), getPluginDirectory('refresh', dir)])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.resetModules()
    const restarted = await import('./plugin-directory')
    await restarted.getPluginDirectory('refresh', dir)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('uses existing cache at home, but refreshes it on the first list open', async () => {
    await seed()
    await getPluginDirectory('prefetch', dir)
    expect(fetchMock).not.toHaveBeenCalled()
    const latest = { ...plugin, category: 'productivity', version: '8.0.0' }
    fetchMock.mockResolvedValue(Response.json([latest]))
    expect(await getPluginDirectory('refresh', dir)).toMatchObject([
      { category: 'productivity', version: '8.0.0' },
    ])
    await getPluginDirectory('refresh', dir)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([latest])
  })

  it('joins an in-flight home prefetch when the list opens', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const home = getPluginDirectory('prefetch', dir)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const list = getPluginDirectory('refresh', dir)
    await new Promise((resolve) => setImmediate(resolve))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    finish(Response.json([plugin]))
    expect(await home).toEqual(await list)
  })

  it.each([
    () => Promise.reject(new Error('offline')),
    async () => new Response('unavailable', { status: 503 }),
    async () => new Response('{'),
    async () => Response.json({ plugins: [] }),
    async () => Response.json([{ ...plugin, name: '../../bad' }]),
    async () => Response.json([plugin, plugin]),
  ])(
    'preserves cached data after a failed update and retries on the next open (%#)',
    async (fail) => {
      await seed()
      fetchMock.mockImplementationOnce(fail)
      await expect(getPluginDirectory('refresh', dir)).rejects.toThrow()
      expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([plugin])
      expect(await getPluginDirectory('cache', dir)).toHaveLength(1)
      await getPluginDirectory('refresh', dir)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    },
  )

  it('does not count a failed disk write as a completed update', async () => {
    await seed()
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk full'))
    await expect(getPluginDirectory('refresh', dir)).rejects.toThrow('disk full')
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([plugin])
    expect(await fs.readdir(path.dirname(file))).toEqual(['index.json'])
    await getPluginDirectory('refresh', dir)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('replaces a corrupt cache and uses explicit marketplace identities when present', async () => {
    await seed({ invalid: true })
    expect(await getPluginDirectory('cache', dir)).toBeNull()
    fetchMock.mockResolvedValue(
      Response.json([{ ...plugin, source: { marketplace_slug: 'custom' } }]),
    )
    expect(await getPluginDirectory('prefetch', dir)).toMatchObject([
      { pluginId: 'superpowers@custom', marketplaceName: 'custom' },
    ])
  })
})
