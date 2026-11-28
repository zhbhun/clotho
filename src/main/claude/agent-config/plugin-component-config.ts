import type { AgentPluginComponentInfo, AgentPluginMcpInfo } from '@/shared/rpc'

// Config values are data only: never execute commands or fetch referenced URLs.
type Config = Record<string, unknown>
function isRecord(value: unknown): value is Config {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function readComponentConfig(
  manifest: { hooks?: unknown; mcpServers?: unknown },
  read: (relative: string) => Promise<string | undefined>,
) {
  async function load(value: unknown): Promise<Config[]> {
    if (Array.isArray(value)) return (await Promise.all(value.map(load))).flat()
    if (isRecord(value)) return [value]
    if (typeof value === 'string') {
      try {
        const parsed: unknown = JSON.parse((await read(value)) ?? '')
        return isRecord(parsed) ? [parsed] : []
      } catch {
        return []
      }
    }
    return []
  }
  const [hookConfigs, mcpConfigs] = await Promise.all([
    load(['hooks/hooks.json', manifest.hooks]),
    load(['.mcp.json', manifest.mcpServers]),
  ])
  const hooks = new Map<string, AgentPluginComponentInfo>()
  for (const config of hookConfigs) {
    const events = isRecord(config.hooks) ? config.hooks : config
    for (const [name, spec] of Object.entries(events)) {
      if (!Array.isArray(spec) && !isRecord(spec)) continue
      const matchers = (Array.isArray(spec) ? spec : [spec]).flatMap((entry) =>
        isRecord(entry) && typeof entry.matcher === 'string' && entry.matcher.trim()
          ? [entry.matcher]
          : [],
      )
      const description = [
        ...new Set([hooks.get(name)?.description, ...matchers].filter(Boolean)),
      ].join(', ')
      hooks.set(name, { name, ...(description ? { description } : {}) })
    }
  }
  const mcpServers = new Map<string, AgentPluginMcpInfo>()
  for (const config of mcpConfigs) {
    const servers = isRecord(config.mcpServers) ? config.mcpServers : config
    for (const [name, spec] of Object.entries(servers)) {
      if (!isRecord(spec)) continue
      const summary =
        typeof spec.url === 'string'
          ? spec.url
          : typeof spec.command === 'string'
            ? [
                spec.command,
                ...(Array.isArray(spec.args)
                  ? spec.args.filter((arg): arg is string => typeof arg === 'string')
                  : []),
              ].join(' ')
            : undefined
      mcpServers.set(name, { name, summary })
    }
  }
  return { hooks: [...hooks.values()], mcpServers: [...mcpServers.values()] }
}
