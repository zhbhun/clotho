import type { LocalSession, SessionIndexEntry } from '@/shared/session'

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export function assertSessionId(id: string) {
  if (['index', 'drafts'].includes(id) || !ID_RE.test(id)) {
    throw new Error('Invalid session id')
  }
}

export function isSessionDirectory(value: string) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(value) && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(value)
}

export function sessionData(value: unknown): LocalSession | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const data = value as LocalSession
  const input = data.input
  if (
    !input ||
    typeof input.prompt !== 'string' ||
    !Array.isArray(input.attachments) ||
    !(input.model === null || typeof input.model === 'string') ||
    !(input.agent === null || typeof input.agent === 'string') ||
    typeof input.permissionMode !== 'string' ||
    !(data.claudeSessionId === null || typeof data.claudeSessionId === 'string')
  ) {
    return null
  }
  const claudeProjectDir = data.claudeProjectDir
  if (typeof claudeProjectDir !== 'string' || !isSessionDirectory(claudeProjectDir)) return null
  return {
    claudeSessionId: data.claudeSessionId,
    claudeProjectDir,
    input: structuredClone(input),
    ...(data.contextUsage ? { contextUsage: structuredClone(data.contextUsage) } : {}),
  }
}

export function indexEntry(
  value: Partial<SessionIndexEntry>,
  homeProjectId?: string,
): SessionIndexEntry {
  if (!(value.projectId === null || typeof value.projectId === 'string')) {
    throw new Error('Invalid session project')
  }
  if (
    typeof value.title !== 'string' ||
    !Number.isFinite(value.createdAt) ||
    !Number.isFinite(value.updatedAt)
  ) {
    throw new Error('Invalid session metadata')
  }
  return {
    projectId: value.projectId ?? homeProjectId ?? null,
    title: value.title,
    ...(value.customTitle ? { customTitle: value.customTitle } : {}),
    isDraft: value.isDraft === true,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...(value.archived || value.archivedAt !== undefined
      ? { archived: true, archivedAt: value.archivedAt }
      : {}),
    ...(value.unarchivedAt !== undefined ? { unarchivedAt: value.unarchivedAt } : {}),
    ...(value.pinnedAt !== undefined ? { pinnedAt: value.pinnedAt } : {}),
    ...(value.unread ? { unread: value.unread, unreadAt: value.unreadAt } : {}),
  }
}
