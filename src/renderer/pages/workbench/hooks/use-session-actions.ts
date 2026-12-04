import { useCallback } from 'react'

import { claude } from '../../../services/claude/claude'
import { getLogger } from '../../../services/logging'
import { materializeUnsavedDraft } from '../services/session-records'
import type { SessionControllerRegistry } from '../session/session-controller-registry'
import type { SessionError } from '../session/stores/runtime-store'
import { removeSessionPreferences } from '../session/stores/session-preferences'
import type { WorkbenchSession } from '../stores/workbench-store'
import { useWorkbenchStore } from '../stores/workbench-store'

const logger = getLogger('session')
const releaseNoop = () => Promise.resolve()

type SessionActionsOptions = {
  closeSession: (sessionId: string) => void
  onError: (sessionId: string, error: SessionError | null) => void
  refreshProjects: () => Promise<void>
  /** Stops the session's query and disposes its controller before deletion. */
  releaseSessionController?: (sessionId: string) => Promise<void>
  /** Live session controllers, used to snapshot a closing draft's composer. */
  controllerRegistry?: Pick<SessionControllerRegistry, 'find'>
  removeSession: (sessionId: string) => void
  selectSession: (sessionId: string) => void
  setSessionTitle: (sessionId: string, title: string) => void
  setSessionsArchived: (sessionIds: string[], archived: boolean) => void
  togglePinSession: (sessionId: string) => void
}

export function useSessionActions(options: SessionActionsOptions) {
  const {
    closeSession: closeSessionState,
    onError,
    refreshProjects,
    removeSession,
    selectSession,
    setSessionTitle,
    setSessionsArchived: setSessionsArchivedState,
    togglePinSession: togglePinSessionState,
  } = options
  const releaseSessionController = options.releaseSessionController ?? releaseNoop
  const forkSession = useCallback(
    async (session: WorkbenchSession, messageId: string) => {
      if (session.isDraft || !session.project_id) return
      onError(session.id, null)

      try {
        const result = await claude.forkSession({
          sessionId: session.id,
          projectId: session.project_id,
          messageId,
        })
        await refreshProjects()

        const forkedSession = useWorkbenchStore.getState().sessions[result.sessionId]
        if (!forkedSession) {
          throw new Error('Created branch was not found in the refreshed session list')
        }

        selectSession(forkedSession.id)
        if (forkedSession.project_id) {
          void claude.setProjectLastOpened(forkedSession.project_id)
        }
      } catch (caught) {
        onError(session.id, {
          kind: 'branch-create',
          message: caught instanceof Error ? caught.message : 'Failed to create session branch',
        })
      }
    },
    [onError, refreshProjects, selectSession],
  )

  const closeSession = useCallback(
    async (session: WorkbenchSession) => {
      // Keep a typed draft open if its save fails, so its input remains retryable.
      const current = useWorkbenchStore.getState().sessions[session.id] ?? session
      if (current.isUnsavedDraft || current.isSaving) {
        const composer = options.controllerRegistry?.find(session.id)?.composerService.snapshot()
        if (
          composer &&
          (current.isSaving || composer.prompt.trim() || composer.attachments?.length)
        ) {
          onError(session.id, null)
          try {
            await materializeUnsavedDraft(session.id, composer)
          } catch (error) {
            logger.error('session.draft_materialize_failed', 'Failed to save the draft session', {
              error,
            })
            onError(session.id, {
              kind: 'draft-close',
              message: error instanceof Error ? error.message : 'Failed to save the draft session',
            })
            return
          }
        }
      }
      closeSessionState(session.id)
    },
    [closeSessionState, onError, options.controllerRegistry],
  )

  const renameSession = useCallback(
    async (sessionId: string, title: string) => {
      const nextTitle = title.trim()
      if (!nextTitle) throw new Error('Session title cannot be empty')
      const session = useWorkbenchStore.getState().sessions[sessionId]
      if (!session) throw new Error('Session not found')

      await claude.updateLocalSession(sessionId, {
        title: nextTitle,
        customTitle: nextTitle,
      })
      setSessionTitle(sessionId, nextTitle)
    },
    [setSessionTitle],
  )

  const deleteSession = useCallback(
    async (sessionId: string) => {
      const snapshot = useWorkbenchStore.getState()
      const session = snapshot.sessions[sessionId]
      if (!session) throw new Error('Session not found')

      try {
        // Stop the session's query and dispose its controller first, so an
        // in-flight stream or usage write cannot recreate the files after
        // the delete RPCs remove them. The resident query needs an explicit
        // close: detaching the consumer leaves it running in the background.
        await releaseSessionController(sessionId)
        await claude.closeSessionQuery(sessionId)
        if (session.project_id) {
          await claude.deleteSession({
            projectId: session.project_id,
            sessionId,
          })
        }
        await removeSessionPreferences(sessionId)
        removeSession(sessionId)
      } catch (caught) {
        logger.error('session.delete_failed', 'Failed to delete session', {
          context: {
            sessionId,
            claudeSessionId: session.claudeSessionId,
            projectId: session.project_id,
            isDraft: session.isDraft === true,
          },
          error: caught,
        })
        throw caught
      }
    },
    [releaseSessionController, removeSession],
  )

  const togglePinSession = useCallback(
    (session: WorkbenchSession) => togglePinSessionState(session.id),
    [togglePinSessionState],
  )

  /**
   * Drafts keep their current unarchivable behavior; started sessions can be
   * archived without loading their SDK association.
   */
  const archivableTargets = (sessions: WorkbenchSession[]) =>
    sessions.flatMap((session) =>
      session.isDraft === true || !session.project_id ? [] : [session],
    )

  const archiveSessions = useCallback(
    async (sessions: WorkbenchSession[]) => {
      const targets = archivableTargets(sessions)
      if (targets.length === 0) return 0
      try {
        await claude.setSessionsArchived({
          sessions: targets.map((session) => ({
            projectId: session.project_id,
            sessionId: session.id,
          })),
          archived: true,
        })
      } catch (caught) {
        logger.error('session.archive_failed', 'Failed to archive sessions', {
          context: { count: targets.length },
          error: caught,
        })
        throw caught
      }
      setSessionsArchivedState(
        targets.map((session) => session.id),
        true,
      )
      return targets.length
    },
    [setSessionsArchivedState],
  )

  const unarchiveSessions = useCallback(
    async (sessions: WorkbenchSession[]) => {
      const targets = archivableTargets(sessions)
      if (targets.length === 0) return 0
      try {
        await claude.setSessionsArchived({
          sessions: targets.map((session) => ({
            projectId: session.project_id,
            sessionId: session.id,
          })),
          archived: false,
        })
      } catch (caught) {
        logger.error('session.unarchive_failed', 'Failed to unarchive sessions', {
          context: { count: targets.length },
          error: caught,
        })
        throw caught
      }
      setSessionsArchivedState(
        targets.map((session) => session.id),
        false,
      )
      return targets.length
    },
    [setSessionsArchivedState],
  )

  return {
    archiveSessions,
    closeSession,
    deleteSession,
    forkSession,
    renameSession,
    togglePinSession,
    unarchiveSessions,
  }
}
