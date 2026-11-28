import { act, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import type { AgentSkillDocument } from '@/shared/rpc'

import { appI18n } from '../../i18n/runtime'
import { readAgentSkill } from '../../services/claude/agent-config'
import { SkillDetailPage } from './skill-detail-page'

vi.mock('../../services/claude/agent-config', () => ({ readAgentSkill: vi.fn() }))
vi.mock('../markdown-renderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}))

beforeEach(async () => {
  vi.resetAllMocks()
  await appI18n.changeLanguage('en')
})

it.each([undefined, { name: 'review', source: 'acme/tools', installs: 12000 }])(
  'replaces the loading skeleton with the local or remote skill document (%#)',
  async (marketSkill) => {
    let finish!: (document: AgentSkillDocument) => void
    vi.mocked(readAgentSkill).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const view = render(<SkillDetailPage name="review" marketSkill={marketSkill} />)
    expect(view.container.querySelector('[data-skill-detail-skeleton]')).toBeInTheDocument()
    await act(async () =>
      finish({ metadata: { name: 'Review skill' }, body: 'Review instructions' }),
    )
    expect(screen.getByText('Review instructions')).toBeInTheDocument()
    expect(view.container.querySelector('[data-skill-detail-skeleton]')).toBeNull()
  },
)

it('removes the skeleton and keeps directory metadata when the remote document fails', async () => {
  let fail!: (error: Error) => void
  vi.mocked(readAgentSkill).mockReturnValue(
    new Promise((_, reject) => {
      fail = reject
    }),
  )
  const view = render(
    <SkillDetailPage
      name="review"
      marketSkill={{ name: 'review', source: 'acme/tools', installs: 12000 }}
    />,
  )
  expect(view.container.querySelector('[data-skill-detail-skeleton]')).toBeInTheDocument()
  await act(async () => fail(new Error('offline')))
  expect(view.container.querySelector('[data-skill-detail-skeleton]')).toBeNull()
  expect(screen.getByText('review')).toBeInTheDocument()
  expect(screen.getByText('Skill document unavailable')).toBeInTheDocument()
})
