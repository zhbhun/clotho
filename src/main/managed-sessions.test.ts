// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { ClaudeSessionQueryEnsureResult } from '@/shared/rpc'

import type { ModelProxy } from './claude/model-proxy'
import type { SessionQueryRegistry } from './claude/session-registry'
import { createManagedSessions } from './managed-sessions'
import { createSessionStorage } from './session-storage'

const sdk = vi.hoisted(() => ({
  loadSessionHistory: vi.fn(async () => []),
  listSessionSubagents: vi.fn(async () => []),
  loadSubagentMessages: vi.fn(async () => []),
  loadWorkflowRuns: vi.fn(async () => []),
  resolveSessionEditAnchor: vi.fn(async () => ({ strategy: 'fresh' })),
  forkSessionAtMessage: vi.fn(async () => ({ sessionId: 'sdk-fork' })),
  deleteSession: vi.fn(async () => {}),
  rewindSessionFiles: vi.fn(async () => ({ canRewind: true })),
  sampleSessionContextUsage: vi.fn(async () => null),
  dropTrailingTurn: vi.fn(async () => ({ dropped: true, removedSession: false })),
  purgeDeadPairs: vi.fn(async () => ({ removed: 0 })),
}))
const projects = vi.hoisted(() => ({
  projectPathForId: vi.fn(async () => '/new/project'),
  readRegisteredProjects: vi.fn(async () => [
    {
      id: 'project-a',
      path: '/new/project',
      created_at: 0,
      additional_directories: ['/shared/current'],
    },
  ]),
  updateProject: vi.fn(async () => ({
    id: 'project-a',
    path: '/new/project',
    sessions: [],
    created_at: 0,
  })),
  removeProject: vi.fn(async () => {}),
}))
vi.mock('./claude/projects', () => projects)
vi.mock('./claude/session', () => sdk)
vi.mock('./claude/workspace', () => sdk)
vi.mock('./claude/runner', () => sdk)
vi.mock('./claude/transcript', () => sdk)

const result: ClaudeSessionQueryEnsureResult = {
  streamId: 'live-stream',
  state: {
    claudeSessionId: 'sdk-original',
    status: 'ready',
    turnInFlight: false,
    pendingToolRequests: [],
    backgroundTaskIds: [],
  },
  replay: [],
}
const registry = {
  ensure: vi.fn(async () => result),
  rebuild: vi.fn(async () => result),
  closeSessions: vi.fn<SessionQueryRegistry['closeSessions']>(async () => {}),
  close: vi.fn(async () => {}),
  push: vi.fn(async () => {}),
  sampleContextUsage: vi.fn(async () => null),
  hasLiveQuery: vi.fn(() => false),
}
let dir: string
let cwd: string
let storage: ReturnType<typeof createSessionStorage>
let managed: ReturnType<typeof createManagedSessions>
async function seed(id = 'local-session', projectId = 'project-a') {
  await storage.sessionCreate({
    sessionId: id,
    entry: {
      projectId,
      title: 'Original title',
      customTitle: 'Original title',
      isDraft: false,
      createdAt: 1_790_000_000_000,
      updatedAt: 1_790_000_001_000,
    },
  })
  await storage.sessionWrite({
    sessionId: id,
    data: {
      claudeSessionId: 'sdk-original',
      claudeProjectDir: 'original-fixed-bucket',
      input: {
        prompt: 'Unsent input',
        attachments: [{ name: 'draft.txt', path: '/draft.txt' }],
        model: 'provider/model',
        agent: null,
        permissionMode: 'default',
        recalledFromMessage: 'old-message',
      },
      contextUsage: {
        anchorMessageId: 'old-message',
        snapshot: {
          model: 'model',
          totalTokens: 1,
          maxTokens: 10,
          rawMaxTokens: 10,
          percentage: 10,
          categories: [],
        },
      },
    },
  })
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
beforeEach(async () => {
  vi.clearAllMocks()
  registry.closeSessions.mockImplementation(async () => {})
  registry.push.mockImplementation(async () => {})
  dir = await mkdtemp(path.join(os.tmpdir(), 'clotho-managed-sessions-'))
  cwd = path.join(dir, 'current-project')
  await mkdir(cwd)
  projects.projectPathForId.mockResolvedValue(cwd)
  projects.readRegisteredProjects.mockResolvedValue([
    { id: 'project-a', path: cwd, created_at: 0, additional_directories: ['/shared/current'] },
  ])
  storage = createSessionStorage(dir, 'home-project')
  managed = createManagedSessions(
    storage,
    registry as unknown as SessionQueryRegistry,
    {} as ModelProxy,
  )
  await seed()
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

test('resolves the local identity and fixed bucket before reading SDK history', async () => {
  await managed.getSessionMessages({ sessionId: 'local-session', projectId: 'project-a' })
  expect(sdk.loadSessionHistory).toHaveBeenCalledWith({
    sessionId: 'sdk-original',
    projectId: 'project-a',
    claudeProjectDir: 'original-fixed-bucket',
  })
  await expect(
    managed.getSessionMessages({ sessionId: 'local-session', projectId: 'another-project' }),
  ).rejects.toThrow('not found')
  expect(sdk.loadSessionHistory).toHaveBeenCalledTimes(1)
})

test('starts and rebuilds sessions in the current project directory, overriding stale renderer values', async () => {
  const params = {
    sessionId: 'local-session',
    claudeSessionId: 'stale-sdk-id',
    options: {
      cwd: '/old/project',
      claudeProjectDir: 'stale-bucket',
      additionalDirectories: ['/old/shared'],
    },
  }
  await managed.sessionQueryEnsure(params)
  expect(registry.ensure).toHaveBeenCalledWith({
    ...params,
    claudeSessionId: 'sdk-original',
    options: {
      cwd,
      claudeProjectDir: 'original-fixed-bucket',
      additionalDirectories: ['/shared/current'],
    },
  })
  await managed.sessionQueryRebuild({ ...params, reason: 'recovery', projectId: 'project-a' })
  expect(registry.rebuild).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'local-session',
      claudeSessionId: 'sdk-original',
      reason: 'recovery',
      options: expect.objectContaining({
        cwd,
        claudeProjectDir: 'original-fixed-bucket',
      }),
    }),
  )
})

