// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { LocalSession, SessionIndexEntry } from '@/shared/session'

import { createSessionStorage } from './session-storage'

let dir: string
let store: ReturnType<typeof createSessionStorage>

const state = (claudeSessionId: string | null = null): LocalSession => ({
  claudeSessionId,
  claudeProjectDir: 'clotho-project-a',
  input: {
    prompt: 'Draft input',
    attachments: [],
    model: null,
    permissionMode: 'default',
    agent: null,
  },
})
const metadata = (projectId = 'project-a'): SessionIndexEntry => ({
  projectId,
  title: 'A managed conversation',
  isDraft: true,
  createdAt: 1_790_000_000_000,
  updatedAt: 1_790_000_001_000,
})
async function seed(id = 's1', projectId = 'project-a') {
  await store.sessionCreate({ sessionId: id, entry: metadata(projectId) })
  await store.sessionWrite({ sessionId: id, data: state() })
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'clotho-session-state-'))
  store = createSessionStorage(dir, 'home-project')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { force: true, recursive: true })
})

test('keeps list metadata and SDK identity in separate files', async () => {
  await seed()
  await store.sessionBindOwner({
    sessionId: 's1',
    projectId: 'project-a',
    claudeSessionId: 'sdk-session',
  })
  const index = JSON.parse(await readFile(path.join(dir, 'index.json'), 'utf8'))
  const detail = JSON.parse(await readFile(path.join(dir, 's1.json'), 'utf8'))
  expect(index).toEqual({ s1: metadata() })
  expect(detail).toEqual(state('sdk-session'))
  expect(index.s1).not.toHaveProperty('claudeSessionId')
  expect(index.s1).not.toHaveProperty('claudeProjectDir')
  expect(detail).not.toHaveProperty('projectId')
  expect(detail).not.toHaveProperty('projectPath')
})

test('completion retains the title, timestamps and saved input', async () => {
  await seed()
  await store.sessionCompleteDraft({ sessionId: 's1' })
  expect(await store.sessionList()).toEqual({ s1: { ...metadata(), isDraft: false } })
  expect(await store.sessionListDrafts()).toEqual({})
  expect(await store.sessionRead({ sessionId: 's1' })).toEqual(state())
})

test('serializes concurrent index writes without losing conversations', async () => {
  await Promise.all(
    ['one', 'two', 'three'].map((sessionId) =>
      store.sessionCreate({ sessionId, entry: metadata() }),
    ),
  )
  expect(Object.keys(await store.sessionList()).sort()).toEqual(['one', 'three', 'two'])
})

test('returns index snapshots that cannot mutate stored metadata', async () => {
  await seed()
  const result = await store.sessionList()
  result.s1.title = 'Changed outside storage'
  delete result.s1
  expect((await store.sessionList()).s1.title).toBe('A managed conversation')
})

test('preserves list flags and creation time when a stale metadata snapshot is saved', async () => {
  await seed()
  const now = 1_800_000_000_000
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const sessions = [{ sessionId: 's1' }]
  await store.sessionSetArchived({ sessions, archived: true })
  await store.sessionSetPinned({ sessions, pinned: true })
  await store.sessionSetUnread({ sessions, unread: 'success' })
  await store.sessionUpdate({
    sessionId: 's1',
    entry: { ...metadata(), title: 'Renamed', createdAt: now, updatedAt: now },
  })
  expect((await store.sessionList()).s1).toMatchObject({
    title: 'Renamed',
    createdAt: metadata().createdAt,
    updatedAt: now,
    archived: true,
    archivedAt: now,
    pinnedAt: now,
    unread: 'success',
    unreadAt: now,
  })
  await store.sessionCreate({ sessionId: 's1', entry: metadata() })
  expect((await store.sessionList()).s1.updatedAt).toBe(now)
})

