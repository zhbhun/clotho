import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SkillDirectoryEntry } from '@/shared/rpc'

import { appI18n } from '../../i18n/runtime'
import * as api from '../../services/claude/agent-config'
import { ShortcutRuntimeProvider, shortcutRuntime } from '../../services/shortcuts/runtime'
import { useSettingsDetailStore } from './settings-detail-store'
import { useSkillCatalogCache } from './skill-catalog-cache'
import { SkillMarketplace } from './skill-marketplace'

vi.mock('../../services/claude/agent-config', () => ({
  deleteAgentSkill: vi.fn(),
  getAgentSkillDirectory: vi.fn(),
  installMarketSkill: vi.fn(),
  listAgentSkills: vi.fn(),
}))
const mock = vi.mocked(api)
const ranked: SkillDirectoryEntry = {
  id: 'maker/ranked/ranked',
  name: 'ranked',
  source: 'maker/ranked',
  installs: 40000,
  category: 'developer-tools',
  url: 'https://skills.sh/maker/ranked/ranked',
}
const calendar: SkillDirectoryEntry = {
  id: 'example/calendar/calendar-helper',
  name: 'calendar:helper',
  source: 'example/calendar',
  installs: 12500,
  category: 'productivity',
}

beforeEach(async () => {
  await appI18n.changeLanguage('en')
  vi.resetAllMocks()
  useSkillCatalogCache.setState(useSkillCatalogCache.getInitialState(), true)
  useSettingsDetailStore.setState({ view: { kind: 'list' }, leaf: '', subLeaf: '' })
  mock.getAgentSkillDirectory.mockResolvedValue([ranked, calendar])
  mock.listAgentSkills.mockResolvedValue([])
})

function renderMarket(isActive = true) {
  return render(
    <ShortcutRuntimeProvider runtime={shortcutRuntime}>
      <SkillMarketplace isActive={isActive} />
    </ShortcutRuntimeProvider>,
  )
}
function search(value: string) {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
}

