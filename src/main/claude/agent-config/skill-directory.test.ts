// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getSkillDirectory } from './skill-directory'

const skill = {
  id: 'acme/skills/review',
  name: 'review',
  slug: 'review',
  source: 'acme/skills',
  installs: 12345,
  category: 'developer-tools',
  sourceType: 'github',
}
let dir: string
let file: string
const fetchMock = vi.fn<typeof fetch>()

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'clotho-skill-directory-'))
  file = path.join(dir, 'skills', 'index.json')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset().mockImplementation(async () => Response.json([skill]))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})
async function seed(value: unknown = [skill]) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(value))
}

describe('skill directory', () => {
  it('downloads a missing cache at home and updates only once per process', async () => {
    expect(await getSkillDirectory('cache', dir)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await getSkillDirectory('prefetch', dir)).toMatchObject([
      { installs: 12345, category: 'developer-tools' },
    ])
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([skill])
    expect(fetchMock).toHaveBeenCalledWith(
      'https://github.com/zhbhun/clotho-data/raw/refs/heads/main/lib/skills/index.json',
      { signal: expect.any(AbortSignal) },
    )
    await Promise.all([getSkillDirectory('refresh', dir), getSkillDirectory('refresh', dir)])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.resetModules()
    await (await import('./skill-directory')).getSkillDirectory('refresh', dir)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps existing home cache and updates it on the first list open', async () => {
    await seed()
    await getSkillDirectory('prefetch', dir)
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(Response.json([{ ...skill, installs: 20000 }]))
    expect(await getSkillDirectory('refresh', dir)).toMatchObject([{ installs: 20000 }])
    await getSkillDirectory('refresh', dir)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shares an in-flight prefetch with the list', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const home = getSkillDirectory('prefetch', dir)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const list = getSkillDirectory('refresh', dir)
    await new Promise((resolve) => setImmediate(resolve))
    expect(fetchMock).toHaveBeenCalledOnce()
    finish(Response.json([skill]))
    expect(await list).toEqual(await home)
  })

  it.each([
    () => Promise.reject(new Error('offline')),
    async () => new Response('unavailable', { status: 503 }),
    async () => new Response('{'),
    async () => Response.json({ skills: [] }),
    async () => Response.json([{ ...skill, installs: '10K' }]),
    async () => Response.json([{ ...skill, installs: -1 }]),
    async () => Response.json([{ ...skill, source: '../bad' }]),
    async () => Response.json([{ ...skill, name: '../bad' }]),
    async () => Response.json([skill, skill]),
  ])('preserves cache and allows retry after update failure (%#)', async (fail) => {
    await seed()
    fetchMock.mockImplementationOnce(fail)
    await expect(getSkillDirectory('refresh', dir)).rejects.toThrow()
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([skill])
    expect(await getSkillDirectory('cache', dir)).toHaveLength(1)
    await getSkillDirectory('refresh', dir)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not mark an update successful when writing the cache fails', async () => {
    await seed()
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk full'))
    await expect(getSkillDirectory('refresh', dir)).rejects.toThrow('disk full')
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual([skill])
    expect(await fs.readdir(path.dirname(file))).toEqual(['index.json'])
    await getSkillDirectory('refresh', dir)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('replaces corrupt cache, preserves install selectors, and accepts website providers', async () => {
    await seed({ invalid: true })
    expect(await getSkillDirectory('cache', dir)).toBeNull()
    fetchMock.mockResolvedValueOnce(
      Response.json([
        { ...skill, name: 'Skill Development', slug: 'skill-development', category: undefined },
        { ...skill, id: 'example.org/docs', source: 'example.org', sourceType: 'well-known' },
      ]),
    )
    expect(await getSkillDirectory('prefetch', dir)).toMatchObject([
      { name: 'Skill Development', category: 'other' },
      { source: 'example.org' },
    ])
  })
})
