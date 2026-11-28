import { type ReactNode, useEffect } from 'react'

import {
  getAgentPluginDirectory,
  getAgentSkillDirectory,
} from '../../../services/claude/agent-config'
import { isDesktopRuntime } from '../../../services/desktop/client'
import { useModelStartup } from '../hooks/use-model-startup'
import { ModelOnboarding } from '../session/model-onboarding'
import { WorkbenchStartupLoading } from './loading-state'

export function ModelStartupBoundary({
  children,
  isProjectCatalogLoaded,
  isSdkWaitBypassed,
}: {
  children: ReactNode
  isProjectCatalogLoaded: boolean
  isSdkWaitBypassed: boolean
}) {
  const startup = useModelStartup(isProjectCatalogLoaded, isSdkWaitBypassed)
  const isReady =
    startup.phase !== 'bootstrap-loading' &&
    startup.phase !== 'sdk-loading' &&
    !startup.shouldShowModelOnboarding
  useEffect(() => {
    if (!isReady || !isDesktopRuntime()) return
    void getAgentPluginDirectory('prefetch').catch(() => {
      // Opening a list will retry; prefetch must not block the workbench.
    })
    void getAgentSkillDirectory('prefetch').catch(() => {})
  }, [isReady])
  if (startup.phase === 'bootstrap-loading' || startup.phase === 'sdk-loading')
    return <WorkbenchStartupLoading />
  if (startup.shouldShowModelOnboarding)
    return (
      <ModelOnboarding
        initialStep={startup.initialStep}
        onSkip={startup.dismissModelOnboarding}
        onComplete={startup.completeOnboarding}
      />
    )
  return children
}