test('records a fork directly in the managed index and state without scanning the SDK', async () => {
  const fork = await managed.forkSession({
    sessionId: 'local-session',
    projectId: 'project-a',
    messageId: 'branch-point',
  })
  expect(sdk.forkSessionAtMessage).toHaveBeenCalledWith({
    sessionId: 'sdk-original',
    projectId: 'project-a',
    messageId: 'branch-point',
    claudeProjectDir: 'original-fixed-bucket',
  })
  expect(fork.sessionId).not.toBe('sdk-fork')
  expect(fork.sessionId).not.toBe('local-session')
  expect((await storage.sessionList())[fork.sessionId]).toMatchObject({
    projectId: 'project-a',
    title: 'Original title',
    isDraft: false,
  })
  expect(await storage.sessionRead({ sessionId: fork.sessionId })).toEqual({
    claudeSessionId: 'sdk-fork',
    claudeProjectDir: 'original-fixed-bucket',
    input: {
      prompt: '',
      attachments: [],
      model: 'provider/model',
      agent: null,
      permissionMode: 'default',
    },
  })
  expect((await storage.sessionRead({ sessionId: 'local-session' }))?.input.prompt).toBe(
    'Unsent input',
  )
})

test('refuses path changes while the registry reports running tasks and closes idle project queries before updating', async () => {
  const params = { projectId: 'project-a', name: 'Project', path: '/newer/project' }
  registry.closeSessions.mockRejectedValueOnce(new Error('running tasks'))
  await expect(managed.updateProject(params)).rejects.toThrow('running tasks')
  expect(projects.updateProject).not.toHaveBeenCalled()
  await managed.updateProject(params)
  expect(registry.closeSessions).toHaveBeenLastCalledWith(['local-session'], true)
  expect(projects.updateProject).toHaveBeenCalledWith({
    ...params,
    additionalDirectories: ['/shared/current'],
  })
})

test('removes only Clotho data for the project and keeps SDK transcripts and other projects', async () => {
  await seed('other-project-session', 'project-b')
  const sdkRecord = path.join(dir, 'preserved-sdk.jsonl')
  await writeFile(sdkRecord, 'SDK history stays here')
  await managed.removeProject({ projectId: 'project-a' })
  expect(registry.closeSessions).toHaveBeenCalledWith(['local-session'])
  expect(projects.removeProject).toHaveBeenCalledWith({ projectId: 'project-a' })
  expect(await storage.sessionRead({ sessionId: 'local-session' })).toBeNull()
  expect(Object.keys(await storage.sessionList())).toEqual(['other-project-session'])
  expect(await readFile(sdkRecord, 'utf8')).toBe('SDK history stays here')
  expect(sdk.deleteSession).not.toHaveBeenCalled()
})

