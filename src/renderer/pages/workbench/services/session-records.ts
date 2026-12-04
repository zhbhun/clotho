import type { SessionIndexEntry } from '@/shared/session'

import { claude } from '../../../services/claude/claude'
import { getLogger } from '../../../services/logging'
import { draftTitleFromPrompt } from '../session/draft-title'
import { createDefaultPreferences } from '../session/stores/session-preferences'
import { type WorkbenchSession, useWorkbenchStore } from '../stores/workbench-store'
import { DEFAULT_SESSION_TITLE } from '../utils/session-list'
import type { SessionComposer } from './session-persistence'
import { sessionPersistence } from './session-persistence'

export function sessionMetadata(session: WorkbenchSession): SessionIndexEntry {
  const activity = useWorkbenchStore.getState().sessionActivity[session.id]
  const unread =
    activity === 'unread-success' ? 'success' : activity === 'unread-error' ? 'error' : undefined
  return {
    projectId: session.project_id || null,
    title: session.title,
    ...(session.custom_title ? { customTitle: session.custom_title } : {}),
    isDraft: session.isDraft === true,
    createdAt: session.created_at * 1000,
    updatedAt: (session.updated_at ?? session.created_at) * 1000,
    ...(session.pinned_at !== undefined ? { pinnedAt: session.pinned_at * 1000 } : {}),
    ...(session.archived_at !== undefined ? { archivedAt: session.archived_at * 1000 } : {}),
    ...(session.unarchived_at !== undefined ? { unarchivedAt: session.unarchived_at * 1000 } : {}),
    ...(unread ? { unread, unreadAt: (session.updated_at ?? session.created_at) * 1000 } : {}),
  }
}

const draftSaves = new Map<string, Promise<void>>()

/**
 * Persist an ephemeral blank draft that gained content: derive a title from
 * the first input when the user has not named it, flip the in-memory flag,
 * then write the session file and the drafts index entry.
 */
export function materializeUnsavedDraft(sessionId: string, composer: SessionComposer) {
  const pending = draftSaves.get(sessionId)
  if (pending) return pending
  const store = useWorkbenchStore.getState()
  const session = store.sessions[sessionId]
  if (!session?.isDraft || !session.isUnsavedDraft) return Promise.resolve()
  if (!session.custom_title && session.title === DEFAULT_SESSION_TITLE) {
    const title = draftTitleFromPrompt(composer.prompt)
    if (title) store.setLocalTitle(sessionId, title)
  }
  useWorkbenchStore.getState().markDraftSaved(sessionId)
  const saved = useWorkbenchStore.getState().sessions[sessionId]
  if (!saved) return Promise.resolve()
  const saving = workbenchSessionPersistence
    .create(saved, composer)
    .then(() => useWorkbenchStore.getState().finishDraftSave(sessionId))
    .catch((error) => {
      useWorkbenchStore.getState().failDraftSave(sessionId)
      throw error
    })
    .finally(() => draftSaves.delete(sessionId))
  draftSaves.set(sessionId, saving)
  return saving
}

/**
 * Persist an ephemeral blank draft that gained content without showing it:
 * the input lands on disk right away so quitting the app cannot lose it,
 * while the session keeps isUnsavedDraft — and stays out of tabs and
 * history — until the usual materialization points (navigate away, tab
 * close, or first send).
 */
export async function persistHiddenDraft(sessionId: string, composer: SessionComposer) {
  const session = useWorkbenchStore.getState().sessions[sessionId]
  if (!session?.isDraft || !session.isUnsavedDraft) return
  const title = draftTitleFromPrompt(composer.prompt) || session.title
  await claude.createLocalSession(sessionId, sessionMetadata(session))
  await claude.updateLocalSession(sessionId, {
    title,
    updatedAt: (session.updated_at ?? session.created_at) * 1000,
  })
}

/** A hidden draft whose content was cleared again leaves no traces behind. */
export function discardHiddenDraft(sessionId: string, persistence = sessionPersistence) {
  return persistence.remove(sessionId, true)
}

/** Persist local metadata changes; catalog imports are read-only. */
export const workbenchSessionPersistence = {
  start() {
    return useWorkbenchStore.subscribe((state, previous) => {
      if (state.catalogRevision !== previous.catalogRevision) return
      for (const session of Object.values(state.sessions)) {
        const before = previous.sessions[session.id]
        if (session === before) continue
        // A newly loaded catalog entry already exists on disk. Only local
        // mutations write back; draft creation is persisted explicitly below.
        if (!before || session.isUnsavedDraft) continue
        const metadata = sessionMetadata(session)
        const previousMetadata = sessionMetadata(before)
        const patch: Partial<SessionIndexEntry> = {}
        for (const key of ['title', 'customTitle', 'isDraft', 'updatedAt'] as const) {
          if (metadata[key] !== previousMetadata[key])
            Object.assign(patch, { [key]: metadata[key] })
        }
        if (Object.keys(patch).length === 0) continue
        const write = claude.updateLocalSession(session.id, patch)
        void write?.catch((error) =>
          getLogger('persistence').error(
            'session.index_write_failed',
            'Failed to save the session index',
            { error },
          ),
        )
      }
    })
  },
  async create(session: WorkbenchSession, composer?: SessionComposer) {
    // Register ownership before a file can exist so project deletion can
    // always find and block any pending writes for this session.
    await claude.createLocalSession(session.id, sessionMetadata(session))
    await sessionPersistence.update(session.id, () => ({
      id: session.id,
      claudeSessionId: null,
      claudeProjectDir: `clotho-${session.project_id || 'work'}`,
      composer: composer ?? createDefaultPreferences(),
    }))
    // Explicit creation is a deliberate user action: persist it immediately
    // instead of waiting for the coalesced flush.
    await sessionPersistence.flush()
  },
  remove: (sessionId: string) => sessionPersistence.remove(sessionId),
  load: (sessionId: string) => sessionPersistence.load(sessionId),
}
