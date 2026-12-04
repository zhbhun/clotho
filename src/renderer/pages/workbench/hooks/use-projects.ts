import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { claude } from '../../../services/claude/claude'
import { MOCK_PROJECT_ID } from '../../../services/claude/mock/project'
import { listenDesktopEvent } from '../../../services/desktop/client'
import { projectDisplayName } from '../../../utils/project'
import { workbenchPersistence } from '../services/workbench-persistence'
import type { SessionControllerRegistry } from '../session/session-controller-registry'
import type { SessionError } from '../session/stores/runtime-store'
import { createProjectModelSaveQueue } from '../stores/project-model-save'
import {
  type WorkbenchSession,
  useWorkbenchStore,
  workspaceKeyForProject,
} from '../stores/workbench-store'
import { findHomeProjectId } from '../utils/home-project'
import {
  buildSessionTimeline,
  pickOpenOrPinnedSessions,
  sessionDisplayTitle,
} from '../utils/session-list'
import { useSessionActions } from './use-session-actions'

export type SessionSidebarTab = 'current' | 'history'

const DEV_MOCK_PROJECT_ID = import.meta.env.DEV ? MOCK_PROJECT_ID : undefined
const HIDDEN_SIDEBAR_PROJECT_IDS = new Set(
  import.meta.env.DEV && DEV_MOCK_PROJECT_ID ? [DEV_MOCK_PROJECT_ID] : [],
)
const ignoreSessionError = () => {}

