import { promises as fs } from 'node:fs'
import path from 'node:path'

import type { AgentMarketplacePlugin, AgentPluginInfo } from '@/shared/rpc'

import { readCatalogInstallCounts } from './catalog-cache'
import { claudePluginsDir } from './marketplace-snapshot'
import { claudeConfigDir, claudeSettingsPath } from './paths'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

async function readInstalledRecords(pluginsDir: string): Promise<Record<string, unknown[]>> {
  let installed: unknown
  try {
    installed = await readJson(path.join(pluginsDir, 'installed_plugins.json'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  if (!isRecord(installed) || installed.version !== 2 || !isRecord(installed.plugins))
    throw new Error('Invalid installed plugins')
  if (!Object.values(installed.plugins).every(Array.isArray))
    throw new Error('Invalid installed plugin records')
  return installed.plugins as Record<string, unknown[]>
}

/** Keep installation state available to detail queries when the CLI cannot run. */
export async function readLocalInstalledPlugins(
  claudeDir = claudeConfigDir(),
): Promise<AgentPluginInfo[] | null> {
  try {
    const installed = await readInstalledRecords(claudePluginsDir(claudeDir))
    if (!Object.keys(installed).length) return []
    let settings: unknown = {}
    try {
      settings = await readJson(claudeSettingsPath(claudeDir))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (!isRecord(settings)) return null
    const enabled = settings.enabledPlugins ?? {}
    if (!isRecord(enabled)) return null
    const plugins: AgentPluginInfo[] = []
    for (const [id, records] of Object.entries(installed)) {
      const at = id.lastIndexOf('@')
      if (at < 1 || at === id.length - 1) return null
      if (enabled[id] !== undefined && typeof enabled[id] !== 'boolean') return null
      for (const record of records) {
        if (
          !isRecord(record) ||
          typeof record.version !== 'string' ||
          typeof record.scope !== 'string' ||
          typeof record.installPath !== 'string'
        )
          return null
        plugins.push({
          id,
          name: id.slice(0, at),
          marketplace: id.slice(at + 1),
          version: record.version,
          scope: record.scope,
          installPath: record.installPath,
          enabled: enabled[id] === true,
          ...(typeof record.installedAt === 'string' ? { installedAt: record.installedAt } : {}),
        })
      }
    }
    return plugins
  } catch {
    return null
  }
}

/** Read the CLI's local catalog files; null asks the caller to fall back to the CLI. */
export async function readLocalPluginCatalog(
  pluginsDir = claudePluginsDir(),
): Promise<AgentMarketplacePlugin[] | null> {
  try {
    const [counts, marketplaces] = await Promise.all([
      readCatalogInstallCounts(pluginsDir),
      readJson(path.join(pluginsDir, 'known_marketplaces.json')),
    ])
    if (counts === null || !isRecord(marketplaces)) return null
    const groups = await Promise.all(
      Object.entries(marketplaces).map(async ([marketplaceName, marketplace]) => {
        if (marketplaceName === 'builtin' || marketplaceName === 'anthropic-plugin-directory')
          return []
        if (!isRecord(marketplace) || typeof marketplace.installLocation !== 'string')
          throw new Error('Invalid local marketplace')
        const snapshot = await readJson(
          path.join(marketplace.installLocation, '.claude-plugin', 'marketplace.json'),
        )
        if (!isRecord(snapshot) || !Array.isArray(snapshot.plugins))
          throw new Error('Invalid local marketplace snapshot')
        return snapshot.plugins.map((plugin): AgentMarketplacePlugin => {
          if (!isRecord(plugin) || typeof plugin.name !== 'string' || !plugin.name.trim())
            throw new Error('Invalid local marketplace plugin')
          const pluginId = `${plugin.name}@${marketplaceName}`
          return {
            pluginId,
            name: plugin.name,
            marketplaceName,
            installCount: counts[pluginId],
            ...(typeof plugin.description === 'string' ? { description: plugin.description } : {}),
            ...(typeof plugin.version === 'string' ? { version: plugin.version } : {}),
          }
        })
      }),
    )
    const entries = new Map(groups.flat().map((entry) => [entry.pluginId, entry]))
    const installed = await readInstalledRecords(pluginsDir)
    for (const [pluginId, records] of Object.entries(installed)) {
      if (!records.length || entries.has(pluginId)) continue
      const record: unknown = records[0]
      if (!isRecord(record)) return null
      const at = pluginId.lastIndexOf('@')
      if (at < 1) continue
      const marketplaceName = pluginId.slice(at + 1)
      if (!marketplaceName || marketplaceName === 'builtin') continue
      if (
        marketplaceName === 'skills-dir' &&
        typeof record.installPath === 'string' &&
        path.basename(path.dirname(record.installPath)) === 'skills'
      )
        continue
      entries.set(pluginId, {
        pluginId,
        name: pluginId.slice(0, at),
        marketplaceName,
        installCount: counts[pluginId],
        ...(typeof record.version === 'string' ? { version: record.version } : {}),
      })
    }
    return [...entries.values()]
  } catch {
    return null
  }
}
