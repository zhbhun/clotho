// @vitest-environment node
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os, { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetCatalogCacheMemoForTests } from './catalog-cache'
import { readLocalInstalledPlugins, readLocalPluginCatalog } from './local-plugin-catalog'

let base: string
let root: string

async function write(file: string, value: unknown) {
  const target = path.join(root, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, JSON.stringify(value))
}

async function seed() {
  await write('plugin-catalog-cache.json', {
    catalog: { plugins: { 'superpowers@claude-plugins-official': { unique_installs: 123 } } },
  })
  await write('known_marketplaces.json', {
    'claude-plugins-official': { installLocation: path.join(root, 'official') },
    custom: { installLocation: path.join(root, 'custom') },
    builtin: {},
    'anthropic-plugin-directory': {},
  })
  await write('official/.claude-plugin/marketplace.json', {
    plugins: [{ name: 'superpowers', description: 'Development tools', version: '7.0.2' }],
  })
  await write('custom/.claude-plugin/marketplace.json', {
    plugins: [{ name: 'superpowers', description: 'Custom plugin' }],
  })
}

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'clotho-local-plugins-'))
  root = path.join(base, 'plugins')
})

afterEach(async () => {
  resetCatalogCacheMemoForTests()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(base, { recursive: true, force: true })
})

describe('readLocalPluginCatalog', () => {
  it('uses CLAUDE_CONFIG_DIR even when a different default catalog is cached', async () => {
    await seed()
    const defaultHome = path.join(base, 'default-home')
    const defaultPlugins = path.join(defaultHome, '.claude', 'plugins')
    await mkdir(defaultPlugins, { recursive: true })
    await cp(root, defaultPlugins, { recursive: true })
    await writeFile(
      path.join(defaultPlugins, 'plugin-catalog-cache.json'),
      JSON.stringify({
        catalog: { plugins: { 'superpowers@claude-plugins-official': { unique_installs: 999 } } },
      }),
    )
    vi.spyOn(os, 'homedir').mockReturnValue(defaultHome)
    vi.stubEnv('CLAUDE_CONFIG_DIR', base)
    expect((await readLocalPluginCatalog())?.[0].installCount).toBe(123)
  })

  it('combines registered market snapshots and cached counts without mixing same-name plugins', async () => {
    await seed()
    expect(await readLocalPluginCatalog(root)).toEqual([
      {
        pluginId: 'superpowers@claude-plugins-official',
        name: 'superpowers',
        description: 'Development tools',
        version: '7.0.2',
        marketplaceName: 'claude-plugins-official',
        installCount: 123,
      },
      {
        pluginId: 'superpowers@custom',
        name: 'superpowers',
        description: 'Custom plugin',
        marketplaceName: 'custom',
        installCount: undefined,
      },
    ])
  })

  it('retains installed entries missing from snapshots, without listing standalone skills or builtins', async () => {
    await seed()
    await write('installed_plugins.json', {
      version: 2,
      plugins: {
        'superpowers@claude-plugins-official': [{ version: 'older' }],
        'retained@removed-market': [{ version: '1.0.0' }, { version: '2.0.0' }],
        'standalone@skills-dir': [{ installPath: '/tmp/skills/standalone' }],
        'plugin@skills-dir': [{ installPath: '/tmp/plugins/plugin' }],
        'built-in@builtin': [{ version: '1' }],
      },
    })
    const entries = await readLocalPluginCatalog(root)
    expect(entries?.map((entry) => entry.pluginId)).toEqual([
      'superpowers@claude-plugins-official',
      'superpowers@custom',
      'retained@removed-market',
      'plugin@skills-dir',
    ])
    expect(entries?.find((entry) => entry.pluginId === 'retained@removed-market')?.version).toBe(
      '1.0.0',
    )
    expect(entries?.[0].version).toBe('7.0.2')
  })

  it('requests CLI fallback if the install-count cache is missing', async () => {
    await seed()
    await rm(path.join(root, 'plugin-catalog-cache.json'))
    expect(await readLocalPluginCatalog(root)).toBeNull()
  })

  it.each([
    ['known_marketplaces.json', []],
    ['official/.claude-plugin/marketplace.json', {}],
    ['official/.claude-plugin/marketplace.json', { plugins: [{ description: 'no name' }] }],
    ['installed_plugins.json', { version: 1, plugins: {} }],
    ['installed_plugins.json', { version: 2, plugins: { 'p@m': {} } }],
  ])('requests CLI fallback for an unsupported local file: %s (%#)', async (file, value) => {
    await seed()
    await write(file, value)
    expect(await readLocalPluginCatalog(root)).toBeNull()
  })

  it('requests CLI fallback instead of returning a partial catalog when a market snapshot is missing', async () => {
    await seed()
    await rm(path.join(root, 'custom/.claude-plugin/marketplace.json'))
    expect(await readLocalPluginCatalog(root)).toBeNull()
  })
})

describe('readLocalInstalledPlugins', () => {
  it('reads installed records and enable state from the selected configuration', async () => {
    await write('installed_plugins.json', {
      version: 2,
      plugins: {
        'p@market': [
          {
            scope: 'user',
            version: '1.0.0',
            installPath: '/plugins/p',
            installedAt: '2026-11-28T00:00:00Z',
          },
        ],
        'q@market': [{ scope: 'user', version: '2.0.0', installPath: '/plugins/q' }],
      },
    })
    await writeFile(
      path.join(base, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'p@market': false, 'q@market': true } }),
    )
    vi.stubEnv('CLAUDE_CONFIG_DIR', base)
    expect(await readLocalInstalledPlugins()).toMatchObject([
      {
        id: 'p@market',
        name: 'p',
        marketplace: 'market',
        version: '1.0.0',
        scope: 'user',
        installPath: '/plugins/p',
        enabled: false,
        installedAt: '2026-11-28T00:00:00Z',
      },
      { id: 'q@market', enabled: true },
    ])
  })

  it('returns an empty list when nothing is installed', async () => {
    expect(await readLocalInstalledPlugins(base)).toEqual([])
  })

  it('requests CLI fallback instead of claiming a corrupt installation cache is empty', async () => {
    await write('installed_plugins.json', {
      version: 2,
      plugins: { 'p@market': [{ version: '1' }] },
    })
    expect(await readLocalInstalledPlugins(base)).toBeNull()
  })
})
