import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import type { SkillDirectoryEntry, SkillDirectoryMode } from '@/shared/rpc'

import { clothoDir } from '../../app-data'

const DIRECTORY_URL =
  'https://github.com/zhbhun/clotho-data/raw/refs/heads/main/lib/skills/index.json'
const updated = new Set<string>()
const pending = new Map<string, Promise<SkillDirectoryEntry[]>>()

/** Validate both disk and network data before using it or replacing the cache. */
function parseDirectory(value: unknown): SkillDirectoryEntry[] {
  if (!Array.isArray(value)) throw new Error('Invalid skill directory')
  const ids = new Set<string>()
  return value.map((skill) => {
    if (
      !skill ||
      typeof skill.id !== 'string' ||
      !skill.id.trim() ||
      typeof skill.name !== 'string' ||
      !skill.name.trim() ||
      skill.name !== skill.name.trim() ||
      skill.name.startsWith('-') ||
      skill.name === '.' ||
      skill.name === '..' ||
      /[*/\\\p{Cc}]/u.test(skill.name) ||
      typeof skill.source !== 'string' ||
      !(
        /^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(skill.source) ||
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(skill.source)
      ) ||
      /\/\.{1,2}$/.test(skill.source) ||
      !Number.isSafeInteger(skill.installs) ||
      skill.installs < 0 ||
      (skill.category !== undefined && typeof skill.category !== 'string')
    ) {
      throw new Error('Invalid skill directory entry')
    }
    if (ids.has(skill.id)) throw new Error('Duplicate skill directory identity: ' + skill.id)
    ids.add(skill.id)
    return {
      id: skill.id,
      name: skill.name,
      source: skill.source,
      installs: skill.installs,
      category: skill.category || 'other',
      ...(typeof skill.description === 'string' ? { description: skill.description } : {}),
      ...(typeof skill.url === 'string' && /^https:\/\//i.test(skill.url)
        ? { url: skill.url }
        : {}),
    }
  })
}

export async function getSkillDirectory(
  mode: SkillDirectoryMode,
  cacheDir = clothoDir(),
): Promise<SkillDirectoryEntry[] | null> {
  const file = path.join(cacheDir, 'skills', 'index.json')
  let cached: SkillDirectoryEntry[] | null = null
  let raw: string | undefined
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (raw !== undefined) {
    try {
      cached = parseDirectory(JSON.parse(raw))
    } catch {
      // A malformed disposable cache is refreshed just like a missing one.
    }
  }
  if (mode === 'cache') return cached
  if (cached && (mode === 'prefetch' || updated.has(file))) return cached

  let request = pending.get(file)
  if (!request) {
    request = download().finally(() => pending.delete(file))
    pending.set(file, request)
  }
  return request

  async function download() {
    const response = await fetch(DIRECTORY_URL, { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('Skill directory request failed: ' + response.status)
    const value: unknown = await response.json()
    const entries = parseDirectory(value)
    const parent = path.dirname(file)
    const temporary = path.join(parent, `.index.${process.pid}.${randomUUID()}.tmp`)
    await fs.mkdir(parent, { recursive: true })
    try {
      await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      })
      await fs.rename(temporary, file)
    } finally {
      await fs.unlink(temporary).catch(() => undefined)
    }
    updated.add(file)
    return entries
  }
}
