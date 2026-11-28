import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { toast } from '@/shadcn/toast'
import type { MarketSkill } from '@/shared/rpc'

import { installMarketSkill, listAgentSkills } from '../../services/claude/agent-config'
import { directoryName } from './skill-grid'

export function useSkillInstallation(isActive: boolean) {
  const { t } = useTranslation()
  const [installedSources, setInstalledSources] = useState<Map<string, string | undefined>>(
    new Map(),
  )
  const [pending, setPending] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!isActive) return
    let active = true
    listAgentSkills()
      .then((skills) => {
        if (active)
          setInstalledSources(
            (current) =>
              new Map([
                ...skills.map(({ name, marketSource }) => [name, marketSource] as const),
                ...current,
              ]),
          )
      })
      .catch(() => {
        if (active) toast.add({ title: t('settings.agent.loadError'), type: 'error' })
      })
    return () => {
      active = false
    }
  }, [t, isActive])

  async function handleInstall({ source, name }: MarketSkill) {
    const directory = directoryName(name)
    setPending((current) => new Set(current).add(directory))
    try {
      await installMarketSkill(source, name)
      setInstalledSources((current) => new Map(current).set(directory, source))
    } catch (error) {
      toast.add({
        title: t('settings.agent.skillMarket.installFailed', { name }),
        description: error instanceof Error ? error.message : undefined,
        type: 'error',
      })
    } finally {
      setPending((current) => {
        const next = new Set(current)
        next.delete(directory)
        return next
      })
    }
  }

  return {
    installedSources,
    pending,
    onInstall: handleInstall,
    onUninstall(directory: string) {
      setInstalledSources((current) => {
        const next = new Map(current)
        next.delete(directory)
        return next
      })
    },
  }
}
