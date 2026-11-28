import { promises as fs } from 'node:fs'
import path from 'node:path'

import type {
  AgentMarketplacePlugin,
  AgentPluginComponentInfo,
  AgentPluginDetails,
} from '@/shared/rpc'

import { clothoDir } from '../../app-data'
import { getLogger } from '../../logging/runtime'
import { writeStorage } from '../../storage'

type DirectoryDetails = Pick<
  AgentPluginDetails,
  | 'displayName'
  | 'description'
  | 'category'
  | 'homepage'
  | 'version'
  | 'skills'
  | 'commands'
  | 'subagents'
  | 'mcpServers'
  | 'hooks'
>

const logger = getLogger('agent-config')
const pending = new Map<string, Promise<DirectoryDetails | undefined>>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseDetails(value: unknown, entry: AgentMarketplacePlugin): DirectoryDetails {
  if (
    !isRecord(value) ||
    value.name !== entry.name ||
    !Array.isArray(value.components) ||
    !isRecord(value.source) ||
    (value.source.marketplace_slug ?? 'anthropic-plugin-directory') !== entry.marketplaceName
  )
    throw new Error('Invalid plugin directory detail')
  const details: DirectoryDetails = {
    skills: [],
    commands: [],
    subagents: [],
    mcpServers: [],
    hooks: [],
  }
  const groups: Record<string, AgentPluginComponentInfo[]> = {
    skill: details.skills,
    command: details.commands,
    agent: details.subagents,
    hook: details.hooks,
    hook_mod: details.hooks,
  }
  for (const component of value.components) {
    if (
      !isRecord(component) ||
      typeof component.name !== 'string' ||
      !component.name.trim() ||
      typeof component.type !== 'string'
    )
      throw new Error('Invalid plugin directory component')
    const description =
      typeof component.description === 'string' ? component.description : undefined
    const key = typeof component.key === 'string' && component.key ? component.key : undefined
    const identity = key ?? component.name
    if (component.type === 'mcp_server') {
      if (!details.mcpServers.some((item) => (item.key ?? item.name) === identity))
        details.mcpServers.push({
          name: component.name,
          ...(key ? { key } : {}),
          ...(description ? { summary: description } : {}),
        })
    } else {
      const group = groups[component.type]
      if (Array.isArray(group) && !group.some((item) => (item.key ?? item.name) === identity))
        group.push({
          name: component.name,
          ...(key ? { key } : {}),
          ...(description ? { description } : {}),
        })
    }
  }
  if (typeof value.displayName === 'string') details.displayName = value.displayName
  if (typeof value.description === 'string') details.description = value.description
  if (typeof value.category === 'string') details.category = value.category
  if (typeof value.version === 'string') details.version = value.version
  if (isRecord(value.links) && typeof value.links.homepage === 'string')
    details.homepage = value.links.homepage
  return details
}

/** Full component data is separate from the summary index and cached per plugin. */
export async function getDirectoryPluginDetails(
  entry: AgentMarketplacePlugin,
  cacheDir = clothoDir(),
): Promise<DirectoryDetails | undefined> {
  if (
    entry.marketplaceName !== 'anthropic-plugin-directory' ||
    !/^[a-z0-9][a-z0-9._-]*$/.test(entry.name)
  )
    return undefined
  const file = path.join(cacheDir, 'plugins', entry.name, 'index.json')
  let cached: DirectoryDetails | undefined
  try {
    cached = parseDetails(JSON.parse(await fs.readFile(file, 'utf8')), entry)
  } catch {
    // Missing or invalid detail caches can be downloaded again.
  }
  if (cached && (!entry.version || cached.version === entry.version)) return cached
  let request = pending.get(file)
  if (!request) {
    request = download()
      .catch((error) => {
        logger.warning(
          'agent_config.directory_detail_failed',
          'Plugin directory detail unavailable',
          { context: { pluginId: entry.pluginId }, error },
        )
        return cached
      })
      .finally(() => pending.delete(file))
    pending.set(file, request)
  }
  return request

  async function download() {
    const response = await fetch(
      `https://github.com/zhbhun/clotho-data/raw/refs/heads/main/lib/plugins/${encodeURIComponent(entry.name)}/index.json`,
      { signal: AbortSignal.timeout(15_000) },
    )
    if (!response.ok) throw new Error('Plugin directory detail request failed: ' + response.status)
    const value: unknown = await response.json()
    const details = parseDetails(value, entry)
    try {
      await writeStorage(value as Record<string, unknown>, file)
    } catch (error) {
      logger.warning(
        'agent_config.directory_detail_cache_failed',
        'Could not cache plugin directory detail',
        { context: { pluginId: entry.pluginId }, error },
      )
    }
    return details
  }
}