test('clears flags through their dedicated actions with millisecond unarchive time', async () => {
  await seed()
  const sessions = [{ sessionId: 's1' }]
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  await store.sessionSetArchived({ sessions, archived: true })
  await store.sessionSetPinned({ sessions, pinned: true })
  await store.sessionSetUnread({ sessions, unread: 'error' })
  await store.sessionSetArchived({ sessions, archived: false })
  await store.sessionSetPinned({ sessions, pinned: false })
  await store.sessionSetUnread({ sessions, unread: null })
  expect((await store.sessionList()).s1).toEqual({ ...metadata(), unarchivedAt: 1_800_000_000_000 })
})

test('does not overwrite an established SDK identity or bucket with a stale input save', async () => {
  await seed()
  await store.sessionBindOwner({
    sessionId: 's1',
    projectId: 'project-a',
    claudeSessionId: 'sdk-bound',
  })
  await store.sessionWrite({
    sessionId: 's1',
    data: {
      ...state(),
      claudeProjectDir: 'stale-directory',
      input: { ...state().input, prompt: 'A newer input' },
    },
  })
  expect(await store.sessionRead({ sessionId: 's1' })).toEqual({
    ...state('sdk-bound'),
    input: { ...state().input, prompt: 'A newer input' },
  })
})

test('deletes only the indexed project conversations and leaves SDK records intact', async () => {
  await seed('project-a-session', 'project-a')
  await seed('project-b-session', 'project-b')
  const sdkFile = path.join(dir, 'sdk-transcript.jsonl')
  await writeFile(sdkFile, 'retained SDK content')
  await writeFile(path.join(dir, 'unindexed.json'), JSON.stringify(state()))
  await store.sessionDeleteProject({ projectId: 'project-a' })
  expect(await store.sessionList()).toEqual({ 'project-b-session': metadata('project-b') })
  expect(await store.sessionRead({ sessionId: 'project-a-session' })).toBeNull()
  expect(await store.sessionRead({ sessionId: 'project-b-session' })).toEqual(state())
  expect(await readFile(sdkFile, 'utf8')).toBe('retained SDK content')
  expect(await readFile(path.join(dir, 'unindexed.json'), 'utf8')).toContain('clotho-project-a')
})

test('rejects late writes after deleting a project, including new session IDs', async () => {
  await seed()
  await store.sessionDeleteProject({ projectId: 'project-a' })
  await expect(store.sessionWrite({ sessionId: 's1', data: state() })).rejects.toThrow('deleted')
  await expect(
    store.sessionCreate({ sessionId: 'late-session', entry: metadata() }),
  ).rejects.toThrow('deleted')
  expect(await store.sessionList()).toEqual({})
  expect(await readdir(dir)).not.toContain('s1.json')
})

test('deleting a single session removes its state and prevents late metadata writes', async () => {
  await seed()
  await store.sessionDelete({ sessionId: 's1' })
  await expect(store.sessionUpdate({ sessionId: 's1', entry: metadata() })).rejects.toThrow(
    'deleted',
  )
  await expect(
    store.sessionBindOwner({
      sessionId: 's1',
      projectId: 'project-a',
      claudeSessionId: 'too-late',
    }),
  ).rejects.toThrow('deleted')
  expect(await store.sessionRead({ sessionId: 's1' })).toBeNull()
})

test('rejects invalid session IDs and malformed metadata without escaping its directory', async () => {
  await expect(store.sessionWrite({ sessionId: '../outside', data: state() })).rejects.toThrow(
    'Invalid session id',
  )
  await expect(store.sessionRead({ sessionId: 'index' })).rejects.toThrow('Invalid session id')
  await expect(
    store.sessionCreate({
      sessionId: 'invalid',
      entry: { projectId: 'project-a', title: 'No timestamps' },
    }),
  ).rejects.toThrow('metadata')
})