describe('SkillMarketplace', () => {
  it('previews ten per section, ranks only Popular and opens the full category', async () => {
    mock.getAgentSkillDirectory.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) => ({
        ...ranked,
        id: `maker/ranked/skill-${index}`,
        name: `skill-${index}`,
        installs: 20000 + index,
      })),
    )
    const user = userEvent.setup()
    const view = renderMarket()
    await screen.findAllByText('skill-11')
    const sections = [...view.container.querySelectorAll<HTMLElement>('[data-skill-section]')]
    expect(sections.map((section) => section.dataset.skillSection)).toEqual([
      'popular',
      'category:developer-tools',
    ])
    for (const section of sections)
      expect(section.querySelectorAll('[data-skill-tile]')).toHaveLength(10)
    expect(sections[0].querySelector('[data-avatar-rank]')).toHaveTextContent('1')
    expect(sections[1].querySelector('[data-avatar-rank]')).toBeNull()
    expect(within(sections[0]).getByText('20,011')).toBeInTheDocument()
    await user.click(within(sections[1]).getByRole('heading'))
    expect(useSettingsDetailStore.getState().view).toMatchObject({
      page: 'skill-section',
      file: 'category:developer-tools',
    })
    expect(view.container.querySelectorAll('[data-skill-tile]')).toHaveLength(12)
    expect(screen.getByRole('heading', { level: 1, name: 'Developer Tools' })).toBeInTheDocument()
    act(() => useSettingsDetailStore.getState().requestLeave())
    expect(view.container.querySelectorAll('[data-skill-section]')).toHaveLength(2)
  })

  it('searches cached names and repositories without issuing a search request', async () => {
    renderMarket()
    await screen.findAllByText('ranked')
    const calls = mock.getAgentSkillDirectory.mock.calls.length
    search('CALENDAR')
    expect(screen.getByText('calendar:helper')).toBeInTheDocument()
    expect(screen.queryByText('ranked')).toBeNull()
    search('maker/ranked')
    expect(screen.getByText('ranked')).toBeInTheDocument()
    search('excluded-plugin-skill')
    expect(screen.getByText('No results returned')).toBeInTheDocument()
    search('')
    expect(screen.getAllByText('ranked')).toHaveLength(2)
    expect(mock.getAgentSkillDirectory).toHaveBeenCalledTimes(calls)
  })

  it('shows cached Popular and categories together and retains them offline', async () => {
    let fail!: (error: Error) => void
    mock.getAgentSkillDirectory.mockImplementation(async (mode) =>
      mode === 'cache'
        ? [ranked, calendar]
        : new Promise((_, reject) => {
            fail = reject
          }),
    )
    renderMarket()
    expect(await screen.findByRole('heading', { name: 'Popular' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Productivity' })).toBeInTheDocument()
    await act(async () => fail(new Error('offline')))
    expect(screen.getAllByText('ranked')).toHaveLength(2)
    expect(screen.getByText('Could not update the skill catalog')).toBeInTheDocument()
    mock.getAgentSkillDirectory.mockResolvedValue([calendar])
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByText('ranked')).toBeNull())
    await waitFor(() => expect(screen.queryByText('Could not update the skill catalog')).toBeNull())
  })

  it('offers retry when no cache exists and the download fails', async () => {
    mock.getAgentSkillDirectory.mockImplementation(async (mode) => {
      if (mode === 'cache') return null
      throw new Error('offline')
    })
    renderMarket()
    const retry = await screen.findByRole('button', { name: 'Retry' })
    mock.getAgentSkillDirectory.mockResolvedValue([ranked])
    fireEvent.click(retry)
    expect(await screen.findByRole('heading', { name: 'Popular' })).toBeInTheDocument()
  })

  it('shares installation state between Popular and categories', async () => {
    mock.installMarketSkill.mockResolvedValue(undefined)
    renderMarket()
    const buttons = await screen.findAllByRole('button', { name: /Install ranked/ })
    fireEvent.click(buttons[0])
    await waitFor(() => expect(screen.getAllByText('Installed')).toHaveLength(2))
    expect(mock.installMarketSkill).toHaveBeenCalledExactlyOnceWith(ranked.source, ranked.name)
  })

  it('returns local skill details to their originating category', async () => {
    mock.listAgentSkills.mockResolvedValue([{ name: 'ranked', description: '' }])
    const user = userEvent.setup()
    const view = renderMarket()
    await screen.findAllByText('ranked')
    const category = view.container.querySelector<HTMLElement>(
      '[data-skill-section="category:developer-tools"]',
    )!
    await user.click(within(category).getByRole('button', { name: /More actions/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Open' }))
    expect(useSettingsDetailStore.getState().view).toMatchObject({
      page: 'skill-section',
      file: 'category:developer-tools',
      sub: { page: 'skill-detail', file: 'ranked' },
    })
    act(() => useSettingsDetailStore.getState().requestLeave())
    expect(useSettingsDetailStore.getState().view).toMatchObject({
      page: 'skill-section',
      sub: null,
    })
  })

  it('opens remote details from Popular and search without installing', async () => {
    renderMarket()
    fireEvent.click((await screen.findAllByText('ranked'))[0])
    expect(useSettingsDetailStore.getState().view).toMatchObject({
      page: 'skill-section',
      file: 'popular',
      sub: { marketSkill: ranked },
    })
    act(() => useSettingsDetailStore.getState().backToList())
    search('calendar')
    fireEvent.click(screen.getByText('calendar:helper'))
    expect(useSettingsDetailStore.getState().view).toMatchObject({
      page: 'skills',
      marketSkill: calendar,
    })
    expect(mock.installMarketSkill).not.toHaveBeenCalled()
  })

  it('allows install retry and marks only the selected source installed', async () => {
    mock.getAgentSkillDirectory.mockResolvedValue([
      calendar,
      { ...calendar, id: 'other/calendar/calendar-helper', source: 'other/calendar' },
    ])
    mock.installMarketSkill.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce()
    renderMarket()
    await screen.findAllByText('calendar:helper')
    search('calendar')
    const buttons = screen.getAllByRole('button', { name: /Install calendar:helper/ })
    fireEvent.click(buttons[0])
    await waitFor(() => expect(buttons[0]).toBeEnabled())
    fireEvent.click(buttons[0])
    expect(await screen.findByText('Installed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /More actions/ })).toBeInTheDocument()
    expect(mock.installMarketSkill).toHaveBeenCalledTimes(2)
  })

  it('compares provenance using the normalized local directory', async () => {
    mock.listAgentSkills.mockResolvedValue([
      { name: 'calendar-helper', description: '', marketSource: calendar.source },
    ])
    mock.getAgentSkillDirectory.mockResolvedValue([
      calendar,
      { ...calendar, id: 'other/calendar/calendar-helper', source: 'other/calendar' },
    ])
    renderMarket()
    await screen.findAllByText('calendar:helper')
    search('calendar')
    expect(screen.getByText('Installed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /More actions/ })).toBeInTheDocument()
  })

  it('uninstalls the local directory only after confirmation', async () => {
    const user = userEvent.setup()
    mock.listAgentSkills.mockResolvedValue([{ name: 'calendar-helper', description: '' }])
    renderMarket()
    await screen.findAllByText('calendar:helper')
    search('calendar')
    await user.click(screen.getByRole('button', { name: /More actions/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'Uninstall' }))
    expect(mock.deleteAgentSkill).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'Uninstall' }))
    expect(mock.deleteAgentSkill).toHaveBeenCalledWith('calendar-helper')
    expect(await screen.findByRole('button', { name: /Install calendar:helper/ })).toBeEnabled()
  })

  it('does not load the catalog or installed skills while inactive', () => {
    renderMarket(false)
    expect(mock.getAgentSkillDirectory).not.toHaveBeenCalled()
    expect(mock.listAgentSkills).not.toHaveBeenCalled()
  })
})
