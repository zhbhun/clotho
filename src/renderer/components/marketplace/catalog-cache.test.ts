import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getAgentPluginDirectory,
  listAgentAvailablePlugins,
  listAgentMarketplaces,
  listAgentPlugins,
  readLocalPluginCatalog,
} from '../../services/claude/agent-config'
import {
  refreshCatalog,
  refreshInstalled,
  refreshMarketplaces,
  updateInstalled,
  updateMarketplaces,
  useCatalogCache,
} from './catalog-cache'

vi.mock('../../services/claude/agent-config', () => ({
  getAgentPluginDirectory: vi.fn(),
  listAgentAvailablePlugins: vi.fn(),
  listAgentMarketplaces: vi.fn(),
  listAgentPlugins: vi.fn(),
  readLocalPluginCatalog: vi.fn(),
}))

const entry = { pluginId: 'a@b', name: 'a', marketplaceName: 'b' }

beforeEach(() => {
  vi.resetAllMocks()
  useCatalogCache.setState({
    catalog: null,
    installed: null,
    installedChanges: new Map(),
    catalogLoading: false,
    catalogError: false,
    installedError: false,
    marketplaces: null,
    marketplacesError: false,
  })
  vi.mocked(listAgentMarketplaces).mockResolvedValue([])
  vi.mocked(getAgentPluginDirectory).mockResolvedValue([])
  vi.mocked(readLocalPluginCatalog).mockResolvedValue(null)
})

