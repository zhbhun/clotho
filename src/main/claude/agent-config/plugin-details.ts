import {
  type AgentMarketplacePlugin,
  type AgentPluginDetails,
  type AgentPluginInfo,
} from '@/shared/rpc'

import { readCatalogCacheEntry } from './catalog-cache'
import {
  type MarketplaceSnapshotEntry,
  claudePluginsDir,
  readMarketplaceSnapshotEntry,
} from './marketplace-snapshot'
import { type PluginComponents, type PluginManifest, readPluginSource } from './plugin-components'
import { getPluginDirectory } from './plugin-directory'
import { getDirectoryPluginDetails } from './plugin-directory-details'
import { resolveDownloadedPluginPath } from './plugin-download-cache'

/** Local source trees take precedence; directory details fill gaps in catalog metadata. */
interface DetailDraft {
  displayName?: string
  description?: string
  author?: string
  category?: string
  homepage?: string
  version?: string
  installCount?: number
  components: PluginComponents
}

function splitPluginId(pluginId: string): { name: string; marketplace: string } {
  const at = pluginId.lastIndexOf('@')
  return at > 0
    ? { name: pluginId.slice(0, at), marketplace: pluginId.slice(at + 1) }
    : { name: pluginId, marketplace: '' }
}

export async function getPluginDetails(
  pluginId: string,
  installed: AgentPluginInfo[],
  catalog: AgentMarketplacePlugin[],
): Promise<AgentPluginDetails> {
  const record = installed.find((entry) => entry.id === pluginId)
  const catalogEntry = catalog.find((entry) => entry.pluginId === pluginId)
  const { name, marketplace } = splitPluginId(pluginId)
  const snapshot = await readMarketplaceSnapshotEntry(record?.marketplace ?? marketplace, name)
  const directoryEntry =
    (await getPluginDirectory('cache').catch(() => null))?.find(
      (entry) => entry.pluginId === pluginId,
    ) ??
    catalogEntry ??
    (marketplace === 'anthropic-plugin-directory' && (record || snapshot)
      ? {
          pluginId,
          name,
          marketplaceName: marketplace,
          version: record?.version ?? snapshot?.version,
        }
      : undefined)
  if (!record && !catalogEntry && !snapshot && !directoryEntry) {
    throw new Error(`Plugin not found: ${pluginId}`)
  }

  const draft: DetailDraft = {
    components: {
      skills: [],
      commands: [],
      mcpServers: [],
      subagents: [],
      hooks: [],
    },
  }

  // 1. Marketplace snapshot: listing fields for any catalog/installed plugin
  //    whose marketplace keeps a local manifest.
  if (snapshot) applySnapshot(draft, snapshot)

  // 2. CLI catalog cache: component lists + install stats (official market).
  const cache = await readCatalogCacheEntry(pluginId).catch(() => undefined)
  if (cache) {
    applyCatalogCache(draft, cache)
  }

  // Actual local sources are authoritative, including intentionally empty groups.
  // An unavailable install path must not prevent using another local source.
  let local = record ? await readPluginSource(record.installPath, snapshot?.components) : undefined
  if (!local) {
    const downloadedPath = await resolveDownloadedPluginPath(
      marketplace,
      name,
      claudePluginsDir(),
      cache?.revisionSha,
    ).catch(() => undefined)
    if (downloadedPath) local = await readPluginSource(downloadedPath, snapshot?.components)
  }
  if (!local && snapshot?.sourcePath) {
    local = await readPluginSource(snapshot.sourcePath, snapshot.components)
  }
  if (local) {
    applyManifest(draft, local.manifest)
    draft.components = local.components
  }
  if (record?.version) draft.version = record.version
  if (catalogEntry?.installCount !== undefined) draft.installCount = catalogEntry.installCount
  if (!record && catalogEntry?.version && !draft.version) draft.version = catalogEntry.version

  if (!local && directoryEntry && Object.values(draft.components).some((items) => !items.length)) {
    const remote = await getDirectoryPluginDetails(directoryEntry)
    if (remote) {
      mergeComponents(draft.components, remote)
      draft.displayName ??= remote.displayName
      draft.description ??= remote.description
      draft.category ??= remote.category
      draft.homepage ??= remote.homepage
      draft.version ??= remote.version
    }
  }

  // Remote metadata fills only gaps left by the existing local detail sources.
  draft.displayName ??= directoryEntry?.displayName
  draft.description ??= catalogEntry?.description ?? directoryEntry?.description
  draft.category ??= directoryEntry?.category
  draft.version ??= directoryEntry?.version

  return {
    pluginId,
    name,
    displayName: draft.displayName,
    description: draft.description,
    author: draft.author,
    category: draft.category,
    homepage: draft.homepage,
    version: draft.version,
    marketplace:
      record?.marketplace ??
      catalogEntry?.marketplaceName ??
      directoryEntry?.marketplaceName ??
      marketplace,
    scope: record?.scope,
    installPath: record?.installPath,
    installedAt: record?.installedAt,
    enabled: record?.enabled,
    installed: Boolean(record),
    installCount: draft.installCount,
    ...draft.components,
  }
}

function applySnapshot(draft: DetailDraft, snapshot: MarketplaceSnapshotEntry) {
  draft.displayName ??= snapshot.displayName
  draft.description ??= snapshot.description
  draft.author ??= snapshot.author
  draft.category ??= snapshot.category ?? snapshot.keywords?.[0]
  draft.homepage ??= snapshot.homepage
  draft.version ??= snapshot.version
}

function applyCatalogCache(
  draft: DetailDraft,
  cache: Awaited<ReturnType<typeof readCatalogCacheEntry>> & NonNullable<unknown>,
) {
  mergeComponents(draft.components, {
    skills: cache.components.skills,
    commands: cache.components.commands,
    mcpServers: cache.components.mcpServers.map((server) => ({
      name: server.name,
      ...(server.summary ? { summary: server.summary } : {}),
    })),
    subagents: cache.components.agents,
    hooks: cache.components.hooks,
  })
  draft.installCount ??= cache.installCount
}

/** Fill empty component groups from a weaker source, keeping filled ones. */
function mergeComponents(
  target: DetailDraft['components'],
  source: Partial<DetailDraft['components']>,
) {
  if (!target.skills.length) target.skills = source.skills ?? []
  if (!target.commands.length) target.commands = source.commands ?? []
  if (!target.subagents.length) target.subagents = source.subagents ?? []
  if (!target.mcpServers.length) target.mcpServers = source.mcpServers ?? []
  if (!target.hooks.length) target.hooks = source.hooks ?? []
}

function applyManifest(draft: DetailDraft, manifest: PluginManifest) {
  draft.displayName ??= manifest.displayName
  draft.description ??= manifest.description
  draft.author ??= typeof manifest.author === 'string' ? manifest.author : manifest.author?.name
  draft.homepage ??= manifest.homepage
  draft.version ??= manifest.version
  // Category: the manifest's first keyword when the snapshot lacks a slug.
  draft.category ??= manifest.keywords?.[0]
}
