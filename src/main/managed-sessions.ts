import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import path from 'node:path'

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'

import type {
  ClaudeDropTrailingTurnParams,
  ClaudeOptions,
  ClaudePurgeDeadPairsParams,
  ClaudeRewindSessionFilesParams,
  ClaudeSampleContextUsageParams,
  ClaudeSession,
  ClaudeSessionQueryEnsureParams,
  ClaudeSessionQueryPushParams,
  ClaudeSessionQueryRebuildParams,
  ClaudeUpdateProjectParams,
} from '@/shared/rpc'

import type { ModelProxy } from './claude/model-proxy'
import {
  projectPathForId,
  readRegisteredProjects,
  removeProject,
  updateProject,
} from './claude/projects'
import { rewindSessionFiles, sampleSessionContextUsage } from './claude/runner'
import {
  forkSessionAtMessage,
  listSessionSubagents,
  loadSessionHistory,
  loadSubagentMessages,
  loadWorkflowRuns,
  resolveSessionEditAnchor,
} from './claude/session'
import type { SessionQueryRegistry } from './claude/session-registry'
import { dropTrailingTurn, purgeDeadPairs } from './claude/transcript'
import { deleteSession } from './claude/workspace'
import type { SessionStorage } from './session-storage'

type SessionRef = { sessionId: string; projectId?: string }