describe('catalog cache', () => {
  it('uses local catalog files for ranking and custom markets without spawning the CLI', async () => {
    const directory = {
      pluginId: 'superpowers@anthropic-plugin-directory',
      name: 'superpowers',
      marketplaceName: 'anthropic-plugin-directory',
      category: 'developer-tools',
    }
    vi.mocked(getAgentPluginDirectory).mockResolvedValue([directory])
    vi.mocked(readLocalPluginCatalog).mockResolvedValue([
      {
        pluginId: 'superpowers@claude-plugins-official',
        name: 'superpowers',
        marketplaceName: 'claude-plugins-official',
        installCount: 123,
      },
      entry,
    ])
    await refreshCatalog()
    expect(listAgentAvailablePlugins).not.toHaveBeenCalled()
    expect(useCatalogCache.getState()).toMatchObject({
      catalogError: false,
      catalog: [
        directory,
        {
          pluginId: 'superpowers@claude-plugins-official',
          category: 'developer-tools',
          installCount: 123,
        },
        entry,
      ],
    })
  })

  it('falls back to the CLI if reading the local catalog fails', async () => {
    vi.mocked(readLocalPluginCatalog).mockRejectedValueOnce(new Error('unreadable'))
    vi.mocked(listAgentAvailablePlugins).mockResolvedValue([entry])
    await refreshCatalog()
    expect(listAgentAvailablePlugins).toHaveBeenCalledOnce()
    expect(useCatalogCache.getState()).toMatchObject({ catalog: [entry], catalogError: false })
  })

  it('waits for local counts before the first display, without waiting for the remote update', async () => {
    const cached = {
      pluginId: 'superpowers@anthropic-plugin-directory',
      name: 'superpowers',
      marketplaceName: 'anthropic-plugin-directory',
      category: 'developer-tools',
      version: '1',
    }
    let finish!: (entries: (typeof cached)[]) => void
    let finishLocal!: (entries: (typeof cached & { installCount: number })[]) => void
    vi.mocked(getAgentPluginDirectory)
      .mockResolvedValueOnce([cached])
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    vi.mocked(listAgentAvailablePlugins).mockReturnValueOnce(
      new Promise((resolve) => (finishLocal = resolve)),
    )
    const refresh = refreshCatalog()
    await vi.waitFor(() => expect(listAgentAvailablePlugins).toHaveBeenCalled())
    expect(useCatalogCache.getState().catalog).toBeNull()
    finishLocal([{ ...cached, installCount: 123 }])
    await vi.waitFor(() => expect(useCatalogCache.getState().catalog?.[0].installCount).toBe(123))
    expect(useCatalogCache.getState().catalog?.[0].version).toBe('1')
    finish([{ ...cached, version: '2', category: 'productivity' }])
    await refresh
    expect(useCatalogCache.getState().catalog).toMatchObject([
      { version: '2', category: 'productivity', installCount: 123 },
    ])
  })

  it('also waits for local counts when the remote update finishes first', async () => {
    const cached = { ...entry, category: 'utilities', version: '1' }
    const updated = { ...cached, version: '2' }
    let finishLocal!: (entries: (typeof entry & { installCount: number })[]) => void
    vi.mocked(getAgentPluginDirectory)
      .mockResolvedValueOnce([cached])
      .mockResolvedValueOnce([updated])
    vi.mocked(listAgentAvailablePlugins).mockReturnValueOnce(
      new Promise((resolve) => (finishLocal = resolve)),
    )
    const refresh = refreshCatalog()
    await vi.waitFor(() => expect(getAgentPluginDirectory).toHaveBeenCalledWith('refresh'))
    expect(useCatalogCache.getState().catalog).toBeNull()
    finishLocal([{ ...entry, installCount: 123 }])
    await refresh
    expect(useCatalogCache.getState().catalog).toMatchObject([{ version: '2', installCount: 123 }])
  })

  it('keeps the previous complete list visible during revalidation', async () => {
    const cached = { ...entry, category: 'utilities', installCount: 123 }
    useCatalogCache.setState({ catalog: [cached] })
    vi.mocked(getAgentPluginDirectory).mockResolvedValue([{ ...cached, installCount: undefined }])
    let finishLocal!: (entries: (typeof cached)[]) => void
    vi.mocked(listAgentAvailablePlugins).mockReturnValueOnce(
      new Promise((resolve) => (finishLocal = resolve)),
    )
    const refresh = refreshCatalog()
    await vi.waitFor(() => expect(listAgentAvailablePlugins).toHaveBeenCalled())
    expect(useCatalogCache.getState().catalog?.[0].installCount).toBe(123)
    finishLocal([{ ...cached, installCount: 456 }])
    await refresh
    expect(useCatalogCache.getState().catalog?.[0].installCount).toBe(456)
  })

  it('releases the initial loading state if local counts fail to load', async () => {
    const cached = { ...entry, category: 'utilities' }
    vi.mocked(getAgentPluginDirectory).mockResolvedValue([cached])
    vi.mocked(listAgentAvailablePlugins).mockRejectedValueOnce(new Error('CLI unavailable'))
    await refreshCatalog()
    expect(useCatalogCache.getState()).toMatchObject({
      catalog: [cached],
      catalogError: true,
      catalogLoading: false,
    })
  })

  it('retains disk cache after a network error and can retry', async () => {
    const cached = {
      ...entry,
      marketplaceName: 'anthropic-plugin-directory',
      category: 'utilities',
    }
    vi.mocked(listAgentAvailablePlugins).mockResolvedValue([])
    vi.mocked(getAgentPluginDirectory)
      .mockResolvedValueOnce([cached])
      .mockRejectedValueOnce(new Error('offline'))
    await refreshCatalog()
    expect(useCatalogCache.getState()).toMatchObject({ catalog: [cached], catalogError: true })
    vi.mocked(getAgentPluginDirectory).mockResolvedValue([cached])
    await refreshCatalog()
    expect(useCatalogCache.getState().catalogError).toBe(false)
  })
  it('preserves marketplace results on failure and ignores older responses after removal', async () => {
    const entry = { name: 'acme', source: { source: 'github' }, installLocation: '/acme' }
    vi.mocked(listAgentMarketplaces)
      .mockResolvedValueOnce([entry])
      .mockRejectedValueOnce(new Error())
    await refreshMarketplaces()
    await refreshMarketplaces()
    expect(useCatalogCache.getState()).toMatchObject({
      marketplaces: [entry],
      marketplacesError: true,
    })

    let resolveOld!: (value: (typeof entry)[]) => void
    vi.mocked(listAgentMarketplaces)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve
        }),
      )
      .mockResolvedValueOnce([])
    vi.mocked(listAgentAvailablePlugins).mockResolvedValue([])
    vi.mocked(listAgentPlugins).mockResolvedValue([])
    const old = refreshMarketplaces()
    updateMarketplaces('acme')
    expect(useCatalogCache.getState().marketplaces).toEqual([])
    await vi.waitFor(() => expect(useCatalogCache.getState().marketplacesError).toBe(false))
    resolveOld([entry])
    await old
    expect(useCatalogCache.getState().marketplaces).toEqual([])
  })
  it('retains separate successful and failed snapshots including empty results', async () => {
    vi.mocked(listAgentAvailablePlugins)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error())
    vi.mocked(listAgentPlugins).mockRejectedValueOnce(new Error()).mockResolvedValueOnce([])
    await Promise.all([refreshCatalog(), refreshInstalled()])
    expect(useCatalogCache.getState()).toMatchObject({
      catalog: [],
      installed: null,
      installedError: true,
    })
    await Promise.all([refreshCatalog(), refreshInstalled()])
    expect(useCatalogCache.getState()).toMatchObject({
      catalog: [],
      installed: [],
      catalogError: true,
    })
  })

  it('ignores old results after a newer request or successful mutation', async () => {
    let resolveOld!: (value: (typeof entry)[]) => void
    vi.mocked(listAgentAvailablePlugins)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve
        }),
      )
      .mockResolvedValueOnce([entry])
    const old = refreshCatalog()
    await refreshCatalog()
    resolveOld([])
    await old
    expect(useCatalogCache.getState().catalog).toEqual([entry])

    let resolveInstalled!: (value: never[]) => void
    vi.mocked(listAgentPlugins)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveInstalled = resolve
        }),
      )
      .mockReturnValueOnce(new Promise(() => {}))
    useCatalogCache.setState({ installed: [] })
    const oldInstalled = refreshInstalled()
    updateInstalled('a@b', 'install')
    resolveInstalled([])
    await oldInstalled
    expect(useCatalogCache.getState().installed?.[0].id).toBe('a@b')
  })

  it('retains known operations without a snapshot until a fresh read succeeds', async () => {
    let resolveOld!: (value: never[]) => void
    vi.mocked(listAgentPlugins)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve
        }),
      )
      .mockRejectedValueOnce(new Error('unavailable'))
    const old = refreshInstalled()
    updateInstalled('a@b', 'install')
    resolveOld([])
    await old
    await vi.waitFor(() => expect(useCatalogCache.getState().installedError).toBe(true))
    expect(useCatalogCache.getState().installed).toBeNull()
    expect(useCatalogCache.getState().installedChanges.get('a@b')).toBe('install')

    vi.mocked(listAgentPlugins).mockResolvedValueOnce([])
    await refreshInstalled()
    expect(useCatalogCache.getState().installed).toEqual([])
    expect(useCatalogCache.getState().installedChanges.size).toBe(0)
  })

  it('reloads both snapshots after a marketplace change and discards an older catalog', async () => {
    let resolveOld!: (value: (typeof entry)[]) => void
    vi.mocked(listAgentAvailablePlugins)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve
        }),
      )
      .mockResolvedValueOnce([entry])
    vi.mocked(listAgentPlugins).mockResolvedValue([])
    const old = refreshCatalog()
    updateMarketplaces()
    await vi.waitFor(() => expect(useCatalogCache.getState().catalog).toEqual([entry]))
    resolveOld([])
    await old
    expect(useCatalogCache.getState().catalog).toEqual([entry])
    expect(useCatalogCache.getState().installed).toEqual([])
  })
})
