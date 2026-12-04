import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type {
  DraftSession,
  DraftSessionIndex,
  LocalSession,
  SessionIndex,
  SessionIndexEntry,
} from '@/shared/session'

import { assertSessionId, indexEntry, sessionData } from './session-data'

type Target = { sessionId: string; projectId?: string | null; claudeSessionId?: string | null }

export function createSessionStorage(dir: string, homeProjectId?: string) {
  const indexPath = path.join(dir, 'index.json')
  let index: SessionIndex = {}
  let queue: Promise<unknown> = Promise.resolve()
  let initialized: Promise<void> | undefined
  const removed = new Set<string>()
  const removedProjects = new Set<string>()
  const atomic = async (file: string, value: unknown) => {
    await mkdir(dir, { recursive: true })
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    await writeFile(tmp, JSON.stringify(value))
    await rename(tmp, file)
  }
  const initialize = () => {
    initialized ??= (async () => {
      let content: string
      try {
        content = await readFile(indexPath, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      const entries: unknown = JSON.parse(content)
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
        throw new Error('Invalid session index')
      }
      index = Object.fromEntries(
        Object.entries(entries).map(([id, entry]) => {
          assertSessionId(id)
          if (!entry || typeof entry !== 'object') throw new Error('Invalid session metadata')
          return [id, indexEntry(entry as SessionIndexEntry, homeProjectId)]
        }),
      )
    })()
    return initialized
  }
  const run = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(initialize).then(operation)
    queue = next.catch(() => {})
    return next
  }
  const ensureLive = (sessionId: string, projectId = index[sessionId]?.projectId) => {
    assertSessionId(sessionId)
    if (removed.has(sessionId) || (projectId && removedProjects.has(projectId))) {
      throw new Error('Session or project was deleted')
    }
  }
  const read = async (sessionId: string) => {
    assertSessionId(sessionId)
    if (removed.has(sessionId)) return null
    let content: string
    try {
      content = await readFile(path.join(dir, `${sessionId}.json`), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new Error('Unable to read session state', { cause: error })
    }
    let value: unknown
    try {
      value = JSON.parse(content)
    } catch (error) {
      throw new Error('Malformed session data', { cause: error })
    }
    const data = sessionData(value)
    if (!data) throw new Error('Malformed session data')
    return data
  }

  const saveIndex = () => atomic(indexPath, index)
  const update = async (sessionId: string, patch: Partial<SessionIndexEntry>) => {
    ensureLive(sessionId, patch.projectId)
    // The queue owns the latest index through the asynchronous save below.
    // Read and merge in memory without yielding between them.
    const previous = index[sessionId]
    const next = indexEntry({ ...previous, ...patch }, homeProjectId)
    // Metadata writes do not own list flags; dedicated actions update those atomically.
    if (previous) {
      for (const key of [
        'archived',
        'archivedAt',
        'unarchivedAt',
        'pinnedAt',
        'unread',
        'unreadAt',
      ] as const) {
        delete next[key]
        Object.assign(next, previous[key] === undefined ? {} : { [key]: previous[key] })
      }
      next.createdAt = previous.createdAt
      next.updatedAt = Math.max(previous.updatedAt ?? 0, next.updatedAt ?? 0)
    }
    index[sessionId] = next
    await saveIndex()
  }
  const setFlags = (targets: Target[], apply: (entry: SessionIndexEntry) => void) =>
    run(async () => {
      let changed = false
      for (const { sessionId } of targets) {
        const entry = index[sessionId]
        if (!entry) continue
        apply(entry)
        changed = true
      }
      if (changed) await saveIndex()
    })
  const eraseFile = async (sessionId: string) => {
    try {
      await unlink(path.join(dir, `${sessionId}.json`))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return {
    initialize,
    sessionList: () => run(async () => structuredClone(index)),
    sessionCreate: ({ sessionId, entry }: { sessionId: string; entry: SessionIndexEntry }) =>
      run(async () => {
        ensureLive(sessionId, entry.projectId)
        if (index[sessionId]) return false
        await update(sessionId, entry)
        return true
      }),
    sessionUpdate: ({
      sessionId,
      entry,
    }: {
      sessionId: string
      entry: Partial<SessionIndexEntry>
    }) =>
      run(async () => {
        ensureLive(sessionId)
        if (!index[sessionId]) throw new Error('Session not found')
        await update(sessionId, entry)
      }),
    sessionListDrafts: () =>
      run(async (): Promise<DraftSessionIndex> =>
        Object.fromEntries(
          Object.entries(index)
            .filter(([, entry]) => entry.isDraft)
            .map(([id, entry]) => [
              id,
              {
                projectId: entry.projectId,
                title: entry.title ?? '',
                createdAt: entry.createdAt ?? 0,
                updatedAt: entry.updatedAt ?? 0,
                ...(entry.pinnedAt !== undefined ? { pinnedAt: entry.pinnedAt } : {}),
              },
            ]),
        ),
      ),
    sessionRead: ({ sessionId }: { sessionId: string }) => run(() => read(sessionId)),
    sessionWrite: ({
      sessionId,
      data,
      draft,
    }: {
      sessionId: string
      data: LocalSession
      draft?: DraftSession
    }) =>
      run(async () => {
        const directoryOwner = data.claudeProjectDir?.startsWith('clotho-')
          ? data.claudeProjectDir.slice('clotho-'.length)
          : undefined
        ensureLive(sessionId, draft?.projectId ?? index[sessionId]?.projectId ?? directoryOwner)
        const previous = await read(sessionId)
        const next = sessionData({
          ...data,
          claudeProjectDir: previous?.claudeProjectDir ?? data.claudeProjectDir,
          claudeSessionId: previous?.claudeSessionId ?? data.claudeSessionId,
        })
        if (!next) throw new Error('Malformed session data')
        await atomic(path.join(dir, `${sessionId}.json`), next)
        if (draft) await update(sessionId, { ...draft, isDraft: true })
      }),
    sessionUpdateDraft: ({ sessionId, draft }: { sessionId: string; draft: DraftSession }) =>
      run(() => update(sessionId, { ...draft, isDraft: true })),
    sessionCompleteDraft: ({ sessionId }: { sessionId: string }) =>
      run(async () => {
        ensureLive(sessionId)
        if (index[sessionId]) {
          index[sessionId].isDraft = false
          await saveIndex()
        }
      }),
    sessionBindOwner: ({
      sessionId,
      claudeSessionId,
    }: {
      sessionId: string
      projectId: string | null
      claudeSessionId: string
    }) =>
      run(async () => {
        ensureLive(sessionId)
        const data = await read(sessionId)
        if (!data) throw new Error('Session state is missing')
        data.claudeSessionId = claudeSessionId
        await atomic(path.join(dir, `${sessionId}.json`), data)
      }),
    sessionSetArchived: ({ sessions, archived }: { sessions: Target[]; archived: boolean }) =>
      setFlags(sessions, (entry) => {
        if (archived) {
          entry.archived = true
          entry.archivedAt = Date.now()
        } else {
          delete entry.archived
          delete entry.archivedAt
          entry.unarchivedAt = Date.now()
        }
      }),
    sessionSetPinned: ({ sessions, pinned }: { sessions: Target[]; pinned: boolean }) =>
      setFlags(sessions, (entry) => {
        if (pinned) entry.pinnedAt ??= Date.now()
        else delete entry.pinnedAt
      }),
    sessionSetUnread: ({
      sessions,
      unread,
    }: {
      sessions: Target[]
      unread: 'success' | 'error' | null
    }) =>
      setFlags(sessions, (entry) => {
        if (unread) {
          entry.unread = unread
          entry.unreadAt = Date.now()
        } else {
          delete entry.unread
          delete entry.unreadAt
        }
      }),
    sessionDelete: ({ sessionId, reusable = false }: { sessionId: string; reusable?: boolean }) =>
      run(async () => {
        assertSessionId(sessionId)
        if (!reusable) removed.add(sessionId)
        await eraseFile(sessionId)
        delete index[sessionId]
        await saveIndex()
      }),
    sessionDeleteProject: ({ projectId }: { projectId: string }) =>
      run(async () => {
        removedProjects.add(projectId)
        const ids = Object.keys(index).filter((id) => index[id].projectId === projectId)
        for (const id of ids) {
          removed.add(id)
          await eraseFile(id)
          delete index[id]
        }
        await saveIndex()
      }),
  }
}

export type SessionStorage = ReturnType<typeof createSessionStorage>
