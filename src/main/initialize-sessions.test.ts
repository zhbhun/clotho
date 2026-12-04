// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import {
  listClaudeProjects,
  readRegisteredProjects,
  writeRegisteredProjects,
} from './claude/projects'
import { initializeSessions } from './initialize-sessions'

const sdk = vi.hoisted(() => ({ listSessions: vi.fn() }))
vi.mock('@anthropic-ai/claude-agent-sdk', () => sdk)

let directory: string
let sessions: string
let projectFile: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'clotho-initialize-sessions-'))
  sessions = path.join(directory, 'sessions')
  projectFile = path.join(directory, 'projects.json')
  await mkdir(sessions)
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(directory, 'claude'))
  sdk.listSessions.mockReset().mockRejectedValue(new Error('SDK discovery is forbidden'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

test('initializes an empty catalog and a stable work project without scanning session files', async () => {
  const orphan = JSON.stringify({ projectId: 'unregistered', projectPath: '/old-project' })
  await writeFile(path.join(sessions, 'orphan.json'), orphan)
  const externalDirectory = path.join(directory, 'claude', 'projects', 'sdk-only-project')
  await mkdir(externalDirectory, { recursive: true })
  const externalFile = path.join(externalDirectory, 'external.jsonl')
  await writeFile(externalFile, 'External conversation')

  const storage = await initializeSessions(sessions, projectFile)
  const projects = await listClaudeProjects(projectFile)
  expect(projects).toEqual([
    expect.objectContaining({ name: 'work', path: os.homedir(), is_home: true }),
  ])
  expect(projects[0].id).toMatch(/^[0-9a-f-]{36}$/)
  expect(await storage.sessionList()).toEqual({})
  const restarted = await initializeSessions(sessions, projectFile)
  expect(await listClaudeProjects(projectFile)).toEqual(projects)
  expect(await restarted.sessionList()).toEqual({})
  expect(await readdir(sessions)).toEqual(['orphan.json'])
  expect(await readFile(path.join(sessions, 'orphan.json'), 'utf8')).toBe(orphan)
  expect(await readFile(externalFile, 'utf8')).toBe('External conversation')
  expect(sdk.listSessions).not.toHaveBeenCalled()
})

test('loads only indexed sessions and preserves registered project identities', async () => {
  await writeRegisteredProjects(
    [
      { id: 'project', path: path.join(directory, 'missing'), created_at: 10 },
      { id: 'work', path: os.homedir(), name: 'work', created_at: 11 },
    ],
    projectFile,
  )
  const index = {
    s1: {
      projectId: 'project',
      title: 'Managed conversation',
      isDraft: false,
      createdAt: 1000,
      updatedAt: 2000,
    },
  }
  await writeFile(path.join(sessions, 'index.json'), JSON.stringify(index))
  // Startup needs the catalog only; individual detail files load on demand.
  await writeFile(path.join(sessions, 's1.json'), '{unreadable detail')
  const storage = await initializeSessions(sessions, projectFile)
  expect(await storage.sessionList()).toEqual(index)
  expect((await readRegisteredProjects(projectFile)).map((project) => project.id)).toEqual([
    'project',
    'work',
  ])
  expect(sdk.listSessions).not.toHaveBeenCalled()
})
