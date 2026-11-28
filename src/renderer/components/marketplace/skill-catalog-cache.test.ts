import { beforeEach, expect, it, vi } from 'vitest'

import type { SkillDirectoryEntry } from '@/shared/rpc'

import { getAgentSkillDirectory } from '../../services/claude/agent-config'
import { refreshSkillCatalog, useSkillCatalogCache } from './skill-catalog-cache'

vi.mock('../../services/claude/agent-config', () => ({ getAgentSkillDirectory: vi.fn() }))
const entry: SkillDirectoryEntry = {
  id: 'acme/tools/review',
  name: 'review',
  source: 'acme/tools',
  installs: 15000,
  category: 'utilities',
}
beforeEach(() => {
  vi.resetAllMocks()
  useSkillCatalogCache.setState(useSkillCatalogCache.getInitialState(), true)
})

it('coalesces concurrent list opens and publishes cached counts before the update completes', async () => {
  let finish!: (rows: SkillDirectoryEntry[]) => void
  vi.mocked(getAgentSkillDirectory).mockImplementation(async (mode) =>
    mode === 'cache'
      ? [entry]
      : new Promise((resolve) => {
          finish = resolve
        }),
  )
  const first = refreshSkillCatalog()
  const second = refreshSkillCatalog()
  expect(first).toBe(second)
  await vi.waitFor(() => expect(getAgentSkillDirectory).toHaveBeenCalledWith('refresh'))
  expect(useSkillCatalogCache.getState()).toMatchObject({ loading: true, entries: [entry] })
  finish([{ ...entry, installs: 20000 }])
  await first
  expect(getAgentSkillDirectory).toHaveBeenCalledTimes(2)
  expect(useSkillCatalogCache.getState()).toMatchObject({
    loading: false,
    entries: [{ installs: 20000 }],
  })
})

it('still attempts the download when reading the cache fails', async () => {
  vi.mocked(getAgentSkillDirectory)
    .mockRejectedValueOnce(new Error('disk read failed'))
    .mockResolvedValueOnce([entry])
  await refreshSkillCatalog()
  expect(getAgentSkillDirectory).toHaveBeenCalledWith('refresh')
  expect(useSkillCatalogCache.getState()).toMatchObject({ error: false, entries: [entry] })
})
