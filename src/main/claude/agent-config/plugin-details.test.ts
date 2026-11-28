// @vitest-environment node
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgentMarketplacePlugin, AgentPluginInfo } from '@/shared/rpc'

// Snapshot/cache read the CLI plugin home at $HOME/.claude/plugins; point
// HOME at per-test roots so each case controls what detail assembly sees.
const snapshotDir = path.join(tmpdir(), 'clotho-details-snapshot')
const cacheDir = path.join(tmpdir(), 'clotho-details-cache')

vi.mock('../../app-data', () => ({ clothoDir: () => path.join(cacheDir, '.clotho') }))

function useHome(root: string) {
  process.env.HOME = root
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline test')))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.resetModules()
  await rm(snapshotDir, { recursive: true, force: true })
  await rm(cacheDir, { recursive: true, force: true })
})

const installedRecord: AgentPluginInfo = {
  id: 'trading@zhbhun',
  name: 'trading',
  marketplace: 'zhbhun',
  version: '0.2.0',
  scope: 'user',
  installPath: '/nonexistent/installs/trading',
  enabled: true,
}

const catalogEntry: AgentMarketplacePlugin = {
  pluginId: 'stripe@claude-plugins-official',
  name: 'stripe',
  description: 'Stripe development plugin',
  marketplaceName: 'claude-plugins-official',
}

