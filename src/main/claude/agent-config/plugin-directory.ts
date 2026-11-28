import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import type { AgentMarketplacePlugin, PluginDirectoryMode } from '@/shared/rpc'

import { clothoDir } from '../../app-data'

const DIRECTORY_URL =
  'https://github.com/zhbhun/clotho-data/raw/refs/heads/main/lib/plugins/index.json'
const updated = new Set<string>()
const pending = new Map<string, Promise<AgentMarketplacePlugin[]>>()

/** Validate both disk and network data before using it or replacing the cache. */
function parseDirectory(value: unknown): AgentMarketplacePlugin[] {
  if (!Array.isArray(value)) throw new Error('Invalid plugin directory')
  const ids = new Set<string>()
  return value.map((plugin) => {
    if (
      !plugin ||
      typeof plugin.name !== 'string' ||
      !/^[a-z0-9._-]+$/.test(plugin.name) ||
      !plugin.source ||
      typeof plugin.source !== 'object' ||
      typeof plugin.category !== 'string' ||
      (plugin.source.marketplace_slug !== undefined &&
        (typeof plugin.source.marketplace_slug !== 'string' ||
          !plugin.source.marketplace_slug.trim()))
    ) {
      throw new Error('Invalid plugin directory entry')
    }
    const marketplaceName = plugin.source.marketplace_slug ?? 'anthropic-plugin-directory'
    const pluginId = `${plugin.name}@${marketplaceName}`
    if (ids.has(pluginId)) throw new Error('Duplicate plugin directory identity: ' + pluginId)
    ids.add(pluginId)
    return {
      pluginId,
      name: plugin.name,
      marketplaceName,
      category: plugin.category || 'other',
      ...(typeof plugin.displayName === 'string' ? { displayName: plugin.displayName } : {}),
      ...(typeof plugin.description === 'string' ? { description: plugin.description } : {}),
      ...(typeof plugin.version === 'string' ? { version: plugin.version } : {}),
    }
  })
}

export async function getPluginDirectory(
  mode: PluginDirectoryMode,
  cacheDir = clothoDir(),
): Promise<AgentMarketplacePlugin[] | null> {
  const file = path.join(cacheDir, 'plugins', 'index.json')
  let cached: AgentMarketplacePlugin[] | null = null
  let raw: string | undefined
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (raw !== undefined) {
    try {
      cached = parseDirectory(JSON.parse(raw))
    } catch {
      // A malformed disposable cache is refreshed just like a missing one.
    }
  }
  if (mode === 'cache') return cached
  if (cached && (mode === 'prefetch' || updated.has(file))) return cached

  let request = pending.get(file)
  if (!request) {
    request = download().finally(() => pending.delete(file))
    pending.set(file, request)
  }
  return request

  async function download() {
    const response = await fetch(DIRECTORY_URL, { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('Plugin directory request failed: ' + response.status)
    const value: unknown = await response.json()
    const entries = parseDirectory(value)
    const parent = path.dirname(file)
    const temporary = path.join(parent, `.index.${process.pid}.${randomUUID()}.tmp`)
    await fs.mkdir(parent, { recursive: true })
    try {
      await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      })
      await fs.rename(temporary, file)
    } finally {
      await fs.unlink(temporary).catch(() => undefined)
    }
    updated.add(file)
    return entries
  }
}
