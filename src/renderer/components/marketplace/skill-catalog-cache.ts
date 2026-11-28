import { create } from 'zustand'

import type { SkillDirectoryEntry } from '@/shared/rpc'

import { getAgentSkillDirectory } from '../../services/claude/agent-config'

interface SkillCatalogCache {
  entries: SkillDirectoryEntry[] | null
  loading: boolean
  error: boolean
}

export const useSkillCatalogCache = create<SkillCatalogCache>(() => ({
  entries: null,
  loading: false,
  error: false,
}))

let pending: Promise<void> | undefined

/** Share the catalog across section navigation and retain cached rows on refresh failure. */
export function refreshSkillCatalog(): Promise<void> {
  if (pending) return pending
  pending = load().finally(() => {
    pending = undefined
  })
  return pending
}

async function load() {
  useSkillCatalogCache.setState({ loading: true, error: false })
  try {
    const cached = await getAgentSkillDirectory('cache').catch(() => null)
    if (cached !== null) useSkillCatalogCache.setState({ entries: cached })
    const latest = await getAgentSkillDirectory('refresh')
    if (latest === null) throw new Error('Skill directory unavailable')
    useSkillCatalogCache.setState({ entries: latest })
  } catch {
    useSkillCatalogCache.setState({ error: true })
  } finally {
    useSkillCatalogCache.setState({ loading: false })
  }
}
