import { act, renderHook, waitFor } from '@testing-library/react'
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SessionIndex } from '@/shared/session'

import { claude } from '../../../services/claude/claude'
import { requestFromDesktop } from '../../../services/desktop/client'
import { sessionPersistence } from '../services/session-persistence'
import { materializeUnsavedDraft } from '../services/session-records'
import { useWorkbenchStore } from '../stores/workbench-store'
import { useProjects } from './use-projects'

vi.mock('../../../services/desktop/client', () => ({
  isDesktopRuntime: () => true,
  requestFromDesktop: vi.fn(),
  listenDesktopEvent: vi.fn(() => Promise.resolve(() => {})),
}))

const PROJECT = {
  id: 'project-1',
  path: '/workspace/project-1',
  sessions: ['session-1'],
  created_at: 0,
}

const REMOTE_SESSION = {
  id: 'session-1',
  project_id: PROJECT.id,
  project_path: PROJECT.path,
  created_at: 1,
  title: 'Original title',
}

const INDEX = {
  [REMOTE_SESSION.id]: {
    projectId: PROJECT.id,
    title: REMOTE_SESSION.title,
    isDraft: false,
    createdAt: REMOTE_SESSION.created_at * 1000,
    updatedAt: REMOTE_SESSION.created_at * 1000,
  },
}

const SECOND_PROJECT = {
  id: 'project-2',
  path: '/workspace/project-2',
  sessions: [],
  created_at: 0,
}

const WORK_PROJECT = {
  id: 'work-project',
  path: '/Users/me',
  name: 'work',
  is_home: true,
  sessions: [],
  created_at: 0,
}

beforeEach(async () => {
  localStorage.clear()
  await sessionPersistence.initialize()
  useWorkbenchStore.getState().reset()
  vi.mocked(requestFromDesktop).mockImplementation(async (command, params) => {
    if (command === 'claudeListProjects') return [PROJECT, WORK_PROJECT]
    if (command === 'sessionList') return INDEX
    if (command === 'claudeListSessions') {
      const { projectId } = params as { projectId: string }
      return projectId === PROJECT.id ? [REMOTE_SESSION] : []
    }
    if (command === 'claudeGetProjectGitBranch') return null
    return undefined
  })
})

afterEach(() => {
  vi.mocked(requestFromDesktop).mockReset()
  vi.restoreAllMocks()
  useWorkbenchStore.getState().reset()
})

