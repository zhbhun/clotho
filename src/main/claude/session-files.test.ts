// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { forkSession, getSessionMessages } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionEnvironment, sessionFileStore, sessionProjectDir } from './session-files'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'clotho-session-files-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

it('keeps SDK records in their fixed namespace after the working directory changes', async () => {
  const sessionId = randomUUID()
  const userId = randomUUID()
  const assistantId = randomUUID()
  const oldCwd = path.join(directory, 'old-project')
  const newCwd = path.join(directory, 'new-project')
  const projectDir = sessionProjectDir(oldCwd, 'clotho-project', directory)
  const file = path.join(projectDir, `${sessionId}.jsonl`)
  await mkdir(projectDir, { recursive: true })
  const source = [
    {
      type: 'user',
      uuid: userId,
      parentUuid: null,
      sessionId,
      cwd: oldCwd,
      message: { role: 'user', content: 'Remember this conversation.' },
    },
    {
      type: 'assistant',
      uuid: assistantId,
      parentUuid: userId,
      sessionId,
      cwd: oldCwd,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Remembered.' }] },
    },
  ]
    .map((entry) => JSON.stringify(entry) + '\n')
    .join('')
  await writeFile(file, source)
  expect(sessionProjectDir(newCwd, 'clotho-project', directory)).toBe(projectDir)
  const store = sessionFileStore(projectDir)
  const messages = await getSessionMessages(sessionId, { dir: newCwd, sessionStore: store })
  expect(messages.map((message) => message.uuid)).toEqual([userId, assistantId])
  const fork = await forkSession(sessionId, {
    dir: newCwd,
    sessionStore: store,
    upToMessageId: assistantId,
  })
  expect(fork.sessionId).not.toBe(sessionId)
  expect(await readFile(file, 'utf8')).toBe(source)
  expect(
    await getSessionMessages(fork.sessionId, { dir: newCwd, sessionStore: store }),
  ).toHaveLength(2)
})

it('uses per-query storage environments without changing another project or Keychain identity', () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', '')
  vi.stubEnv('CLAUDE_CODE_PROJECT_DIR_NAME', '')
  const first = sessionEnvironment('clotho-first')
  const second = sessionEnvironment('clotho-second')
  expect(first.CLAUDE_CONFIG_DIR).toBe(path.join(os.homedir(), '.claude'))
  expect(first.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe('')
  expect(first.CLAUDE_CODE_PROJECT_DIR_NAME).toBe('clotho-first')
  expect(second.CLAUDE_CODE_PROJECT_DIR_NAME).toBe('clotho-second')
  expect(process.env.CLAUDE_CODE_PROJECT_DIR_NAME).toBe('')
  vi.stubEnv('CLAUDE_CONFIG_DIR', directory)
  vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', undefined)
  expect(sessionEnvironment('clotho-first').CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(directory)
  expect(() => sessionEnvironment('../invalid')).toThrow('Invalid Claude project directory')
  expect(() => sessionEnvironment('x'.repeat(65))).toThrow('Invalid Claude project directory')
})

it('reads nested subagent metadata and deletes only the requested SDK session', async () => {
  const store = sessionFileStore(directory)
  const sessionId = randomUUID()
  const otherId = randomUUID()
  const key = { projectKey: 'ignored-cwd-key', sessionId }
  await store.append(key, [{ type: 'user', message: { role: 'user', content: 'hello' } }])
  await store.append({ ...key, sessionId: otherId }, [{ type: 'user' }])
  await store.append({ ...key, subpath: 'subagents/agent-worker' }, [{ type: 'assistant' }])
  await writeFile(
    path.join(directory, sessionId, 'subagents', 'agent-worker.meta.json'),
    JSON.stringify({ toolUseId: 'tool-1' }),
  )
  expect(await store.listSubkeys?.(key)).toEqual(['subagents/agent-worker'])
  expect(await store.load({ ...key, subpath: 'subagents/agent-worker' })).toEqual([
    { type: 'assistant' },
    { type: 'agent_metadata', toolUseId: 'tool-1' },
  ])
  await store.delete?.(key)
  expect(await store.load(key)).toBeNull()
  expect(await store.load({ ...key, sessionId: otherId })).toEqual([{ type: 'user' }])
  await expect(store.load({ ...key, subpath: '../outside' })).rejects.toThrow(
    'Invalid session subpath',
  )
})
