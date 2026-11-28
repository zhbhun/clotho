// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { readPluginSource } from './plugin-components'

let root: string
async function put(file: string, value: unknown) {
  const target = path.join(root, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, typeof value === 'string' ? value : JSON.stringify(value))
}
const md = (name: string, description = 'Local content') =>
  `---\nname: ${name}\ndescription: ${description}\n---\nContent`

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'clotho-components-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('readPluginSource', () => {
  it('reads manifest paths and inline commands, MCP servers and hooks with their merge rules', async () => {
    await put('skills/default/SKILL.md', md('default'))
    await put('extra-skills/custom/SKILL.md', md('custom'))
    await put('commands/ignored.md', md('ignored'))
    await put('agents/ignored.md', md('ignored'))
    await put('custom/command.md', md('from-file'))
    await put('custom/agent.md', md('audit'))
    await put('hooks/hooks.json', { hooks: { SessionStart: [{ matcher: 'startup' }] } })
    await put('custom/hooks.json', {
      hooks: { SessionStart: [{ matcher: 'resume' }], Notification: { matcher: 'legacy' } },
    })
    await put('.mcp.json', {
      mcpServers: { default: { command: 'node', args: ['server.js'] }, shared: { url: 'old' } },
    })
    await put('custom/mcp.json', { additional: { url: 'https://additional.test' } })
    await put('.claude-plugin/plugin.json', {
      skills: './extra-skills',
      commands: {
        file: { source: './custom/command.md', description: 'File command' },
        inline: { content: md('unused', 'Inline command') },
      },
      agents: ['./custom/agent.md'],
      hooks: ['./custom/hooks.json', { PreToolUse: [{ matcher: 'Bash' }] }],
      mcpServers: ['./custom/mcp.json', { shared: { url: 'https://new.test' } }],
    })
    const details = (await readPluginSource(root))!.components
    expect(details.skills.map((row) => row.name)).toEqual(['default', 'custom'])
    expect(details.commands).toEqual([
      { name: 'file', description: 'File command' },
      { name: 'inline', description: 'Inline command' },
    ])
    expect(details.subagents).toEqual([{ name: 'audit', description: 'Local content' }])
    expect(details.hooks).toEqual([
      { name: 'SessionStart', description: 'startup, resume' },
      { name: 'Notification', description: 'legacy' },
      { name: 'PreToolUse', description: 'Bash' },
    ])
    expect(details.mcpServers).toEqual([
      { name: 'default', summary: 'node server.js' },
      { name: 'shared', summary: 'https://new.test' },
      { name: 'additional', summary: 'https://additional.test' },
    ])
  })

  it.each([false, true])('supports flat and wrapped .mcp.json (wrapped: %s)', async (wrapped) => {
    const servers = { context7: { url: 'https://mcp.context7.com/mcp' } }
    await put('.mcp.json', wrapped ? { mcpServers: servers } : servers)
    expect((await readPluginSource(root))!.components.mcpServers).toEqual([
      { name: 'context7', summary: 'https://mcp.context7.com/mcp' },
    ])
  })

  it('loads nested commands and agents with namespaces and frontmatter names', async () => {
    await put('commands/db/migrate.md', md('migrate'))
    await put('agents/review/security.md', md('audit'))
    await put('agents/review/plain.md', 'Plain agent')
    const details = (await readPluginSource(root))!.components
    expect(details.commands).toEqual([{ name: 'db:migrate', description: 'Local content' }])
    expect(details.subagents).toEqual([
      { name: 'review:plain', description: undefined },
      { name: 'review:audit', description: 'Local content' },
    ])
  })

  it('loads a root skill only when there is no skills directory or declaration', async () => {
    await put('SKILL.md', md('root-skill'))
    expect((await readPluginSource(root))!.components.skills).toEqual([
      { name: 'root-skill', description: 'Local content' },
    ])
    expect((await readPluginSource(root, { skills: [] }))!.components.skills).toEqual([])
    await mkdir(path.join(root, 'skills'))
    expect((await readPluginSource(root))!.components.skills).toEqual([])
  })

  it('supports command path arrays and marketplace component declarations', async () => {
    await put('custom/one.md', md('one'))
    await put('custom/nested/two.md', md('two'))
    await put('custom-skill/SKILL.md', md('custom-skill'))
    const details = (await readPluginSource(root, {
      commands: ['./custom'],
      skills: ['./custom-skill'],
      hooks: { Stop: [{}] },
      mcpServers: { inline: { command: 'server' } },
    }))!.components
    expect(details.commands.map((row) => row.name)).toEqual(['nested:two', 'one'])
    expect(details.skills.map((row) => row.name)).toEqual(['custom-skill'])
    expect(details.hooks).toEqual([{ name: 'Stop' }])
    expect(details.mcpServers).toEqual([{ name: 'inline', summary: 'server' }])
  })

  it('does not read declarations or symlinks outside the source tree', async () => {
    await put('outside.md', md('secret'))
    await mkdir(path.join(root, 'plugin'))
    await symlink(path.join(root, 'outside.md'), path.join(root, 'plugin', 'linked.md'))
    const source = await readPluginSource(path.join(root, 'plugin'), {
      commands: ['../outside.md', './linked.md'],
      agents: ['../outside.md'],
    })
    expect(source!.components.commands).toEqual([])
    expect(source!.components.subagents).toEqual([])
    expect(await readPluginSource(path.join(root, 'absent'))).toBeUndefined()
  })
})
