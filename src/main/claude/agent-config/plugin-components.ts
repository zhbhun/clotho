import { promises as fs } from 'node:fs'
import path from 'node:path'

import type { AgentPluginComponentInfo, AgentPluginDetails } from '@/shared/rpc'

import { readFrontmatter } from './frontmatter'
import { readComponentConfig } from './plugin-component-config'

export type PluginComponents = Pick<
  AgentPluginDetails,
  'skills' | 'commands' | 'subagents' | 'hooks' | 'mcpServers'
>

export interface PluginManifest {
  name?: string
  displayName?: string
  description?: string
  version?: string
  author?: { name?: string } | string
  homepage?: string
  keywords?: string[]
  skills?: unknown
  commands?: unknown
  agents?: unknown
  hooks?: unknown
  mcpServers?: unknown
}

export const COMPONENT_FIELDS = ['skills', 'commands', 'agents', 'hooks', 'mcpServers'] as const

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Resolve paths against real roots so declarations and symlinks cannot escape the plugin. */
export async function containedPath(root: string, relative: string) {
  try {
    const [base, file] = await Promise.all([
      fs.realpath(root),
      fs.realpath(path.resolve(root, relative)),
    ])
    const fromRoot = path.relative(base, file)
    if (fromRoot === '..' || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot))
      return undefined
    return file
  } catch {
    return undefined
  }
}

/** A readable source tree is authoritative; absent source trees allow directory fallback. */
export async function readPluginSource(root: string, declarations: PluginManifest = {}) {
  try {
    if (!(await fs.stat(root)).isDirectory()) return undefined
    await fs.readdir(root)
  } catch {
    return undefined
  }
  const resolve = (relative: string) => containedPath(root, relative)
  const read = async (relative: string) => {
    const file = await resolve(relative)
    return file ? fs.readFile(file, 'utf8').catch(() => undefined) : undefined
  }
  let manifest: PluginManifest = {}
  try {
    const parsed: unknown = JSON.parse((await read('.claude-plugin/plugin.json')) ?? '')
    if (isRecord(parsed)) manifest = parsed
  } catch {
    // Marketplace entries can serve as manifests when plugin.json is absent.
  }
  const config = { ...declarations, ...manifest }
  const paths = (value: unknown): string[] =>
    (Array.isArray(value) ? value : [value]).filter(
      (item): item is string => typeof item === 'string',
    )

  async function markdown(
    relative: string,
    namespace = '',
    name?: string,
  ): Promise<AgentPluginComponentInfo | undefined> {
    const text = await read(relative)
    if (text === undefined) return undefined
    const frontmatter = readFrontmatter(text)
    return {
      name: namespace + (frontmatter.name ?? name ?? path.basename(relative, '.md')),
      description: frontmatter.description,
    }
  }

  async function scanMarkdown(
    relative: string,
    namespace = '',
  ): Promise<AgentPluginComponentInfo[]> {
    const file = await resolve(relative)
    if (!file) return []
    const stat = await fs.stat(file)
    if (stat.isFile()) {
      const item = relative.endsWith('.md') ? await markdown(relative, namespace) : undefined
      return item ? [item] : []
    }
    const entries = await fs.readdir(file, { withFileTypes: true })
    const rows = await Promise.all(
      entries.map(async (entry) => {
        const child = path.join(relative, entry.name)
        if (entry.isDirectory()) return scanMarkdown(child, `${namespace}${entry.name}:`)
        if (!entry.isFile() || !entry.name.endsWith('.md')) return []
        const item = await markdown(child, namespace)
        return item ? [item] : []
      }),
    )
    return rows.flat()
  }

  async function scanSkills(relative: string): Promise<AgentPluginComponentInfo[]> {
    const file = await resolve(relative)
    if (!file || !(await fs.stat(file)).isDirectory()) return []
    const direct = await markdown(path.join(relative, 'SKILL.md'), '', path.basename(file))
    if (direct) return [direct]
    const entries = await fs.readdir(file, { withFileTypes: true })
    const rows = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const item = await markdown(path.join(relative, entry.name, 'SKILL.md'), '', entry.name)
          return item ? [item] : []
        }),
    )
    return rows.flat()
  }

  async function commands() {
    if (config.commands === undefined) return scanMarkdown('commands')
    if (!isRecord(config.commands))
      return (await Promise.all(paths(config.commands).map((file) => scanMarkdown(file)))).flat()
    const rows = await Promise.all(
      Object.entries(config.commands).map(async ([name, entry]) => {
        if (!isRecord(entry)) return []
        const text =
          typeof entry.content === 'string'
            ? entry.content
            : typeof entry.source === 'string'
              ? await read(entry.source)
              : undefined
        if (text === undefined) return []
        return [
          {
            name,
            description:
              typeof entry.description === 'string'
                ? entry.description
                : readFrontmatter(text).description,
          },
        ]
      }),
    )
    return rows.flat()
  }

  async function skills() {
    const rows = (await Promise.all(['skills', ...paths(config.skills)].map(scanSkills))).flat()
    if (config.skills === undefined && !(await resolve('skills'))) {
      const item = await markdown('SKILL.md', '', config.name ?? path.basename(root))
      if (item) rows.push(item)
    }
    return rows
  }

  const [skillRows, commandRows, subagents, configuration] = await Promise.all([
    skills(),
    commands(),
    config.agents === undefined
      ? scanMarkdown('agents')
      : Promise.all(paths(config.agents).map((file) => markdown(file))).then((rows) =>
          rows.filter((row): row is AgentPluginComponentInfo => Boolean(row)),
        ),
    readComponentConfig(config, read),
  ])
  const unique = (rows: AgentPluginComponentInfo[]) => [
    ...new Map(rows.map((row) => [row.name, row])).values(),
  ]
  return {
    manifest,
    components: {
      skills: unique(skillRows),
      commands: unique(commandRows),
      subagents: unique(subagents),
      ...configuration,
    } satisfies PluginComponents,
  }
}
