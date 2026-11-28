import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import {
  getAgentPluginDirectory,
  getAgentSkillDirectory,
} from '../../../services/claude/agent-config'
import { useModelStartup } from '../hooks/use-model-startup'
import { ModelStartupBoundary } from './model-startup-boundary'

vi.mock('../hooks/use-model-startup', () => ({ useModelStartup: vi.fn() }))
vi.mock('../../../services/claude/agent-config', () => ({
  getAgentPluginDirectory: vi.fn(),
  getAgentSkillDirectory: vi.fn(),
}))
vi.mock('../../../services/desktop/client', () => ({ isDesktopRuntime: () => true }))
vi.mock('../session/model-onboarding', () => ({ ModelOnboarding: () => <div>Onboarding</div> }))

const startup: ReturnType<typeof useModelStartup> = {
  dismissModelOnboarding: vi.fn(),
  completeOnboarding: vi.fn(),
  initialStep: 1,
  shouldShowModelOnboarding: true,
  phase: 'onboarding',
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getAgentPluginDirectory).mockResolvedValue([])
  vi.mocked(getAgentSkillDirectory).mockResolvedValue([])
})

it('prefetches only after loading and all onboarding have finished, without blocking the home page', async () => {
  vi.mocked(useModelStartup).mockReturnValue({ ...startup, phase: 'bootstrap-loading' })
  const content = () => (
    <ModelStartupBoundary isProjectCatalogLoaded isSdkWaitBypassed={false}>
      <div>Home</div>
    </ModelStartupBoundary>
  )
  const view = render(content())
  expect(getAgentPluginDirectory).not.toHaveBeenCalled()
  expect(getAgentSkillDirectory).not.toHaveBeenCalled()
  vi.mocked(useModelStartup).mockReturnValue(startup)
  view.rerender(content())
  expect(screen.getByText('Onboarding')).toBeInTheDocument()
  expect(getAgentPluginDirectory).not.toHaveBeenCalled()
  expect(getAgentSkillDirectory).not.toHaveBeenCalled()

  vi.mocked(getAgentPluginDirectory).mockReturnValue(new Promise(() => {}))
  vi.mocked(getAgentSkillDirectory).mockRejectedValue(new Error('offline'))
  vi.mocked(useModelStartup).mockReturnValue({ ...startup, shouldShowModelOnboarding: false })
  view.rerender(
    <ModelStartupBoundary isProjectCatalogLoaded isSdkWaitBypassed={false}>
      <div>Home</div>
    </ModelStartupBoundary>,
  )
  expect(screen.getByText('Home')).toBeInTheDocument()
  await waitFor(() => expect(getAgentPluginDirectory).toHaveBeenCalledWith('prefetch'))
  expect(getAgentSkillDirectory).toHaveBeenCalledWith('prefetch')
})