export function useProjects(
  onSessionError: (sessionId: string, error: SessionError | null) => void = ignoreSessionError,
  controllerRegistry?: Pick<SessionControllerRegistry, 'find' | 'release'>,
) {
  const { i18n, t } = useTranslation()
  const releaseSessionController = useCallback(
    (sessionId: string) => controllerRegistry?.release(sessionId) ?? Promise.resolve(),
    [controllerRegistry],
  )
  const projectMap = useWorkbenchStore((state) => state.projects)
  const sessionMap = useWorkbenchStore((state) => state.sessions)
  const currentProjectId = useWorkbenchStore((state) => state.currentProjectId)
  const currentSessionId = useWorkbenchStore((state) => state.currentSessionId)
  const sessionTabsByWorkspace = useWorkbenchStore((state) => state.sessionTabsByWorkspace)
  const projectMode = useWorkbenchStore((state) => state.projectMode)
  const sessionActivity = useWorkbenchStore((state) => state.sessionActivity)
  const pinnedSessionIds = useWorkbenchStore((state) => state.pinnedSessionIds)
  const replaceCatalog = useWorkbenchStore((state) => state.replaceCatalog)
  const createDraftSession = useWorkbenchStore((state) => state.createDraftSession)
  const selectWorkspaceState = useWorkbenchStore((state) => state.selectWorkspace)
  const selectSessionState = useWorkbenchStore((state) => state.selectSession)
  const closeSessionState = useWorkbenchStore((state) => state.closeSession)
  const setSessionActivity = useWorkbenchStore((state) => state.setSessionActivity)
  const bindClaudeSession = useWorkbenchStore((state) => state.bindClaudeSession)
  const removeSession = useWorkbenchStore((state) => state.removeSession)
  const setSessionTitle = useWorkbenchStore((state) => state.setSessionTitle)
  const setSessionsArchived = useWorkbenchStore((state) => state.setSessionsArchived)
  const togglePinSessionState = useWorkbenchStore((state) => state.togglePinSession)
  const setProjectDefaultModelState = useWorkbenchStore((state) => state.setProjectDefaultModel)
  const windowKind = useWorkbenchStore((state) => state.windowKind)
  const pinnedProjectId = useWorkbenchStore((state) => state.pinnedProjectId)
  const pinnedProjectIds = useWorkbenchStore((state) => state.pinnedProjectIds)
  const setWindowIdentity = useWorkbenchStore((state) => state.setWindowIdentity)
  const setPinnedProjectIds = useWorkbenchStore((state) => state.setPinnedProjectIds)

  const [focusSessionId, setFocusSessionId] = useState<string | null>(currentSessionId)
  const [activeTab, setActiveTab] = useState<SessionSidebarTab>('current')
  const [focusNavigationRevision, setFocusNavigationRevision] = useState(0)
  const [isLoading, setIsLoading] = useState(true)
  const [hasLoadedCatalog, setHasLoadedCatalog] = useState(false)
  const [projectListError, setProjectListError] = useState<string | null>(null)
  const [projectSessionErrors, setProjectSessionErrors] = useState<Record<string, string>>({})
  const [loadingProjectSessionIds, setLoadingProjectSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const refreshRequestIdRef = useRef(0)
  const initializedWorkspaceDraftsRef = useRef(new Set<string>())

  const projects = useMemo(() => Object.values(projectMap), [projectMap])
  const pinnedSessionIdSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds])
  const sessionTimeline = useMemo(
    () =>
      buildSessionTimeline({
        archivedGroup: true,
        hiddenProjectIds: HIDDEN_SIDEBAR_PROJECT_IDS,
        locale: i18n.resolvedLanguage ?? i18n.language,
        pinnedSessionIds: pinnedSessionIdSet,
        projects: projectMap,
        sessionActivity,
        sessions: sessionMap,
        t,
      }),
    [
      i18n.language,
      i18n.resolvedLanguage,
      pinnedSessionIdSet,
      projectMap,
      sessionActivity,
      sessionMap,
      t,
    ],
  )
  // The "current" tab shows sessions open in any workspace tab plus the pinned ones,
  // grouped by the same date timeline as the "history" tab.
  const workSessions = useMemo(
    () =>
      pickOpenOrPinnedSessions({
        openSessionIds: Object.values(sessionTabsByWorkspace).flat(),
        pinnedSessionIds: pinnedSessionIdSet,
        sessions: sessionMap,
      }),
    [pinnedSessionIdSet, sessionMap, sessionTabsByWorkspace],
  )
  const workTimeline = useMemo(
    () =>
      buildSessionTimeline({
        hiddenProjectIds: HIDDEN_SIDEBAR_PROJECT_IDS,
        locale: i18n.resolvedLanguage ?? i18n.language,
        pinnedSessionIds: pinnedSessionIdSet,
        projects: projectMap,
        sessionActivity,
        sessions: workSessions,
        t,
      }),
    [
      i18n.language,
      i18n.resolvedLanguage,
      pinnedSessionIdSet,
      projectMap,
      sessionActivity,
      workSessions,
      t,
    ],
  )
  // A project window is bound to one project, so the sidebar always shows the
  // full history; the current/history split only spans projects in a free window.
  const activeTimeline =
    windowKind === 'project'
      ? sessionTimeline
      : activeTab === 'current'
        ? workTimeline
        : sessionTimeline
  const sessionList = useMemo(
    () => activeTimeline.flatMap((group) => group.sessions),
    [activeTimeline],
  )
  const requestedFocusIndex = focusSessionId
    ? sessionList.findIndex((item) => item.session.id === focusSessionId)
    : -1
  const focusedIndex = requestedFocusIndex >= 0 ? requestedFocusIndex : 0
  const focusedSessionId = sessionList[focusedIndex]?.session.id ?? null
  const selectedProject = currentProjectId ? projectMap[currentProjectId] : undefined
  const selectedSession = currentSessionId ? (sessionMap[currentSessionId] ?? null) : null
  const currentWorkspaceKey = selectedProject ? workspaceKeyForProject(selectedProject) : 'claude'
  const tabSessions = useMemo(
    () =>
      (sessionTabsByWorkspace[currentWorkspaceKey] ?? []).flatMap((sessionId) => {
        const session = sessionMap[sessionId]
        // A blank unsaved draft is the open new-chat surface itself; it only
        // joins the tab bar once it becomes a stored draft or real session.
        return session && !session.isUnsavedDraft ? [session] : []
      }),
    [currentWorkspaceKey, sessionMap, sessionTabsByWorkspace],
  )
  const workspaceSessions = useMemo(
    () =>
      Object.values(sessionMap)
        .filter((session) =>
          currentProjectId
            ? session.project_id === currentProjectId && !session.isUnsavedDraft
            : !session.isUnsavedDraft,
        )
        .toSorted(
          (left, right) =>
            (right.updated_at ?? right.created_at) - (left.updated_at ?? left.created_at) ||
            left.id.localeCompare(right.id),
        ),
    [currentProjectId, sessionMap],
  )
  const tabSessionIds = useMemo(
    () => [...new Set(Object.values(sessionTabsByWorkspace).flat())].filter((id) => sessionMap[id]),
    [sessionMap, sessionTabsByWorkspace],
  )
  const projectModelSaveQueue = useMemo(
    () =>
      createProjectModelSaveQueue({
        getModel: (projectId) => {
          const project = useWorkbenchStore.getState().projects[projectId]
          return {
            providerId: project?.default_provider_id,
            modelId: project?.default_model_id,
          }
        },
        setModel: (projectId, selection) =>
          setProjectDefaultModelState(projectId, selection.providerId, selection.modelId),
        saveModel: (projectId, providerId, modelId) =>
          claude.setProjectModel({ projectId, providerId, modelId }),
      }),
    [setProjectDefaultModelState],
  )
  const saveProjectDefaultModel = useCallback(
    (projectId: string, providerId: string, modelId: string) => {
      void projectModelSaveQueue.save(projectId, providerId, modelId)
    },
    [projectModelSaveQueue],
  )

  const ensureInitialSession = useCallback(
    (sessionErrors: Record<string, string>) => {
      const state = useWorkbenchStore.getState()
      if (state.currentSessionId) return
      const workspaceKey = state.currentWorkspaceKey
      if (initializedWorkspaceDraftsRef.current.has(workspaceKey)) return
      // Unselected resolves to the built-in work project that owns home
      // conversations, so the initial draft and its candidate history share
      // the work project id instead of the empty-project sentinel.
      const targetProjectId = state.currentProjectId ?? findHomeProjectId(state.projects)
      if (targetProjectId && sessionErrors[targetProjectId]) return
      initializedWorkspaceDraftsRef.current.add(workspaceKey)

      const candidates = Object.values(state.sessions)
        .filter((session) => session.project_id === targetProjectId)
        .toSorted(
          (left, right) =>
            (right.updated_at ?? right.created_at) - (left.updated_at ?? left.created_at) ||
            left.id.localeCompare(right.id),
        )
      const existing = candidates[0]
      if (existing) {
        selectSessionState(existing.id)
        return
      }

      const sessionId = createDraftSession(targetProjectId)
      const draft = useWorkbenchStore.getState().sessions[sessionId]
      if (!draft) return
      // The initial blank session stays in memory until it gains content.
      selectSessionState(sessionId)
    },
    [createDraftSession, selectSessionState],
  )

  const refreshProjects = useCallback(async () => {
    const requestId = refreshRequestIdRef.current + 1
    refreshRequestIdRef.current = requestId
    setIsLoading(true)
    setProjectListError(null)
    setLoadingProjectSessionIds(new Set(Object.keys(useWorkbenchStore.getState().projects)))

    try {
      const readCatalog = async () => {
        const creationRevision = useWorkbenchStore.getState().creationRevision
        const data = await Promise.all([claude.listProjects(), claude.listLocalSessions()])
        return { creationRevision, data }
      }
      let catalog = await readCatalog()
      // A creation completed after this read began: reload before applying a
      // result that could omit it. Later reads can still reflect real deletions.
      while (
        requestId === refreshRequestIdRef.current &&
        catalog.creationRevision !== useWorkbenchStore.getState().creationRevision
      ) {
        catalog = await readCatalog()
      }
      if (requestId !== refreshRequestIdRef.current) return
      const [projects, allSessions] = catalog.data
      const scope = useWorkbenchStore.getState()
      const sessionProjects =
        scope.windowKind === 'project'
          ? projects.filter((project) => project.id === scope.pinnedProjectId)
          : projects
      const projectIds = new Set(sessionProjects.map((project) => project.id))
      const index = Object.fromEntries(
        Object.entries(allSessions).filter(([, session]) =>
          projectIds.has(session.projectId ?? ''),
        ),
      )
      const branches = Object.fromEntries(
        projects.map((project) => [project.id, scope.projects[project.id]?.gitBranch ?? null]),
      )
      replaceCatalog({ projects, sessions: {}, branches, index })
      ensureInitialSession({})
      setProjectSessionErrors({})
      // Branch information is decorative and must not delay the session catalog.
      void Promise.all(
        sessionProjects.map(async (project) => {
          const branch = await claude.getProjectGitBranch(project.path).catch(() => null)
          if (requestId === refreshRequestIdRef.current)
            useWorkbenchStore.getState().setProjectGitBranch(project.id, branch)
        }),
      )
      setHasLoadedCatalog(true)
    } catch (caught) {
      const error = caught instanceof Error ? caught : new Error('Failed to load Claude projects')
      if (requestId === refreshRequestIdRef.current) setProjectListError(error.message)
      throw error
    } finally {
      if (requestId === refreshRequestIdRef.current) {
        setLoadingProjectSessionIds(new Set())
        setIsLoading(false)
      }
    }
  }, [ensureInitialSession, replaceCatalog])

  useEffect(() => {
    // The window identity decides what the catalog loads, and the persisted
    // window ui must land first so restored tabs reconcile against the real
    // session catalog. A window that cannot learn its identity still loads,
    // behaving as the main window.
    void Promise.all([
      claude
        .describeWindow()
        .then((description) => {
          setWindowIdentity({ kind: description.kind, projectId: description.projectId })
          setPinnedProjectIds(description.pinnedProjectIds)
        })
        .catch(() => {}),
      workbenchPersistence().ready,
    ])
      .then(() => refreshProjects())
      .catch(() => {})
  }, [refreshProjects, setPinnedProjectIds, setWindowIdentity])

  useEffect(() => {
    let isActive = true
    const unsubscribers: Array<() => void> = []
    const track = (subscription: Promise<() => void>) => {
      void subscription.then((unsubscribe) => {
        if (isActive) unsubscribers.push(unsubscribe)
        else unsubscribe()
      })
    }
    track(
      listenDesktopEvent('window-registry-changed', ({ pinnedProjectIds: next }) => {
        setPinnedProjectIds(next)
      }),
    )
    track(
      listenDesktopEvent('catalog-changed', () => {
        void refreshProjects().catch(() => {})
      }),
    )
    return () => {
      isActive = false
      for (const unsubscribe of unsubscribers) unsubscribe()
    }
  }, [refreshProjects, setPinnedProjectIds])

  // With several windows open, changes made elsewhere surface when this one
  // comes back to the front.
  useEffect(() => {
    if (windowKind !== 'project' && pinnedProjectIds.length === 0) return
    const handleFocus = () => {
      void refreshProjects().catch(() => {})
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [pinnedProjectIds.length, refreshProjects, windowKind])

  // Every window titles itself by the session and project it shows so the
  // Window menu and task switcher can tell them apart.
  useEffect(() => {
    const boundProjectId = windowKind === 'project' ? pinnedProjectId : currentProjectId
    const project = boundProjectId ? projectMap[boundProjectId] : undefined
    // The blank unsaved draft is the new-chat surface itself, not a session to name.
    const namedSession = selectedSession && !selectedSession.isUnsavedDraft ? selectedSession : null
    const rawSessionTitle = namedSession ? sessionDisplayTitle(namedSession, t) : null
    const sessionSegment =
      rawSessionTitle && rawSessionTitle.length > 32
        ? `${rawSessionTitle.slice(0, 31)}…`
        : rawSessionTitle
    const parts = [
      sessionSegment,
      project && !project.is_home ? projectDisplayName(project) : null,
    ].filter(Boolean)
    document.title = parts.length > 0 ? `${parts.join(' — ')} — Clotho` : 'Clotho'
    // The native page-title-updated event does not fire for later JS title
    // assignments; nudge the main process so the Window menu relabels.
    void claude.notifyWindowTitleChanged().catch(() => {})
    return () => {
      document.title = 'Clotho'
    }
  }, [currentProjectId, pinnedProjectId, projectMap, selectedSession, t, windowKind])

  const selectProject = useCallback(
    (projectId: string | null) => {
      selectWorkspaceState(projectId)
      if (projectId) void claude.setProjectLastOpened(projectId)
    },
    [selectWorkspaceState],
  )

  const selectSession = useCallback(
    (session: WorkbenchSession) => {
      selectSessionState(session.id)
      if (session.project_id) void claude.setProjectLastOpened(session.project_id)
    },
    [selectSessionState],
  )

  const {
    archiveSessions,
    closeSession,
    deleteSession,
    forkSession,
    renameSession,
    togglePinSession,
    unarchiveSessions,
  } = useSessionActions({
    closeSession: closeSessionState,
    controllerRegistry,
    onError: onSessionError,
    refreshProjects,
    releaseSessionController,
    removeSession,
    selectSession: selectSessionState,
    setSessionTitle,
    setSessionsArchived,
    togglePinSession: togglePinSessionState,
  })

  const removeProject = useCallback(
    async (projectId: string) => {
      try {
        // Dispose the project's live controllers first: their queries and
        // usage writes must stop before the session files are deleted.
        const sessionIds = Object.values(useWorkbenchStore.getState().sessions)
          .filter((session) => session.project_id === projectId)
          .map((session) => session.id)
        await Promise.all(sessionIds.map(releaseSessionController))
        await claude.removeProject(projectId)
        if (useWorkbenchStore.getState().currentProjectId === projectId) {
          selectWorkspaceState(null)
        }
        await refreshProjects()
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : 'Failed to remove project'
        throw caught instanceof Error ? caught : new Error(message)
      }
    },
    [refreshProjects, releaseSessionController, selectWorkspaceState],
  )

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const nextIndex =
          event.key === 'ArrowDown'
            ? Math.min(focusedIndex + 1, Math.max(0, sessionList.length - 1))
            : Math.max(focusedIndex - 1, 0)
        if (nextIndex !== focusedIndex) {
          setFocusSessionId(sessionList[nextIndex]?.session.id ?? null)
          setFocusNavigationRevision((revision) => revision + 1)
        }
      }
    },
    [focusedIndex, sessionList],
  )

  useEffect(() => {
    setFocusSessionId(currentSessionId)
  }, [currentSessionId])

  return {
    activeTab,
    setActiveTab,
    activeTimeline,
    showTabSwitcher: windowKind === 'free',
    archiveSessions,
    bindClaudeSession,
    closeSession,
    deleteSession,
    forkSession,
    focusNavigationRevision,
    focusedIndex,
    focusedSessionId,
    handleListKeyDown,
    hasLoadedCatalog,
    isInitialLoading: isLoading && !hasLoadedCatalog,
    isLoading,
    isMockProject: import.meta.env.DEV && selectedProject?.id === DEV_MOCK_PROJECT_ID,
    pinnedSessionIds: pinnedSessionIdSet,
    tabSessionIds,
    tabSessions,
    projectMode,
    projectListError,
    projectSessionErrors,
    loadingProjectSessionIds,
    projects,
    removeProject,
    refreshProjects,
    renameSession,
    sessionList,
    sessionTimeline,
    selectedProject,
    selectedSession,
    sessionActivity,
    saveProjectDefaultModel,
    selectProject,
    selectSession,
    setSessionActivity,
    togglePinSession,
    windowKind,
    unarchiveSessions,
    workspaceSessions,
  }
}
