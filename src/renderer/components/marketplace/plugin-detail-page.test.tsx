import { render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import { appI18n } from '../../i18n/runtime'
import { PluginDetailSections } from './plugin-detail-page'

beforeEach(async () => {
  await appI18n.changeLanguage('en-US')
})

it('renders all five component groups and keeps distinct same-name rows across updates', () => {
  const error = vi.spyOn(console, 'error')
  const details = {
    skills: [{ name: 'skill', description: 'Skill content' }],
    commands: [{ name: 'command', description: 'Command content' }],
    mcpServers: [{ name: 'context7', summary: 'https://mcp.context7.com/mcp' }],
    subagents: [
      { key: 'agent:first', name: 'AGENT', description: 'First agent' },
      { key: 'agent:second', name: 'AGENT', description: 'Second agent' },
    ],
    hooks: [{ name: 'SessionStart', description: 'startup' }],
  }
  try {
    const { rerender } = render(<PluginDetailSections details={details} />)
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(5)
    for (const content of [
      'Skill content',
      'Command content',
      'https://mcp.context7.com/mcp',
      'First agent',
      'Second agent',
      'SessionStart',
      'startup',
    ]) {
      expect(screen.getByText(content)).toBeInTheDocument()
    }
    rerender(
      <PluginDetailSections details={{ ...details, subagents: details.subagents.slice(1) }} />,
    )
    expect(screen.queryByText('First agent')).not.toBeInTheDocument()
    expect(screen.getByText('Second agent')).toBeInTheDocument()
    expect(error).not.toHaveBeenCalled()
  } finally {
    error.mockRestore()
  }
})
