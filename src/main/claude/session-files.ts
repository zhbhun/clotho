import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { SessionKey, SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'

import { projectDirNameFromPath } from './sessions'

export function claudeConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
}

export function assertRecordSegment(value: string, label: string) {
  if (!value || value === '.' || value === '..' || /[/\\\0]/.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
}

export function sessionProjectDir(
  projectPath: string,
  claudeProjectDir?: string,
  configDir = claudeConfigDir(),
) {
  const directory = claudeProjectDir ?? projectDirNameFromPath(projectPath)
  assertRecordSegment(directory, 'Claude project directory')
  return path.join(configDir, 'projects', directory)
}

/** Per-process namespace: never change the Electron main process's environment for a session. */
export function sessionEnvironment(claudeProjectDir: string) {
  if (
    !/^[a-zA-Z0-9_-]{1,64}$/.test(claudeProjectDir) ||
    /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(claudeProjectDir)
  ) {
    throw new Error('Invalid Claude project directory')
  }
  return {
    ...process.env,
    CLAUDE_SECURESTORAGE_CONFIG_DIR:
      process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR ?? '',
    CLAUDE_CONFIG_DIR: claudeConfigDir(),
    CLAUDE_CODE_PROJECT_DIR_NAME: claudeProjectDir,
  }
}

/**
 * SDK data helpers read their host's environment, unlike query's child process.
 * A store scoped to one known directory keeps those reads independent across projects.
 * It is only used by the SDK's data helpers, never as a query transcript mirror.
 */
export function sessionFileStore(directory: string): SessionStore {
  const fileOf = (key: SessionKey) => {
    assertRecordSegment(key.sessionId, 'session id')
    if (!key.subpath) return path.join(directory, `${key.sessionId}.jsonl`)
    const parts = key.subpath.split('/')
    parts.forEach((part) => assertRecordSegment(part, 'session subpath'))
    return path.join(directory, key.sessionId, ...parts) + '.jsonl'
  }
  return {
    async load(key) {
      const file = fileOf(key)
      let source: string
      try {
        source = await fs.readFile(file, 'utf8')
      } catch (caught) {
        if ((caught as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw caught
      }
      const entries = source.split('\n').flatMap((line): SessionStoreEntry[] => {
        try {
          const entry: unknown = JSON.parse(line)
          return entry &&
            typeof entry === 'object' &&
            typeof (entry as { type?: unknown }).type === 'string'
            ? [entry as SessionStoreEntry]
            : []
        } catch {
          return []
        }
      })
      if (key.subpath) {
        try {
          const metadata: unknown = JSON.parse(
            await fs.readFile(file.replace(/\.jsonl$/, '.meta.json'), 'utf8'),
          )
          if (metadata && typeof metadata === 'object')
            entries.push({ ...metadata, type: 'agent_metadata' })
        } catch {
          // A subagent can have a transcript before its metadata sidecar is written.
        }
      }
      return entries
    },
    async append(key, entries) {
      const file = fileOf(key)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.appendFile(file, entries.map((entry) => JSON.stringify(entry) + '\n').join(''))
    },
    async delete(key) {
      await fs.rm(fileOf(key), { force: true })
      await fs.rm(path.join(directory, key.sessionId), { recursive: true, force: true })
    },
    async listSubkeys(key) {
      assertRecordSegment(key.sessionId, 'session id')
      const root = path.join(directory, key.sessionId)
      const keys: string[] = []
      const visit = async (relative: string) => {
        const entries = await fs
          .readdir(path.join(root, relative), { withFileTypes: true })
          .catch((caught: unknown) => {
            if ((caught as NodeJS.ErrnoException).code === 'ENOENT') return []
            throw caught
          })
        for (const entry of entries) {
          const child = relative ? `${relative}/${entry.name}` : entry.name
          if (entry.isDirectory()) await visit(child)
          else if (entry.isFile() && child.endsWith('.jsonl')) keys.push(child.slice(0, -6))
        }
      }
      await visit('')
      return keys
    },
  }
}

export function sessionSdkOptions(projectPath: string, claudeProjectDir?: string) {
  return claudeProjectDir
    ? {
        dir: projectPath,
        sessionStore: sessionFileStore(sessionProjectDir(projectPath, claudeProjectDir)),
      }
    : { dir: projectPath }
}
