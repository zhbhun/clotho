import { promises as fs } from 'node:fs'
import path from 'node:path'

import {
  getSessionInfo,
  deleteSession as sdkDeleteSession,
  renameSession as sdkRenameSession,
} from '@anthropic-ai/claude-agent-sdk'

import { projectPathForId } from './projects'
import { claudeConfigDir, sessionProjectDir, sessionSdkOptions } from './session-files'
import { type HeadTail } from './session-meta'

export {
  addProjectFromFolder,
  createProject,
  listClaudeProjects,
  projectPathForId,
  removeProject,
  selectFiles,
  selectProjectFolder,
  setProjectLastOpened,
  updateProject,
} from './projects'

const SESSION_CHUNK = 65_536

export function systemTimeSeconds(timestampMs: number) {
  return Math.floor(timestampMs / 1000)
}

export async function modifiedSeconds(filePath: string) {
  try {
    const stats = await fs.stat(filePath)
    return systemTimeSeconds((stats.mtimeMs || stats.birthtimeMs || Date.now()) as number)
  } catch {
    return 0
  }
}

export function claudeDir() {
  return claudeConfigDir()
}

export async function readHeadTail(filePath: string): Promise<HeadTail> {
  const handle = await fs.open(filePath, 'r')
  try {
    const stats = await handle.stat()
    const headLength = Math.min(Number(stats.size), SESSION_CHUNK)
    const headBuffer = Buffer.alloc(headLength)
    const headRead = await handle.read(headBuffer, 0, headLength, 0)
    const head = headBuffer.subarray(0, headRead.bytesRead).toString('utf8')

    if (stats.size <= SESSION_CHUNK) {
      return { head, tail: head }
    }

    const tailBuffer = Buffer.alloc(SESSION_CHUNK)
    const start = Number(stats.size) - SESSION_CHUNK
    const tailRead = await handle.read(tailBuffer, 0, SESSION_CHUNK, start)
    const tail = tailBuffer.subarray(0, tailRead.bytesRead).toString('utf8')
    return { head, tail }
  } finally {
    await handle.close()
  }
}

/**
 * User-initiated rename. Goes through the SDK's own store so the appended
 * custom-title record carries the fields the CLI expects; nothing else in
 * clotho may write to the transcript.
 */
export async function renameSession({
  projectId,
  sessionId,
  title,
  claudeProjectDir,
}: {
  projectId: string
  sessionId: string
  title: string
  claudeProjectDir?: string
}) {
  assertPathSegment(projectId, 'project id')
  assertPathSegment(sessionId, 'session id')
  const projectPath = await projectPathForId(projectId)
  await sdkRenameSession(sessionId, title, sessionSdkOptions(projectPath, claudeProjectDir))
}

export function assertPathSegment(value: string, label: string) {
  if (!value || value === '.' || value === '..' || value.includes('/') || value.includes('\\')) {
    throw new Error(`Invalid ${label}: ${value}`)
  }
}

export async function deleteSession({
  projectId,
  sessionId,
  claudeProjectDir,
}: {
  projectId: string
  sessionId: string
  claudeProjectDir?: string
}) {
  assertPathSegment(projectId, 'project id')
  assertPathSegment(sessionId, 'session id')
  const dir = await projectPathForId(projectId)
  const projectDir = sessionProjectDir(dir, claudeProjectDir, claudeDir())
  const sdkOptions = sessionSdkOptions(dir, claudeProjectDir)
  const transcriptPath = path.join(projectDir, `${sessionId}.jsonl`)
  const subagentDir = path.join(projectDir, sessionId)
  const removeTranscript = () => fs.rm(transcriptPath, { force: true })
  const removeSubagentDir = () => fs.rm(subagentDir, { force: true, recursive: true })
  if (!(await getSessionInfo(sessionId, sdkOptions))) {
    // A query cancelled before init can leave a JSONL file without enough
    // metadata for getSessionInfo. Remove that orphan transcript as well.
    await removeTranscript()
    await removeSubagentDir()
    return
  }

  try {
    await sdkDeleteSession(sessionId, sdkOptions)
  } catch (caught) {
    if (!(await getSessionInfo(sessionId, sdkOptions))) {
      await removeTranscript()
      await removeSubagentDir()
      return
    }
    throw caught
  }
  await removeTranscript()
  await removeSubagentDir()
}