async function seedSnapshot(marketplace: string, plugins: unknown[], installLocation?: string) {
  const location = installLocation ?? path.join(snapshotDir, marketDirectory(marketplace))
  await mkdir(path.join(location, '.claude-plugin'), { recursive: true })
  await writeFile(
    path.join(location, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({ name: marketplace, plugins }),
  )
  if (installLocation) {
    const known = path.join(snapshotDir, '.claude', 'plugins', 'known_marketplaces.json')
    await mkdir(path.dirname(known), { recursive: true })
    await writeFile(known, JSON.stringify({ [marketplace]: { installLocation } }))
  }
}

function marketDirectory(marketplace: string) {
  return path.join('.claude', 'plugins', 'marketplaces', marketplace)
}

async function seedCache(plugins: Record<string, unknown>) {
  const cachePath = path.join(cacheDir, '.claude', 'plugins', 'plugin-catalog-cache.json')
  await mkdir(path.dirname(cachePath), { recursive: true })
  await writeFile(cachePath, JSON.stringify({ catalog: { plugins } }))
}

async function seedDirectory(marketplace = 'anthropic-plugin-directory') {
  const file = path.join(cacheDir, '.clotho', 'plugins', 'index.json')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(
    file,
    JSON.stringify([
      {
        name: 'new-plugin',
        displayName: 'New Plugin',
        description: 'Remote description',
        category: 'productivity',
        version: '2.0.0',
        source: { marketplace_slug: marketplace },
      },
    ]),
  )
}

async function loadFresh() {
  const module = await import('./plugin-details')
  return module.getPluginDetails
}

describe('getPluginDetails local-source enrichment', () => {
  it('includes skills from the full remote detail when only the directory summary is cached', async () => {
    useHome(cacheDir)
    await seedDirectory()
    const skills = [
      { name: 'agile-1-create-vision-doc', description: 'Vision Doc in Confluence' },
      { name: 'agile-2-create-prd', description: 'PRD from Vision Doc' },
      { name: 'agile-3-design-brief', description: 'Design Brief' },
      { name: 'agile-4-create-adr', description: 'Architecture decisions' },
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          name: 'new-plugin',
          version: '2.0.0',
          source: { marketplace_slug: 'anthropic-plugin-directory' },
          components: skills.map((skill) => ({ ...skill, type: 'skill' })),
        }),
      ),
    )
    try {
      const getPluginDetails = await loadFresh()
      const details = await getPluginDetails('new-plugin@anthropic-plugin-directory', [], [])
      expect(details.skills).toEqual(skills)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens a remote-only plugin from the synced directory cache without requesting the network', async () => {
    useHome(cacheDir)
    await seedDirectory()
    const detail = path.join(cacheDir, '.clotho', 'plugins', 'new-plugin')
    await mkdir(detail, { recursive: true })
    await writeFile(
      path.join(detail, 'index.json'),
      JSON.stringify({
        name: 'new-plugin',
        version: '2.0.0',
        source: { marketplace_slug: 'anthropic-plugin-directory' },
        components: [],
      }),
    )
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    try {
      const getPluginDetails = await loadFresh()
      const details = await getPluginDetails('new-plugin@anthropic-plugin-directory', [], [])
      expect(details).toMatchObject({
        name: 'new-plugin',
        displayName: 'New Plugin',
        description: 'Remote description',
        category: 'productivity',
        version: '2.0.0',
        marketplace: 'anthropic-plugin-directory',
        installed: false,
        skills: [],
      })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('uses the local marketplace snapshot even when the CLI omits the plugin', async () => {
    useHome(snapshotDir)
    await seedDirectory()
    await seedSnapshot('anthropic-plugin-directory', [
      {
        name: 'new-plugin',
        displayName: 'Local Plugin',
        description: 'Local description',
        category: 'developer-tools',
        version: '1.0.0',
      },
    ])
    const getPluginDetails = await loadFresh()
    expect(await getPluginDetails('new-plugin@anthropic-plugin-directory', [], [])).toMatchObject({
      displayName: 'Local Plugin',
      description: 'Local description',
      category: 'developer-tools',
      version: '1.0.0',
      marketplace: 'anthropic-plugin-directory',
      installed: false,
    })
  })

  it('keeps installed manifests and components authoritative over remote metadata', async () => {
    useHome(cacheDir)
    await seedDirectory()
    const installPath = path.join(cacheDir, 'installs', 'new-plugin')
    await mkdir(path.join(installPath, '.claude-plugin'), { recursive: true })
    await mkdir(path.join(installPath, 'skills', 'local-skill'), { recursive: true })
    await writeFile(
      path.join(installPath, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ displayName: 'Installed Plugin', description: 'Installed description' }),
    )
    await writeFile(
      path.join(installPath, 'skills', 'local-skill', 'SKILL.md'),
      '---\nname: local-skill\ndescription: Installed skill\n---\n',
    )
    const getPluginDetails = await loadFresh()
    expect(
      await getPluginDetails(
        'new-plugin@anthropic-plugin-directory',
        [
          {
            ...installedRecord,
            id: 'new-plugin@anthropic-plugin-directory',
            name: 'new-plugin',
            marketplace: 'anthropic-plugin-directory',
            installPath,
          },
        ],
        [],
      ),
    ).toMatchObject({
      displayName: 'Installed Plugin',
      description: 'Installed description',
      version: installedRecord.version,
      installed: true,
      skills: [{ name: 'local-skill', description: 'Installed skill' }],
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses previously downloaded components before requesting remote details', async () => {
    useHome(cacheDir)
    await seedDirectory()
    const skill = path.join(
      cacheDir,
      '.claude',
      'plugins',
      'cache',
      'anthropic-plugin-directory',
      'new-plugin',
      'revision',
      'skills',
      'local-skill',
    )
    await mkdir(skill, { recursive: true })
    await writeFile(
      path.join(skill, 'SKILL.md'),
      '---\nname: local-skill\ndescription: Downloaded skill\n---\n',
    )
    const getPluginDetails = await loadFresh()
    expect(
      (await getPluginDetails('new-plugin@anthropic-plugin-directory', [], [])).skills,
    ).toEqual([{ name: 'local-skill', description: 'Downloaded skill' }])
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['./', './plugins/new-plugin'])(
    'reads local marketplace source %s before remote details',
    async (source) => {
      useHome(snapshotDir)
      await seedDirectory()
      await seedSnapshot('anthropic-plugin-directory', [
        { name: 'new-plugin', source, hooks: { Stop: [{}] } },
      ])
      const root = path.resolve(snapshotDir, marketDirectory('anthropic-plugin-directory'), source)
      await mkdir(path.join(root, 'skills', 'market-skill'), { recursive: true })
      await writeFile(
        path.join(root, 'skills', 'market-skill', 'SKILL.md'),
        '---\nname: market-skill\n---\n',
      )
      const getPluginDetails = await loadFresh()
      const details = await getPluginDetails('new-plugin@anthropic-plugin-directory', [], [])
      expect(details.skills).toEqual([{ name: 'market-skill', description: undefined }])
      expect(details.hooks).toEqual([{ name: 'Stop' }])
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it.each([true, false])(
    'fills missing catalog groups despite snapshot metadata and an unavailable install path (index cached: %s)',
    async (hasIndex) => {
      useHome(cacheDir)
      if (hasIndex) await seedDirectory()
      await seedSnapshot(
        'anthropic-plugin-directory',
        [{ name: 'new-plugin', description: 'Local listing', source: './missing' }],
        path.join(cacheDir, marketDirectory('anthropic-plugin-directory')),
      )
      await seedCache({
        'new-plugin@anthropic-plugin-directory': {
          components: { skills: [{ name: 'cached-skill' }] },
        },
      })
      vi.mocked(fetch).mockResolvedValue(
        Response.json({
          name: 'new-plugin',
          version: '2.0.0',
          source: { marketplace_slug: 'anthropic-plugin-directory' },
          components: [
            { type: 'skill', name: 'remote-skill' },
            { type: 'command', name: 'remote-command' },
            { type: 'agent', name: 'remote-agent' },
            { type: 'mcp_server', name: 'remote-mcp' },
            { type: 'hook', name: 'Stop' },
          ],
        }),
      )
      const getPluginDetails = await loadFresh()
      const details = await getPluginDetails(
        'new-plugin@anthropic-plugin-directory',
        [
          {
            ...installedRecord,
            id: 'new-plugin@anthropic-plugin-directory',
            marketplace: 'anthropic-plugin-directory',
          },
        ],
        [],
      )
      expect(details.description).toBe('Local listing')
      expect(details.skills).toEqual([{ name: 'cached-skill' }])
      expect(details.commands).toEqual([{ name: 'remote-command' }])
      expect(details.subagents).toEqual([{ name: 'remote-agent' }])
      expect(details.mcpServers).toEqual([{ name: 'remote-mcp' }])
      expect(details.hooks).toEqual([{ name: 'Stop' }])
      expect(fetch).toHaveBeenCalledOnce()
      vi.mocked(fetch).mockClear()
      expect(
        (await getPluginDetails('new-plugin@anthropic-plugin-directory', [], [])).commands,
      ).toEqual(details.commands)
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it('uses marketplace declarations relative to the installed source when its manifest omits them', async () => {
    useHome(snapshotDir)
    await seedSnapshot('zhbhun', [{ name: 'trading', agents: ['./custom/agent.md'] }])
    const installPath = path.join(snapshotDir, 'installed')
    await mkdir(path.join(installPath, 'custom'), { recursive: true })
    await writeFile(path.join(installPath, 'custom', 'agent.md'), '---\nname: custom-agent\n---\n')
    const getPluginDetails = await loadFresh()
    expect(
      (await getPluginDetails(installedRecord.id, [{ ...installedRecord, installPath }], []))
        .subagents,
    ).toEqual([{ name: 'custom-agent', description: undefined }])
  })

  it('does not match a remote plugin from a different marketplace by name alone', async () => {
    useHome(cacheDir)
    await seedDirectory('another-marketplace')
    const getPluginDetails = await loadFresh()
    await expect(getPluginDetails('new-plugin@anthropic-plugin-directory', [], [])).rejects.toThrow(
      'Plugin not found: new-plugin@anthropic-plugin-directory',
    )
  })

  it('fills snapshot listing fields for an uninstalled catalog entry', async () => {
    useHome(snapshotDir)
    await seedSnapshot('zhbhun', [
      {
        name: 'trading',
        author: 'zhb',
        category: 'finance',
        homepage: 'https://t.dev',
        version: '0.2.0',
      },
    ])
    const getPluginDetails = await loadFresh()
    const details = await getPluginDetails(
      'trading@zhbhun',
      [],
      [{ ...catalogEntry, pluginId: 'trading@zhbhun', name: 'trading', marketplaceName: 'zhbhun' }],
    )
    expect(details.author).toBe('zhb')
    expect(details.category).toBe('finance')
    expect(details.homepage).toBe('https://t.dev')
    expect(details.version).toBe('0.2.0')
    expect(details.installed).toBe(false)
    expect(details.skills).toEqual([])
  })

  it('fills catalog-cache component lists for an uninstalled entry', async () => {
    useHome(cacheDir)
    await seedCache({
      'stripe@claude-plugins-official': {
        components: {
          skills: [{ name: 'stripe-pay', description: 'Payment flows' }],
          commands: [{ name: 'test-cards' }],
          agents: [{ name: 'researcher' }],
          mcpServers: [{ name: 'stripe' }],
          hooks: [{ name: 'SessionStart' }],
        },
        unique_installs: 87174,
      },
    })
    const getPluginDetails = await loadFresh()
    const details = await getPluginDetails('stripe@claude-plugins-official', [], [catalogEntry])
    expect(details.skills).toEqual([{ name: 'stripe-pay', description: 'Payment flows' }])
    expect(details.commands).toEqual([{ name: 'test-cards' }])
    expect(details.subagents).toEqual([{ name: 'researcher' }])
    expect(details.mcpServers).toEqual([{ name: 'stripe' }])
    expect(details.hooks).toEqual([{ name: 'SessionStart' }])
    expect(details.installCount).toBe(87174)
  })

  it('installed manifests win over cache components', async () => {
    useHome(cacheDir)
    // Install path with its own skill list.
    const installPath = path.join(cacheDir, 'installs', 'stripe')
    await mkdir(path.join(installPath, 'skills', 'local-skill'), { recursive: true })
    await writeFile(
      path.join(installPath, 'skills', 'local-skill', 'SKILL.md'),
      '---\nname: local-skill\ndescription: Installed skill\n---\n\nbody',
    )
    await seedCache({
      'stripe@claude-plugins-official': {
        components: { skills: [{ name: 'cache-skill' }] },
      },
    })
    const record = { ...installedRecord, id: 'stripe@claude-plugins-official', installPath }
    const getPluginDetails = await loadFresh()
    const details = await getPluginDetails(record.id, [record], [catalogEntry])
    expect(details.skills).toEqual([{ name: 'local-skill', description: 'Installed skill' }])
    expect(details.installed).toBe(true)
    expect(details.version).toBe(record.version)
  })

  it('fills component descriptions from the download cache for uninstalled entries', async () => {
    useHome(cacheDir)
    // The CLI kept fetched sources for a since-uninstalled plugin.
    const sourcePath = path.join(
      cacheDir,
      '.claude',
      'plugins',
      'cache',
      'claude-plugins-official',
      'superpowers',
      'bb92a7774141',
    )
    await mkdir(path.join(sourcePath, 'skills', 'brainstorming'), { recursive: true })
    await writeFile(
      path.join(sourcePath, 'skills', 'brainstorming', 'SKILL.md'),
      '---\nname: brainstorming\ndescription: Creative work primer\n---\n\nbody',
    )
    await seedCache({
      'superpowers@claude-plugins-official': {
        components: { skills: [{ name: 'brainstorming' }] },
      },
    })
    const entry = {
      ...catalogEntry,
      pluginId: 'superpowers@claude-plugins-official',
      name: 'superpowers',
      marketplaceName: 'claude-plugins-official',
    }
    const getPluginDetails = await loadFresh()
    const details = await getPluginDetails(entry.pluginId, [], [entry])
    expect(details.skills).toEqual([{ name: 'brainstorming', description: 'Creative work primer' }])
    expect(details.installed).toBe(false)
  })

  it('prefers the catalog-cache sha revision over a newer download-cache entry', async () => {
    useHome(cacheDir)
    const pluginCache = path.join(
      cacheDir,
      '.claude',
      'plugins',
      'cache',
      'claude-plugins-official',
      'superpowers',
    )
    // Old revision matches the cache sha; a newer-stamped one does not.
    const seeded = [
      ['bb92a7774141', 'Pinned skill', 1000],
      ['deadbeefcafe', 'Stray skill', 2000],
    ] as const
    for (const [revision, description, mtime] of seeded) {
      const skillDir = path.join(pluginCache, revision, 'skills', 'pinned-skill')
      await mkdir(skillDir, { recursive: true })
      await writeFile(
        path.join(skillDir, 'SKILL.md'),
        `---\nname: pinned-skill\ndescription: ${description}\n---\n\nbody`,
      )
      const at = new Date(mtime)
      await utimes(path.join(skillDir, 'SKILL.md'), at, at)
    }
    await seedCache({
      'superpowers@claude-plugins-official': {
        components: { skills: [{ name: 'pinned-skill' }] },
        sha: 'bb92a77741419a4ab5f06e711a283343f1ada0c3',
      },
    })
    const entry = {
      ...catalogEntry,
      pluginId: 'superpowers@claude-plugins-official',
      name: 'superpowers',
      marketplaceName: 'claude-plugins-official',
    }
    const getPluginDetails = await loadFresh()
    const details = await getPluginDetails(entry.pluginId, [], [entry])
    expect(details.skills).toEqual([{ name: 'pinned-skill', description: 'Pinned skill' }])
  })

  it('missing snapshot and cache still produce catalog-only detail', async () => {
    useHome(path.join(snapshotDir, 'empty'))
    const getPluginDetails = await loadFresh()
    const details = await getPluginDetails('stripe@claude-plugins-official', [], [catalogEntry])
    expect(details.installed).toBe(false)
    expect(details.description).toBe('Stripe development plugin')
    expect(details.author).toBeUndefined()
    expect(details.skills).toEqual([])
  })

  it('throws when the plugin is neither installed nor catalogued', async () => {
    useHome(cacheDir)
    const getPluginDetails = await loadFresh()
    await expect(getPluginDetails('ghost@nowhere', [], [])).rejects.toThrow(
      'Plugin not found: ghost@nowhere',
    )
  })
})
