// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getDirectoryPluginDetails } from './plugin-directory-details'

const entry = {
  pluginId: 'agile-product@anthropic-plugin-directory',
  name: 'agile-product',
  marketplaceName: 'anthropic-plugin-directory',
  version: '1.4.2',
}
const detail = {
  name: entry.name,
  displayName: 'Agile Product',
  version: entry.version,
  source: { marketplace_slug: entry.marketplaceName },
  links: { homepage: 'https://example.com/agile-product' },
  components: [
    { type: 'skill', name: 'agile-1-create-vision-doc', description: 'Vision Doc in Confluence' },
    { type: 'command', name: 'create-prd' },
    { type: 'agent', name: 'reviewer', description: 'Review requirements' },
    { type: 'mcp_server', name: 'confluence', description: 'Confluence server' },
    { type: 'hook', name: 'SessionStart' },
    { type: 'hook', name: 'SessionStart' },
    { type: 'language_server', name: 'typescript' },
  ],
}
let root: string
let file: string
const fetchMock = vi.fn<typeof fetch>()

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'clotho-directory-details-'))
  file = path.join(root, 'plugins', entry.name, 'index.json')
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => Response.json(detail))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('getDirectoryPluginDetails', () => {
  it('maps full components and caches the complete response for subsequent offline reads', async () => {
    expect(await getDirectoryPluginDetails(entry, root)).toEqual({
      displayName: 'Agile Product',
      version: '1.4.2',
      homepage: 'https://example.com/agile-product',
      skills: [{ name: 'agile-1-create-vision-doc', description: 'Vision Doc in Confluence' }],
      commands: [{ name: 'create-prd' }],
      subagents: [{ name: 'reviewer', description: 'Review requirements' }],
      mcpServers: [{ name: 'confluence', summary: 'Confluence server' }],
      hooks: [{ name: 'SessionStart' }],
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://github.com/zhbhun/clotho-data/raw/refs/heads/main/lib/plugins/agile-product/index.json',
      { signal: expect.any(AbortSignal) },
    )
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(detail)
    fetchMock.mockRejectedValue(new Error('offline'))
    expect((await getDirectoryPluginDetails(entry, root))?.skills).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('preserves same-name components with distinct keys across all five groups', async () => {
    const types = ['skill', 'command', 'agent', 'mcp_server', 'hook']
    fetchMock.mockResolvedValue(
      Response.json({
        ...detail,
        components: types.flatMap((type) => [
          { type, name: 'same', key: `${type}:one`, description: 'First' },
          { type, name: 'same', key: `${type}:two`, description: 'Second' },
          { type, name: 'same', key: `${type}:one`, description: 'Duplicate' },
        ]),
      }),
    )
    const details = (await getDirectoryPluginDetails(entry, root))!
    for (const group of ['skills', 'commands', 'subagents', 'mcpServers', 'hooks'] as const) {
      expect(details[group]).toHaveLength(2)
      expect(details[group][0].key).not.toBe(details[group][1].key)
    }
    expect(details.subagents.map((row) => row.description)).toEqual(['First', 'Second'])
  })

  it('deduplicates concurrent downloads for the same plugin', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const first = getDirectoryPluginDetails(entry, root)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const second = getDirectoryPluginDetails(entry, root)
    await new Promise((resolve) => setImmediate(resolve))
    finish(Response.json(detail))
    expect(await first).toEqual(await second)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('refreshes a detail cache when the summary version changes', async () => {
    await getDirectoryPluginDetails(entry, root)
    fetchMock.mockResolvedValue(
      Response.json({
        ...detail,
        version: '2.0.0',
        components: [{ type: 'skill', name: 'new-skill' }],
      }),
    )
    expect((await getDirectoryPluginDetails({ ...entry, version: '2.0.0' }, root))?.skills).toEqual(
      [{ name: 'new-skill' }],
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    async () => {
      throw new Error('offline')
    },
    async () => new Response('Not found', { status: 404 }),
    async () => Response.json({ ...detail, name: 'wrong-plugin' }),
    async () => Response.json({ ...detail, components: [{ type: 'skill' }] }),
    async () => Response.json({ ...detail, source: { marketplace_slug: 'other' } }),
  ])('preserves old details after a failed refresh (%#)', async (fail) => {
    await getDirectoryPluginDetails(entry, root)
    fetchMock.mockImplementation(fail)
    expect(
      (await getDirectoryPluginDetails({ ...entry, version: '2.0.0' }, root))?.skills,
    ).toHaveLength(1)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(detail)
  })

  it('downloads again when the local detail cache is corrupt', async () => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '{')
    expect((await getDirectoryPluginDetails(entry, root))?.skills).toHaveLength(1)
  })

  it('does not fetch other marketplaces or unsafe cache names', async () => {
    expect(
      await getDirectoryPluginDetails({ ...entry, marketplaceName: 'custom' }, root),
    ).toBeUndefined()
    expect(await getDirectoryPluginDetails({ ...entry, name: '..' }, root)).toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