/** Resolves Clotho identity at the boundary; SDK identities never enter the list index. */
export function createManagedSessions(
  storage: SessionStorage,
  registry: SessionQueryRegistry,
  proxy: ModelProxy,
  onIndexChanged: () => void = () => {},
) {
  const changingProjects = new Set<string>()
  const streamProjects = new Map<string, string>()
  const streamSessions = new Map<string, string>()
  const projectSessionIds = async (projectId: string) =>
    Object.entries(await storage.sessionList())
      .filter(([, entry]) => entry.projectId === projectId)
      .map(([id]) => id)
  const ensureAvailable = (projectId: string) => {
    if (changingProjects.has(projectId))
      throw new Error('Project directory is changing or the project is being deleted')
  }
  const resolve = async ({ sessionId, projectId }: SessionRef) => {
    const entry = (await storage.sessionList())[sessionId]
    if (!entry?.projectId || (projectId && entry.projectId !== projectId))
      throw new Error('Session not found in this project')
    ensureAvailable(entry.projectId)
    const data = await storage.sessionRead({ sessionId })
    if (!data) throw new Error('Session state is missing')
    return {
      entry,
      data,
      sessionId: data.claudeSessionId ?? sessionId,
      projectId: entry.projectId,
      claudeProjectDir: data.claudeProjectDir,
    }
  }
  const scoped = async <T extends SessionRef>(params: T) => {
    const record = await resolve(params)
    return {
      ...params,
      sessionId: record.sessionId,
      projectId: record.projectId,
      claudeProjectDir: record.claudeProjectDir,
    }
  }
  const queryOptions = async (params: ClaudeSessionQueryEnsureParams) => {
    const record = await resolve(params)
    const cwd = await projectPathForId(record.projectId)
    const isDirectory = await stat(cwd).then(
      (info) => info.isDirectory(),
      () => false,
    )
    if (!isDirectory)
      throw new Error('Project directory is unavailable. Update its path in project settings.')
    const owner = (await readRegisteredProjects()).find((entry) => entry.id === record.projectId)
    ensureAvailable(record.projectId)
    const options: ClaudeOptions = {
      ...params.options,
      cwd,
      claudeProjectDir: record.claudeProjectDir,
      additionalDirectories: owner?.additional_directories,
    }
    return {
      ...params,
      projectId: record.projectId,
      claudeSessionId: params.claudeSessionId
        ? (record.data.claudeSessionId ?? undefined)
        : undefined,
      options,
    }
  }
  const changeProject = async <T>(projectId: string, operation: () => Promise<T>) => {
    ensureAvailable(projectId)
    changingProjects.add(projectId)
    try {
      return await operation()
    } finally {
      changingProjects.delete(projectId)
    }
  }
  return {
    projectSessionIds,
    forgetSession(sessionId: string) {
      for (const [streamId, owner] of streamSessions) {
        if (owner !== sessionId) continue
        streamSessions.delete(streamId)
        streamProjects.delete(streamId)
      }
    },
    async recordOutput(streamId: string, message: SDKMessage) {
      if (message.type !== 'result' && !(message.type === 'system' && message.subtype === 'init'))
        return
      const localId = streamSessions.get(streamId)
      if (!localId) return
      const entry = (await storage.sessionList())[localId]
      if (!entry) return
      if (message.type === 'system' && message.subtype === 'init') {
        await storage.sessionBindOwner({
          sessionId: localId,
          projectId: entry.projectId,
          claudeSessionId: message.session_id,
        })
      }
      if (message.type === 'result') {
        await storage.sessionUpdate({
          sessionId: localId,
          entry: { updatedAt: Date.now() },
        })
        onIndexChanged()
      }
    },
    async listSessions({ projectId }: { projectId: string }): Promise<ClaudeSession[]> {
      const projectPath = await projectPathForId(projectId)
      return Object.entries(await storage.sessionList()).flatMap(([id, entry]) =>
        entry.projectId !== projectId
          ? []
          : [
              {
                id,
                project_id: projectId,
                project_path: projectPath,
                title: entry.title ?? 'New session',
                custom_title: entry.customTitle,
                created_at: Math.floor((entry.createdAt ?? 0) / 1000),
                updated_at: Math.floor((entry.updatedAt ?? 0) / 1000),
                archived: entry.archivedAt !== undefined,
                archived_at: entry.archivedAt === undefined ? undefined : entry.archivedAt / 1000,
                unarchived_at:
                  entry.unarchivedAt === undefined ? undefined : entry.unarchivedAt / 1000,
                pinned_at: entry.pinnedAt === undefined ? undefined : entry.pinnedAt / 1000,
                unread: entry.unread,
              },
            ],
      )
    },
    updateProject: (params: ClaudeUpdateProjectParams) =>
      changeProject(params.projectId, async () => {
        const currentPath = await projectPathForId(params.projectId)
        const current = (await readRegisteredProjects()).find(
          (entry) => entry.id === params.projectId,
        )
        const normalizedDirs = (dirs: string[] = []) =>
          [
            ...new Set(dirs.filter((dir) => dir.trim()).map((dir) => path.resolve(dir.trim()))),
          ].sort()
        const pathChanged =
          params.path !== undefined &&
          path.resolve(params.path.trim()) !== path.resolve(currentPath)
        const directoriesChanged =
          params.additionalDirectories !== undefined &&
          JSON.stringify(normalizedDirs(params.additionalDirectories)) !==
            JSON.stringify(normalizedDirs(current?.additional_directories))
        if (pathChanged || directoriesChanged) {
          await registry.closeSessions(await projectSessionIds(params.projectId), true)
        }
        return updateProject({
          ...params,
          additionalDirectories: params.additionalDirectories ?? current?.additional_directories,
        })
      }),
    removeProject: ({ projectId }: { projectId: string }) =>
      changeProject(projectId, async () => {
        await registry.closeSessions(await projectSessionIds(projectId))
        await storage.sessionDeleteProject({ projectId })
        await removeProject({ projectId })
      }),
    async getSessionMessages(params: Parameters<typeof loadSessionHistory>[0]) {
      return loadSessionHistory(await scoped(params))
    },
    async listSubagents(params: Parameters<typeof listSessionSubagents>[0]) {
      return listSessionSubagents(await scoped(params))
    },
    async getSubagentMessages(params: Parameters<typeof loadSubagentMessages>[0]) {
      return loadSubagentMessages(await scoped(params))
    },
    async getWorkflowRuns(params: Parameters<typeof loadWorkflowRuns>[0]) {
      return loadWorkflowRuns(await scoped(params))
    },
    async getSessionEditAnchor(params: Parameters<typeof resolveSessionEditAnchor>[0]) {
      return resolveSessionEditAnchor(await scoped(params))
    },
    async forkSession(params: Parameters<typeof forkSessionAtMessage>[0]) {
      const source = await resolve(params)
      const fork = await forkSessionAtMessage(await scoped(params))
      const id = randomUUID()
      await storage.sessionCreate({
        sessionId: id,
        entry: {
          projectId: source.projectId,
          title: source.entry.title ?? 'New session',
          isDraft: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      })
      await storage.sessionWrite({
        sessionId: id,
        data: {
          ...source.data,
          claudeSessionId: fork.sessionId,
          input: {
            ...source.data.input,
            prompt: '',
            attachments: [],
            recalledFromMessage: undefined,
          },
          contextUsage: undefined,
        },
      })
      return { sessionId: id }
    },
    async renameSession({ title, ...params }: SessionRef & { title: string }) {
      await resolve(params)
      await storage.sessionUpdate({
        sessionId: params.sessionId,
        entry: { title, customTitle: title },
      })
    },
    async deleteSession(params: SessionRef) {
      const entry = (await storage.sessionList())[params.sessionId]
      if (!entry) return
      if (params.projectId && params.projectId !== entry.projectId)
        throw new Error('Session not found in this project')
      if (entry.projectId) ensureAvailable(entry.projectId)
      await registry.close(params.sessionId)
      // Explicit deletion may remove damaged local state. Without a readable
      // SDK binding, leave Claude's transcripts intact.
      const data = await storage.sessionRead({ sessionId: params.sessionId }).catch(() => null)
      if (data && entry.projectId) {
        await deleteSession({
          sessionId: data.claudeSessionId ?? params.sessionId,
          projectId: entry.projectId,
          claudeProjectDir: data.claudeProjectDir,
        })
      }
      await storage.sessionDelete({ sessionId: params.sessionId })
    },
    async rewindSessionFiles(params: ClaudeRewindSessionFilesParams) {
      const record = await scoped(params)
      return rewindSessionFiles({
        cwd: await projectPathForId(record.projectId),
        sessionId: record.sessionId,
        claudeProjectDir: record.claudeProjectDir,
        userMessageId: params.userMessageId,
        dryRun: params.dryRun,
      })
    },
    async dropTrailingTurn(params: ClaudeDropTrailingTurnParams) {
      if (!params.sessionId) throw new Error('A Clotho session id is required')
      return dropTrailingTurn(await scoped({ ...params, sessionId: params.sessionId }))
    },
    async sampleContextUsage(params: ClaudeSampleContextUsageParams) {
      if (!params.sessionId) return null
      const record = await resolve({ sessionId: params.sessionId })
      if (!record.data.claudeSessionId) return null
      const scopedParams = {
        ...params,
        sessionId: record.sessionId,
        claudeProjectDir: record.claudeProjectDir,
        cwd: await projectPathForId(record.projectId),
      }
      const live = await registry.sampleContextUsage(scopedParams)
      if (live !== null || registry.hasLiveQuery(record.sessionId)) return live
      return sampleSessionContextUsage(scopedParams, proxy)
    },
    async sessionPurgeDeadPairs(params: ClaudePurgeDeadPairsParams) {
      if (!params.sessionId) throw new Error('A Clotho session id is required')
      return purgeDeadPairs(await scoped({ ...params, sessionId: params.sessionId }))
    },
    async sessionQueryEnsure(params: ClaudeSessionQueryEnsureParams) {
      const { projectId, ...prepared } = await queryOptions(params)
      ensureAvailable(projectId)
      const result = await registry.ensure(prepared)
      streamSessions.set(result.streamId, params.sessionId)
      const record = (await storage.sessionList())[params.sessionId]
      if (record?.projectId) streamProjects.set(result.streamId, record.projectId)
      return result
    },
    async sessionQueryRebuild(params: ClaudeSessionQueryRebuildParams) {
      const { projectId, ...prepared } = await queryOptions(params)
      ensureAvailable(projectId)
      const result = await registry.rebuild({ ...params, ...prepared })
      streamSessions.set(result.streamId, params.sessionId)
      const record = (await storage.sessionList())[params.sessionId]
      if (record?.projectId) streamProjects.set(result.streamId, record.projectId)
      return result
    },
    sessionQueryPush(params: ClaudeSessionQueryPushParams) {
      const projectId = streamProjects.get(params.streamId)
      if (projectId) ensureAvailable(projectId)
      return registry.push(params)
    },
  }
}
