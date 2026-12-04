import { afterEach, describe, expect, it, vi } from 'vitest'

import { claude } from '../../../services/claude/claude'
import { useWorkbenchStore } from '../stores/workbench-store'
import { sessionPersistence } from './session-persistence'
import { materializeUnsavedDraft, workbenchSessionPersistence } from './session-records'

const project = { id: 'project', path: '/project', sessions: [], created_at: 1 }

function loadSession(isDraft = false) {
  useWorkbenchStore.getState().replaceCatalog({
    projects: [project],
    sessions: {},
    branches: {},
    index: {
      local: {
        projectId: project.id,
        title: 'First input',
        isDraft,
        createdAt: 1000,
        updatedAt: 2000,
      },
    },
  })
}

afterEach(() => {
  useWorkbenchStore.getState().reset()
  vi.restoreAllMocks()
})

describe('session index persistence', () => {
  it('registers ownership before writing an individual session file', async () => {
    loadSession(true)
    let register!: () => void
    const writeIndex = vi.spyOn(claude, 'createLocalSession').mockReturnValue(
      new Promise<void>((resolve) => {
        register = resolve
      }),
    )
    const writeFile = vi.spyOn(sessionPersistence, 'update').mockResolvedValue()
    const flush = vi.spyOn(sessionPersistence, 'flush').mockResolvedValue()
    const creating = workbenchSessionPersistence.create(useWorkbenchStore.getState().sessions.local)
    expect(writeIndex).toHaveBeenCalledWith(
      'local',
      expect.objectContaining({ projectId: project.id }),
    )
    expect(writeFile).not.toHaveBeenCalled()
    register()
    await creating
    expect(writeFile).toHaveBeenCalledOnce()
    expect(writeIndex.mock.invocationCallOrder[0]).toBeLessThan(
      writeFile.mock.invocationCallOrder[0],
    )
    expect(writeFile.mock.invocationCallOrder[0]).toBeLessThan(flush.mock.invocationCallOrder[0])
  })

  it('protects a new conversation during its initial save', async () => {
    const empty = { projects: [project], sessions: {}, branches: {}, index: {} }
    useWorkbenchStore.getState().replaceCatalog(empty)
    const id = useWorkbenchStore.getState().createDraftSession(project.id)
    useWorkbenchStore.getState().selectSession(id)
    let finishCreate!: () => void
    vi.spyOn(claude, 'createLocalSession').mockReturnValue(
      new Promise<void>((resolve) => {
        finishCreate = resolve
      }),
    )
    vi.spyOn(sessionPersistence, 'update').mockResolvedValue()
    vi.spyOn(sessionPersistence, 'flush').mockResolvedValue()
    const saving = materializeUnsavedDraft(id, {
      prompt: 'Keep my input',
      selectedProviderId: null,
      selectedModelId: null,
      selectedAgent: null,
      permissionMode: 'default',
    })
    const expectOpen = () => {
      const state = useWorkbenchStore.getState()
      expect(state.sessions[id]).toBeDefined()
      expect(Object.values(state.sessionTabsByWorkspace).flat()).toContain(id)
      expect(state.currentSessionId).toBe(id)
    }
    const joining = materializeUnsavedDraft(id, {
      prompt: 'Keep my input',
      selectedProviderId: null,
      selectedModelId: null,
      selectedAgent: null,
      permissionMode: 'default',
    })
    expect(joining).toBe(saving)
    // A refresh that predates creation may land while the save is in progress.
    useWorkbenchStore.getState().replaceCatalog(empty)
    expectOpen()
    finishCreate()
    await saving
    useWorkbenchStore.getState().markSessionStarted(id)
    expectOpen()
    expect(useWorkbenchStore.getState().sessions[id].isDraft).toBe(false)

    useWorkbenchStore.getState().replaceCatalog({
      ...empty,
      index: {
        [id]: {
          projectId: project.id,
          title: 'Keep my input',
          isDraft: false,
          createdAt: 1000,
          updatedAt: 2000,
        },
      },
    })
    expectOpen()
    // New reads after the save can reflect a real deletion.
    useWorkbenchStore.getState().replaceCatalog(empty)
    expect(useWorkbenchStore.getState().sessions[id]).toBeUndefined()
    expect(Object.values(useWorkbenchStore.getState().sessionTabsByWorkspace).flat()).not.toContain(
      id,
    )
  })

  it('closes a saved conversation deleted elsewhere without requiring an earlier confirming refresh', async () => {
    const empty = { projects: [project], sessions: {}, branches: {}, index: {} }
    useWorkbenchStore.getState().replaceCatalog(empty)
    const id = useWorkbenchStore.getState().createDraftSession(project.id)
    useWorkbenchStore.getState().selectSession(id)
    vi.spyOn(claude, 'createLocalSession').mockResolvedValue()
    vi.spyOn(sessionPersistence, 'update').mockResolvedValue()
    vi.spyOn(sessionPersistence, 'flush').mockResolvedValue()
    await materializeUnsavedDraft(id, {
      prompt: 'B',
      selectedProviderId: null,
      selectedModelId: null,
      selectedAgent: null,
      permissionMode: 'default',
    })
    // The next fresh catalog is already missing B because another window deleted it.
    useWorkbenchStore.getState().replaceCatalog(empty)
    const state = useWorkbenchStore.getState()
    expect(state.sessions[id]).toBeUndefined()
    expect(Object.values(state.sessionTabsByWorkspace).flat()).not.toContain(id)
    expect(state.currentSessionId).not.toBe(id)
  })

  it('does not keep a pending conversation after its project is removed', () => {
    useWorkbenchStore
      .getState()
      .replaceCatalog({ projects: [project], sessions: {}, branches: {}, index: {} })
    const id = useWorkbenchStore.getState().createDraftSession(project.id)
    useWorkbenchStore.getState().markDraftSaved(id)
    useWorkbenchStore
      .getState()
      .replaceCatalog({ projects: [], sessions: {}, branches: {}, index: {} })
    expect(useWorkbenchStore.getState().sessions[id]).toBeUndefined()
  })

  it.each(['index', 'file', 'flush'] as const)(
    'restores a retryable draft after the initial %s save fails',
    async (stage) => {
      useWorkbenchStore
        .getState()
        .replaceCatalog({ projects: [project], sessions: {}, branches: {}, index: {} })
      const id = useWorkbenchStore.getState().createDraftSession(project.id)
      const writes = {
        index: vi.spyOn(claude, 'createLocalSession').mockResolvedValue(),
        file: vi.spyOn(sessionPersistence, 'update').mockResolvedValue(),
        flush: vi.spyOn(sessionPersistence, 'flush').mockResolvedValue(),
      }
      writes[stage].mockRejectedValueOnce(new Error('Storage unavailable'))
      const composer = {
        prompt: 'Keep this input',
        selectedProviderId: null,
        selectedModelId: null,
        selectedAgent: null,
        permissionMode: 'default' as const,
      }
      await expect(materializeUnsavedDraft(id, composer)).rejects.toThrow('Storage unavailable')
      expect(useWorkbenchStore.getState().sessions[id]).toMatchObject({
        isUnsavedDraft: true,
        isSaving: false,
      })
      expect(useWorkbenchStore.getState().creationRevision).toBe(0)
      // Index creation can succeed before the individual file fails. A refresh
      // of that partial record must not prevent the next save attempt.
      useWorkbenchStore.getState().replaceCatalog({
        projects: [project],
        sessions: {},
        branches: {},
        index: {
          [id]: {
            projectId: project.id,
            title: 'Keep this input',
            isDraft: true,
            createdAt: 1000,
            updatedAt: 2000,
          },
        },
      })
      expect(useWorkbenchStore.getState().sessions[id].isUnsavedDraft).toBe(true)
      await materializeUnsavedDraft(id, composer)
      expect(writes.index).toHaveBeenCalledTimes(2)
      expect(useWorkbenchStore.getState().sessions[id]).toMatchObject({
        isUnsavedDraft: false,
        isSaving: false,
      })
      expect(useWorkbenchStore.getState().creationRevision).toBe(1)
    },
  )

  it('persists title changes for started sessions without loading or duplicating SDK identity', () => {
    const write = vi.spyOn(claude, 'updateLocalSession').mockResolvedValue()
    const read = vi.spyOn(claude, 'readLocalSession')
    const stop = workbenchSessionPersistence.start()
    try {
      loadSession()
      expect(write).not.toHaveBeenCalled()
      useWorkbenchStore.getState().setSessionTitle('local', 'Renamed')
      expect(write).toHaveBeenCalledWith('local', {
        title: 'Renamed',
        customTitle: 'Renamed',
      })
      expect(read).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })

  it('does not save catalog refreshes and keeps a started conversation out of drafts', () => {
    loadSession(true)
    const write = vi.spyOn(claude, 'updateLocalSession').mockResolvedValue()
    const stop = workbenchSessionPersistence.start()
    try {
      useWorkbenchStore.getState().markSessionStarted('local')
      write.mockClear()
      loadSession(true)
      expect(useWorkbenchStore.getState().sessions.local.isDraft).toBe(false)
      expect(write).not.toHaveBeenCalled()

      const catalog = {
        projectId: project.id,
        title: 'Renamed in another window',
        isDraft: false,
        createdAt: 1000,
        updatedAt: 3000,
      }
      useWorkbenchStore.getState().replaceCatalog({
        projects: [project],
        sessions: {},
        branches: {},
        index: { local: catalog },
      })
      expect(useWorkbenchStore.getState().sessions.local.title).toBe(catalog.title)
      expect(write).not.toHaveBeenCalled()
      useWorkbenchStore.getState().setSessionTitle('local', 'My rename')
      expect(write).toHaveBeenCalledWith('local', { title: 'My rename', customTitle: 'My rename' })
    } finally {
      stop()
    }
  })

  it('keeps listing metadata when a draft starts and records later turn activity', () => {
    loadSession(true)
    const write = vi.spyOn(claude, 'updateLocalSession').mockResolvedValue()
    const stop = workbenchSessionPersistence.start()
    try {
      useWorkbenchStore.getState().markSessionStarted('local')
      expect(write).toHaveBeenLastCalledWith('local', { isDraft: false })
      useWorkbenchStore.getState().setSessionActivity('local', 'processing')
      expect(write).toHaveBeenLastCalledWith('local', { updatedAt: expect.any(Number) })
      const entry = write.mock.lastCall?.[1]
      expect(entry?.updatedAt).toBeGreaterThan(2000)
      expect(entry).not.toHaveProperty('claudeSessionId')
      expect(entry).not.toHaveProperty('claudeProjectDir')
      expect(entry).not.toHaveProperty('projectPath')
    } finally {
      stop()
    }
  })
})
