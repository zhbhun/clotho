import type { ClaudeAttachment, ClaudeContextUsageSnapshot, ClaudePermissionMode } from './rpc'

export interface SessionInput {
  prompt: string
  attachments: ClaudeAttachment[]
  model: string | null
  permissionMode: ClaudePermissionMode
  agent: string | null
  /** The user turn whose cancelled input was restored into this composer. */
  recalledFromMessage?: string
}

export interface LocalSession {
  claudeSessionId: string | null
  /** Fixed Claude storage bucket; independent of the project's current cwd. */
  claudeProjectDir: string
  input: SessionInput
  contextUsage?: {
    snapshot: ClaudeContextUsageSnapshot
    anchorMessageId: string | null
  }
}

export interface DraftSession {
  title: string
  createdAt: number
  updatedAt: number
  projectId: string | null
  /** When the session was pinned (milliseconds); presence marks it pinned. */
  pinnedAt?: number
}

export type DraftSessionIndex = Record<string, DraftSession>

/**
 * Clotho's list catalog, keyed by stable local session id. Ownership, titles,
 * draft state and list marks live here; timestamps use milliseconds.
 * SDK identity and input state live in the individual session file.
 */
export interface SessionIndexEntry {
  projectId: string | null
  isDraft?: boolean
  title?: string
  customTitle?: string
  createdAt?: number
  updatedAt?: number
  /** Whether the session is archived. */
  archived?: boolean
  /** Index timestamps use milliseconds. */
  archivedAt?: number
  /** When the user last unarchived the session (milliseconds); grants one auto-archive grace period. */
  unarchivedAt?: number
  /** Presence marks the session pinned. */
  pinnedAt?: number
  /** Unread activity kind recorded when a run finished while the session was not active. */
  unread?: 'success' | 'error'
  /** When the unread mark was recorded (milliseconds). */
  unreadAt?: number
}

export type SessionIndex = Record<string, SessionIndexEntry>