test.each([
  '{bad',
  'null',
  '[]',
  '{}',
  JSON.stringify({ ...state('sdk-bound'), claudeProjectDir: '../invalid' }),
  JSON.stringify({ ...state('sdk-bound'), input: {} }),
])('rejects damaged session state and preserves the original file: %s', async (content) => {
  await seed()
  const file = path.join(dir, 's1.json')
  await writeFile(file, content)
  const index = await readFile(path.join(dir, 'index.json'), 'utf8')
  await expect(store.sessionRead({ sessionId: 's1' })).rejects.toThrow('Malformed session data')
  await expect(store.sessionWrite({ sessionId: 's1', data: state() })).rejects.toThrow(
    'Malformed session data',
  )
  await expect(
    store.sessionBindOwner({
      sessionId: 's1',
      projectId: 'project-a',
      claudeSessionId: 'replacement',
    }),
  ).rejects.toThrow('Malformed session data')
  expect(await readFile(file, 'utf8')).toBe(content)
  expect(await readFile(path.join(dir, 'index.json'), 'utf8')).toBe(index)

  // An externally repaired file can be read and saved again without restarting.
  await writeFile(file, JSON.stringify(state('sdk-bound')))
  expect(await store.sessionRead({ sessionId: 's1' })).toEqual(state('sdk-bound'))
  await store.sessionWrite({ sessionId: 's1', data: state() })
  expect(await store.sessionRead({ sessionId: 's1' })).toEqual(state('sdk-bound'))
})

test('reports filesystem read errors instead of treating the state as missing', async () => {
  await store.sessionCreate({ sessionId: 's1', entry: metadata() })
  const file = path.join(dir, 's1.json')
  await mkdir(file)
  await expect(store.sessionRead({ sessionId: 's1' })).rejects.toThrow(
    'Unable to read session state',
  )
  await expect(store.sessionWrite({ sessionId: 's1', data: state() })).rejects.toThrow(
    'Unable to read session state',
  )
  expect((await stat(file)).isDirectory()).toBe(true)
  expect((await readdir(dir)).sort()).toEqual(['index.json', 's1.json'])
})

test('treats a genuinely missing file as a new session and allows its first save', async () => {
  expect(await store.sessionRead({ sessionId: 's1' })).toBeNull()
  await store.sessionWrite({ sessionId: 's1', data: state() })
  expect(await store.sessionRead({ sessionId: 's1' })).toEqual(state())
})

test.each(['{bad', '[]', '{"s1":null}', '{"s1":{"projectId":"p"}}'])(
  'rejects a malformed index without replacing existing data: %s',
  async (content) => {
    await writeFile(path.join(dir, 'index.json'), content)
    await expect(store.initialize()).rejects.toThrow()
    await expect(store.sessionUpdate({ sessionId: 'new', entry: metadata() })).rejects.toThrow()
    expect(await readFile(path.join(dir, 'index.json'), 'utf8')).toBe(content)
  },
)

test('merges queued field updates into the latest index without overwriting other metadata', async () => {
  await seed()
  const updatedAt = 1_800_000_000_000
  await Promise.all([
    store.sessionUpdate({ sessionId: 's1', entry: { title: 'Renamed', customTitle: 'Renamed' } }),
    store.sessionUpdate({ sessionId: 's1', entry: { updatedAt } }),
    store.sessionUpdate({ sessionId: 's1', entry: { isDraft: false } }),
  ])
  const expected = {
    s1: { ...metadata(), title: 'Renamed', customTitle: 'Renamed', updatedAt, isDraft: false },
  }
  expect(await store.sessionList()).toEqual(expected)
  expect(JSON.parse(await readFile(path.join(dir, 'index.json'), 'utf8'))).toEqual(expected)
  expect(await createSessionStorage(dir, 'home-project').sessionList()).toEqual(expected)
})

test('does not replace existing metadata when an earlier creation request is repeated', async () => {
  await seed()
  await store.sessionUpdate({
    sessionId: 's1',
    entry: { title: 'Latest title', customTitle: 'Latest title', isDraft: false },
  })
  await store.sessionCreate({ sessionId: 's1', entry: metadata() })
  expect((await store.sessionList()).s1).toEqual({
    ...metadata(),
    title: 'Latest title',
    customTitle: 'Latest title',
    isDraft: false,
  })
  await expect(
    store.sessionUpdate({ sessionId: 'unknown', entry: { title: 'Orphan' } }),
  ).rejects.toThrow('Session not found')
})