test('blocks new queries and stream pushes until a project directory change finishes', async () => {
  await managed.sessionQueryEnsure({ sessionId: 'local-session', options: {} })
  const closing = deferred()
  const entered = deferred()
  registry.closeSessions.mockImplementationOnce(async () => {
    entered.resolve()
    await closing.promise
  })
  const change = managed.updateProject({
    projectId: 'project-a',
    name: 'Project',
    path: '/newer/project',
  })
  await entered.promise
  await expect(
    managed.sessionQueryEnsure({ sessionId: 'local-session', options: {} }),
  ).rejects.toThrow('changing')
  expect(() => managed.sessionQueryPush({ streamId: 'live-stream', text: 'too early' })).toThrow(
    'changing',
  )
  expect(registry.push).not.toHaveBeenCalled()
  closing.resolve()
  await change
  await managed.sessionQueryEnsure({ sessionId: 'local-session', options: {} })
  expect(registry.ensure).toHaveBeenCalledTimes(2)
})

test('propagates stream push completion and failures to its caller', async () => {
  const pending = deferred()
  registry.push.mockReturnValueOnce(pending.promise)
  const result = managed.sessionQueryPush({ streamId: 'live-stream', text: 'hello' })
  expect(result).toBe(pending.promise)
  pending.resolve()
  await result
  registry.push.mockRejectedValueOnce(new Error('attachment preparation failed'))
  await expect(
    managed.sessionQueryPush({ streamId: 'live-stream', text: 'second' }),
  ).rejects.toThrow('attachment preparation failed')
})

test('stores SDK initialization identity in the detail and result activity in the list index', async () => {
  await managed.sessionQueryEnsure({ sessionId: 'local-session', options: {} })
  await managed.recordOutput('live-stream', {
    type: 'system',
    subtype: 'init',
    session_id: 'sdk-returned',
  } as SDKMessage)
  await managed.recordOutput('live-stream', { type: 'result' } as SDKMessage)
  expect((await storage.sessionRead({ sessionId: 'local-session' }))?.claudeSessionId).toBe(
    'sdk-returned',
  )
  const entry = (await storage.sessionList())['local-session']
  expect(entry).not.toHaveProperty('claudeSessionId')
  expect(entry.updatedAt).toBeGreaterThan(1_790_000_001_000)
})

test('keeps an unavailable project and its index while refusing to start the SDK', async () => {
  const before = await storage.sessionList()
  projects.projectPathForId.mockResolvedValue(path.join(dir, 'missing-project'))
  await expect(
    managed.sessionQueryEnsure({ sessionId: 'local-session', options: {} }),
  ).rejects.toThrow('Project directory is unavailable')
  expect(registry.ensure).not.toHaveBeenCalled()
  expect(await storage.sessionList()).toEqual(before)
  expect(await storage.sessionRead({ sessionId: 'local-session' })).not.toBeNull()
})

test('can delete a local index entry even when its individual state file is missing', async () => {
  await unlink(path.join(dir, 'local-session.json'))
  await managed.deleteSession({ sessionId: 'local-session', projectId: 'project-a' })
  expect(registry.close).toHaveBeenCalledWith('local-session')
  expect(sdk.deleteSession).not.toHaveBeenCalled()
  expect(await storage.sessionList()).toEqual({})
})

test('allows explicit deletion of damaged local state without touching unknown SDK transcripts', async () => {
  await writeFile(path.join(dir, 'local-session.json'), '{bad')
  await managed.deleteSession({ sessionId: 'local-session', projectId: 'project-a' })
  expect(registry.close).toHaveBeenCalledWith('local-session')
  expect(sdk.deleteSession).not.toHaveBeenCalled()
  expect(await storage.sessionList()).toEqual({})
  await expect(readFile(path.join(dir, 'local-session.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

test('does not force an old SDK binding into a fresh query when resume was not requested', async () => {
  await managed.sessionQueryEnsure({
    sessionId: 'local-session',
    options: { sessionId: 'fresh-reserved-id' },
  })
  expect(registry.ensure).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'local-session',
      claudeSessionId: undefined,
      options: expect.objectContaining({ sessionId: 'fresh-reserved-id', cwd }),
    }),
  )
})

test('allows name and icon changes during a run when the effective directories stay the same', async () => {
  registry.closeSessions.mockRejectedValueOnce(new Error('a turn is running'))
  await managed.updateProject({
    projectId: 'project-a',
    name: 'A new name',
    icon: { type: 'emoji', char: 'X' },
    path: cwd,
    additionalDirectories: ['/shared/current/', ' /shared/current '],
  })
  expect(registry.closeSessions).not.toHaveBeenCalled()
  expect(projects.updateProject).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'A new name', path: cwd }),
  )
  registry.closeSessions.mockReset().mockResolvedValue(undefined)
})