describe('useProjects session actions', () => {
  it('resolves the initial unselected draft onto the work default project', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const state = useWorkbenchStore.getState()
    expect(state.currentProjectId).toBe(WORK_PROJECT.id)
    const session = state.currentSessionId ? state.sessions[state.currentSessionId] : undefined
    expect(session).toMatchObject({ project_id: WORK_PROJECT.id, project_path: WORK_PROJECT.path })
    expect(result.current.projects.find((project) => project.is_home)?.id).toBe(WORK_PROJECT.id)
  })

  it('loads the local index once without enumerating SDK sessions or input files', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(requestFromDesktop).toHaveBeenCalledWith('sessionList', {})
    expect(
      vi.mocked(requestFromDesktop).mock.calls.filter(([name]) => name === 'sessionList'),
    ).toHaveLength(1)
    expect(requestFromDesktop).not.toHaveBeenCalledWith('claudeListSessions', expect.anything())
    expect(requestFromDesktop).not.toHaveBeenCalledWith('sessionRead', expect.anything())
    expect(useWorkbenchStore.getState().sessions[REMOTE_SESSION.id]).toMatchObject({
      title: REMOTE_SESSION.title,
      claudeSessionId: null,
      isDraft: false,
    })
  })

  it('reports an index read failure and recovers on retry', async () => {
    let shouldFail = true
    vi.mocked(requestFromDesktop).mockImplementation(async (command) => {
      if (command === 'claudeListProjects') return [PROJECT]
      if (command === 'sessionList') {
        if (shouldFail) throw new Error('Session index unavailable')
        return INDEX
      }
      if (command === 'claudeGetProjectGitBranch') return null
      return undefined
    })

    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.projectListError).toBe('Session index unavailable'))
    shouldFail = false
    await act(() => result.current.refreshProjects())
    expect(result.current.projectListError).toBeNull()
    expect(useWorkbenchStore.getState().sessions[REMOTE_SESSION.id]).toBeDefined()
  })

  it('shows the catalog while git branch loading is pending', async () => {
    vi.mocked(requestFromDesktop).mockImplementation(async (command) => {
      if (command === 'claudeListProjects') return [PROJECT]
      if (command === 'sessionList') return INDEX
      if (command === 'claudeGetProjectGitBranch') return new Promise(() => {})
      return undefined
    })
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.hasLoadedCatalog).toBe(true))
    expect(result.current.isLoading).toBe(false)
    expect(useWorkbenchStore.getState().sessions[REMOTE_SESSION.id]).toBeDefined()
  })

  it('ignores an older refresh result that finishes after a newer refresh', async () => {
    const pendingProjectLists: Array<{
      promise: Promise<(typeof PROJECT)[]>
      resolve: (projects: (typeof PROJECT)[]) => void
    }> = []
    let projectListRequestCount = 0

    vi.mocked(requestFromDesktop).mockImplementation(async (command, params) => {
      if (command === 'claudeListProjects') {
        projectListRequestCount += 1
        if (projectListRequestCount === 1) return [PROJECT]

        let resolve!: (projects: (typeof PROJECT)[]) => void
        const promise = new Promise<(typeof PROJECT)[]>((complete) => {
          resolve = complete
        })
        pendingProjectLists.push({ promise, resolve })
        return promise
      }
      if (command === 'sessionList') return INDEX
      if (command === 'claudeListSessions') {
        const { projectId } = params as { projectId: string }
        return projectId === PROJECT.id ? [REMOTE_SESSION] : []
      }
      if (command === 'claudeGetProjectGitBranch') return null
      return undefined
    })

    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    let olderRefresh!: Promise<void>
    let newerRefresh!: Promise<void>
    act(() => {
      olderRefresh = result.current.refreshProjects()
      newerRefresh = result.current.refreshProjects()
    })
    await waitFor(() => expect(pendingProjectLists).toHaveLength(2))

    await act(async () => {
      pendingProjectLists[1].resolve([SECOND_PROJECT])
      await newerRefresh
    })
    await act(async () => {
      pendingProjectLists[0].resolve([PROJECT])
      await olderRefresh
    })

    expect(result.current.projects.map((project) => project.id)).toContain(SECOND_PROJECT.id)
    expect(result.current.projects.map((project) => project.id)).not.toContain(PROJECT.id)
    expect(result.current.isLoading).toBe(false)
  })

  it('reloads a catalog read that predates creation and later closes a remotely deleted tab', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    let latest: SessionIndex = { ...INDEX }
    let finishProjects!: (projects: (typeof PROJECT)[]) => void
    const delayedProjects = new Promise<(typeof PROJECT)[]>((resolve) => {
      finishProjects = resolve
    })
    let projectReads = 0
    let indexReads = 0
    vi.mocked(requestFromDesktop).mockImplementation(async (command) => {
      if (command === 'claudeListProjects')
        return ++projectReads === 1 ? delayedProjects : [PROJECT, WORK_PROJECT]
      if (command === 'sessionList') {
        indexReads++
        return structuredClone(latest)
      }
      if (command === 'claudeGetProjectGitBranch') return null
      return undefined
    })
    vi.spyOn(claude, 'createLocalSession').mockImplementation(async (id, entry) => {
      latest = { ...latest, [id]: entry }
    })
    vi.spyOn(sessionPersistence, 'update').mockResolvedValue()
    vi.spyOn(sessionPersistence, 'flush').mockResolvedValue()
    let oldRefresh!: Promise<void>
    act(() => {
      oldRefresh = result.current.refreshProjects()
    })
    let id!: string
    await act(async () => {
      id = useWorkbenchStore.getState().createDraftSession(PROJECT.id)
      useWorkbenchStore.getState().selectSession(id)
      await materializeUnsavedDraft(id, {
        prompt: 'B',
        selectedProviderId: null,
        selectedModelId: null,
        selectedAgent: null,
        permissionMode: 'default',
      })
    })
    await act(async () => {
      finishProjects([PROJECT, WORK_PROJECT])
      await oldRefresh
    })
    expect(indexReads).toBe(2)
    expect(useWorkbenchStore.getState().sessions[id]).toBeDefined()
    expect(useWorkbenchStore.getState().currentSessionId).toBe(id)

    // A subsequent read must reflect another window's real deletion of B.
    delete latest[id]
    await act(() => result.current.refreshProjects())
    const state = useWorkbenchStore.getState()
    expect(state.sessions[id]).toBeUndefined()
    expect(Object.values(state.sessionTabsByWorkspace).flat()).not.toContain(id)
    expect(state.currentSessionId).not.toBe(id)
  })

  it('keeps initial loading complete while a background refresh is pending', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    let finishProjects!: (projects: (typeof PROJECT)[]) => void
    const projects = new Promise<(typeof PROJECT)[]>((resolve) => {
      finishProjects = resolve
    })
    vi.mocked(requestFromDesktop).mockImplementation(async (command) => {
      if (command === 'claudeListProjects') return projects
      if (command === 'sessionList') return INDEX
      if (command === 'claudeListSessions') return [REMOTE_SESSION]
      if (command === 'claudeGetProjectGitBranch') return null
      return undefined
    })

    let refresh!: Promise<void>
    act(() => {
      refresh = result.current.refreshProjects()
    })

    expect(result.current.isLoading).toBe(true)
    expect(result.current.hasLoadedCatalog).toBe(true)
    expect(result.current.isInitialLoading).toBe(false)

    await act(async () => {
      finishProjects([PROJECT])
      await refresh
    })
  })

  it('renames a session in the local index without changing the SDK transcript', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const session = useWorkbenchStore.getState().sessions[REMOTE_SESSION.id]
    vi.mocked(requestFromDesktop).mockClear()

    expect(result.current.renameSession).toBeTypeOf('function')
    await act(() => result.current.renameSession?.(session.id, 'Renamed session'))

    expect(requestFromDesktop).toHaveBeenCalledWith('sessionUpdate', {
      sessionId: REMOTE_SESSION.id,
      entry: expect.objectContaining({ title: 'Renamed session', customTitle: 'Renamed session' }),
    })
    expect(requestFromDesktop).not.toHaveBeenCalledWith('claudeRenameSession', expect.anything())
    expect(useWorkbenchStore.getState().sessions[REMOTE_SESSION.id]?.title).toBe('Renamed session')
  })

  it('renames a draft locally without sending a desktop request', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    let draftId = ''
    act(() => {
      draftId = useWorkbenchStore.getState().createDraftSession(PROJECT.id, 'Draft title')
    })
    const draft = useWorkbenchStore.getState().sessions[draftId]
    vi.mocked(requestFromDesktop).mockClear()

    expect(result.current.renameSession).toBeTypeOf('function')
    await act(() => result.current.renameSession?.(draft.id, 'Local draft'))

    expect(requestFromDesktop).not.toHaveBeenCalledWith('claudeRenameSession', expect.anything())
    expect(useWorkbenchStore.getState().sessions[draftId]?.title).toBe('Local draft')
  })

  it('deletes a remote session only after the desktop request succeeds', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const session = useWorkbenchStore.getState().sessions[REMOTE_SESSION.id]

    expect(result.current.deleteSession).toBeTypeOf('function')
    await act(() => result.current.deleteSession?.(session.id))

    expect(requestFromDesktop).toHaveBeenCalledWith('claudeDeleteSession', {
      projectId: PROJECT.id,
      sessionId: REMOTE_SESSION.id,
    })
    expect(useWorkbenchStore.getState().sessions[REMOTE_SESSION.id]).toBeUndefined()
  })
})

describe('useProjects window title', () => {
  it('titles the window session — project — Clotho for a selected session', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => {
      useWorkbenchStore.getState().selectWorkspace(PROJECT.id)
      useWorkbenchStore.getState().selectSession(REMOTE_SESSION.id)
    })

    expect(document.title).toBe('Original title — project-1 — Clotho')
  })

  it('degrades to project — Clotho without a selected session and Clotho on home', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => {
      useWorkbenchStore.getState().selectWorkspace(PROJECT.id)
    })
    expect(document.title).toBe('project-1 — Clotho')

    act(() => {
      useWorkbenchStore.getState().selectWorkspace(null)
    })
    expect(document.title).toBe('Clotho')
  })

  it('truncates a session segment past 32 characters and keeps the project whole', async () => {
    const { result } = renderHook(() => useProjects())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    act(() => {
      useWorkbenchStore.getState().selectWorkspace(PROJECT.id)
      useWorkbenchStore.getState().selectSession(REMOTE_SESSION.id)
    })

    act(() => {
      useWorkbenchStore.getState().setSessionTitle(REMOTE_SESSION.id, 'a'.repeat(40))
    })

    expect(document.title).toBe(`${'a'.repeat(31)}… — project-1 — Clotho`)
  })
})
