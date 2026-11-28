import assert from 'node:assert'

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AppPreferences } from '@/shared/rpc'

import { useCatalogCache } from '../../components/marketplace/catalog-cache'
import { Extensions } from '../../components/marketplace/extensions'
import { useSettingsDetailStore } from '../../components/marketplace/settings-detail-store'
import { useSkillCatalogCache } from '../../components/marketplace/skill-catalog-cache'
import { ThemeProvider } from '../../components/theme-provider'
import { LanguageProvider } from '../../i18n/language-provider'
import { appI18n } from '../../i18n/runtime'
import {
  DEFAULT_APP_PREFERENCES,
  flushAppSettings,
  initializeAppSettings,
} from '../../services/app-settings'
import * as agentConfig from '../../services/claude/agent-config'
import { ShortcutRuntimeProvider, shortcutRuntime } from '../../services/shortcuts/runtime'
import { ModelConfigurationProvider } from '../../stores/model-configuration-context'
import { ProviderUsageProvider } from '../../stores/provider-usage-context'
import { SettingsPage } from './index'

let savedPreferences: AppPreferences[] = []

function TestSettingsPage({
  extensions = false,
  ...props
}: ComponentProps<typeof SettingsPage> & { extensions?: boolean }) {
  return (
    <LanguageProvider initialPreference="zh-CN" instance={appI18n}>
      <ThemeProvider disableTransitionOnChange={false}>
        <ModelConfigurationProvider>
          <ProviderUsageProvider>
            <ShortcutRuntimeProvider runtime={shortcutRuntime}>
              {extensions ? <Extensions /> : <SettingsPage {...props} />}
            </ShortcutRuntimeProvider>
          </ProviderUsageProvider>
        </ModelConfigurationProvider>
      </ThemeProvider>
    </LanguageProvider>
  )
}

describe('SettingsPage', () => {
  beforeEach(async () => {
    await appI18n.changeLanguage('zh-CN')
    localStorage.clear()
    savedPreferences = []
    useCatalogCache.setState(useCatalogCache.getInitialState(), true)
    vi.spyOn(agentConfig, 'getAgentPluginDirectory').mockResolvedValue([])
    vi.spyOn(agentConfig, 'getAgentSkillDirectory').mockResolvedValue([])
    useSkillCatalogCache.setState(useSkillCatalogCache.getInitialState(), true)
    vi.spyOn(agentConfig, 'readLocalPluginCatalog').mockResolvedValue(null)
    useSettingsDetailStore.setState({ view: { kind: 'list' }, isDirty: false, leaf: '' })
    await initializeAppSettings({
      load: async () => DEFAULT_APP_PREFERENCES,
      save: async (preferences) => {
        savedPreferences.push(preferences)
        return preferences
      },
    })
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('persists the default permission mode for new sessions', async () => {
    const user = userEvent.setup()
    render(<TestSettingsPage open onOpenChange={vi.fn()} />)

    await user.click(screen.getByRole('radio', { name: /^允许编辑/ }))

    await flushAppSettings()
    expect(savedPreferences.at(-1)).toMatchObject({ defaultPermissionMode: 'acceptEdits' })
  })

  it('restores the last saved permission mode when persistence fails', async () => {
    await initializeAppSettings({
      load: async () => DEFAULT_APP_PREFERENCES,
      save: async () => {
        throw new Error('Disk write failed')
      },
    })
    const user = userEvent.setup()
    render(<TestSettingsPage open onOpenChange={vi.fn()} />)

    await user.click(screen.getByRole('radio', { name: /^允许编辑/ }))

    await waitFor(() => expect(screen.getAllByRole('radio')[0]).toBeChecked())
    expect(screen.getAllByRole('radio')[1]).not.toBeChecked()
  })

  it('changes and persists the application language', async () => {
    const user = userEvent.setup()
    render(<TestSettingsPage open onOpenChange={vi.fn()} />)

    await user.click(screen.getByRole('combobox', { name: '语言' }))
    await user.click(await screen.findByRole('option', { name: 'English' }))

    expect(screen.getByRole('heading', { level: 1, name: 'General' })).toBeInTheDocument()
    await flushAppSettings()
    expect(savedPreferences.at(-1)).toMatchObject({ language: 'en' })
  })

  it('applies and persists an explicit theme selection', async () => {
    const user = userEvent.setup()
    render(<TestSettingsPage open onOpenChange={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: '外观' }))
    await user.click(screen.getByRole('radio', { name: '深色' }))

    expect(document.documentElement).toHaveClass('dark')
    await flushAppSettings()
    expect(savedPreferences.at(-1)).toMatchObject({ appearance: { theme: 'dark' } })
  })

  it('cancels an unfinished color edit without closing settings or persisting it', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<TestSettingsPage open onOpenChange={onOpenChange} />)
    await user.click(screen.getByRole('button', { name: '外观' }))

    const accentInput = screen.getByRole('textbox', { name: '亮色主题强调色' })
    await user.clear(accentInput)
    await user.type(accentInput, '#123456')
    await user.keyboard('{Escape}')

    expect(screen.getByRole('dialog', { name: '设置' })).toBeInTheDocument()
    expect(accentInput).toHaveValue('#171717')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(savedPreferences).toEqual([])
  })

  it('resets the selected category when settings is reopened', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    const { rerender } = render(<TestSettingsPage open onOpenChange={onOpenChange} />)
    await user.click(screen.getByRole('button', { name: '外观' }))

    rerender(<TestSettingsPage open={false} onOpenChange={onOpenChange} />)
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '设置' })).not.toBeInTheDocument(),
    )
    rerender(<TestSettingsPage open onOpenChange={onOpenChange} />)

    expect(await screen.findByRole('heading', { level: 1, name: '常规' })).toBeInTheDocument()
  })

  it('keeps transient category state while switching settings categories', async () => {
    const user = userEvent.setup()
    render(<TestSettingsPage open onOpenChange={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: '快捷键' }))
    const search = await screen.findByRole('textbox', { name: '搜索快捷键' })
    await user.type(search, '对话')

    await user.click(screen.getByRole('button', { name: '常规' }))
    await user.click(screen.getByRole('button', { name: '快捷键' }))

    expect(screen.getByRole('textbox', { name: '搜索快捷键' })).toHaveValue('对话')
  })

  it('renders the agent categories under the group label', async () => {
    const user = userEvent.setup()
    render(<TestSettingsPage open onOpenChange={vi.fn()} />)

    expect(screen.getByText('Agent')).toBeInTheDocument()
    for (const name of ['Claude Code', '插件', '子智能体', 'MCP', '技能']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }

    expect(screen.queryByRole('button', { name: '重新检测' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Claude Code' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Claude Code' })).toBeVisible()
    expect(screen.getByRole('button', { name: '重新检测' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '常规' }))
    expect(screen.queryByRole('button', { name: '重新检测' })).not.toBeInTheDocument()
  })

  it('opens a tabless plugin catalog within settings and returns to the installed list', async () => {
    vi.spyOn(agentConfig, 'listAgentPlugins').mockResolvedValue([])
    vi.spyOn(agentConfig, 'listAgentAvailablePlugins').mockResolvedValue([
      { pluginId: 'formatter@acme', name: 'formatter', marketplaceName: 'acme' },
    ])
    vi.spyOn(agentConfig, 'listAgentMarketplaces').mockResolvedValue([
      {
        name: 'acme',
        source: { source: 'github', repo: 'acme/plugins' },
        installLocation: '/acme',
      },
    ])
    const user = userEvent.setup()
    render(<TestSettingsPage open initialCategory="agent-plugins" onOpenChange={vi.fn()} />)

    expect(screen.queryByRole('button', { name: '插件广场', current: 'page' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '插件广场' }))
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('button', { name: '插件', current: 'page' })).toBeInTheDocument()
    expect(await screen.findByText('formatter')).toBeInTheDocument()
    await user.click(screen.getByTestId('settings-breadcrumb-root'))
    expect(await screen.findByRole('heading', { level: 1, name: '插件' })).toBeVisible()
    expect(screen.queryByText('formatter')).toBeNull()
  })

  it('opens the skill marketplace from an empty Skills list and shows the installed skill on return', async () => {
    vi.spyOn(agentConfig, 'getAgentCapabilityToggles').mockResolvedValue({
      disabledSkills: [],
      disabledMcpServers: [],
    })
    const item = {
      id: 'acme/tools/formatter',
      name: 'formatter',
      source: 'acme/tools',
      installs: 12000,
      category: 'utilities',
    }
    let installed = false
    vi.mocked(agentConfig.getAgentSkillDirectory).mockResolvedValue([item])
    vi.spyOn(agentConfig, 'listAgentSkills').mockImplementation(async () =>
      installed ? [{ name: item.name, description: 'Installed from acme/tools' }] : [],
    )
    vi.spyOn(agentConfig, 'installMarketSkill').mockImplementation(async () => {
      installed = true
    })
    const user = userEvent.setup()
    render(<TestSettingsPage open initialCategory="agent-skills" onOpenChange={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: /已安装\s*0/ })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '打开技能市场' }))
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('button', { name: '技能', current: 'page' })).toBeVisible()
    await user.click((await screen.findAllByRole('button', { name: /安装 formatter/ }))[0])
    await user.click(screen.getByTestId('settings-breadcrumb-root'))

    expect(await screen.findByText('Installed from acme/tools')).toBeVisible()
  })

  it('returns to the originating Marketplace tab and guards unsaved source changes', async () => {
    vi.spyOn(agentConfig, 'listAgentPlugins').mockResolvedValue([])
    vi.spyOn(agentConfig, 'listAgentAvailablePlugins').mockResolvedValue([
      { pluginId: 'formatter@acme', name: 'formatter', marketplaceName: 'acme' },
    ])
    vi.spyOn(agentConfig, 'listAgentMarketplaces').mockResolvedValue([
      {
        name: 'acme',
        source: { source: 'github', repo: 'acme/plugins' },
        installLocation: '/acme',
      },
    ])
    vi.spyOn(agentConfig, 'getAgentPluginDetails').mockResolvedValue({
      pluginId: 'formatter@acme',
      name: 'formatter',
      description: 'Formatter details',
      installed: false,
      skills: [],
      commands: [],
      mcpServers: [],
      subagents: [],
      hooks: [],
    })
    const addMarketplace = vi.spyOn(agentConfig, 'addAgentMarketplace').mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<TestSettingsPage extensions open onOpenChange={vi.fn()} />)

    await user.click(await screen.findByText('formatter'))
    expect(await screen.findByText('Formatter details')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '插件' }))
    expect(screen.getByRole('tab', { name: '插件' })).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('tab', { name: '插件市场' }))
    const marketplaceTile = (await screen.findByText('acme')).closest('[data-marketplace-tile]')
    assert(marketplaceTile instanceof HTMLElement)
    await user.click(marketplaceTile)
    expect(await screen.findByRole('heading', { name: 'acme' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '插件市场' }))
    expect(screen.getByRole('tab', { name: '插件市场' })).toHaveAttribute('aria-selected', 'true')

    await user.click(await screen.findByRole('button', { name: '添加市场' }))
    await user.type(screen.getByLabelText('来源'), 'acme/new-market')
    await user.click(screen.getByRole('button', { name: '插件市场' }))
    expect(await screen.findByRole('alertdialog', { name: '放弃更改？' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '放弃' }))
    expect(screen.getByRole('tab', { name: '插件市场' })).toHaveAttribute('aria-selected', 'true')

    await user.click(await screen.findByRole('button', { name: '添加市场' }))
    await user.type(screen.getByLabelText('来源'), 'acme/other')
    await user.click(screen.getByRole('button', { name: '添加市场' }))
    await waitFor(() => expect(addMarketplace).toHaveBeenCalledWith('acme/other'))
    expect(await screen.findByRole('tab', { name: '插件市场' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.queryByRole('alertdialog', { name: '放弃更改？' })).toBeNull()

    expect(useSettingsDetailStore.getState().view).toEqual({ kind: 'list' })
  })

  describe('subagent detail leave guard', () => {
    function renderSubagentsPage(detailFile: string | null) {
      useSettingsDetailStore.setState({
        view: {
          kind: 'detail',
          categoryId: 'agent-subagents',
          file: detailFile,
          page: 'entry',
          sub: null,
        },
        leaf: detailFile ?? '新建子智能体',
        isDirty: false,
      })
      render(<TestSettingsPage open initialCategory="agent-subagents" onOpenChange={vi.fn()} />)
      // The mounted editor re-derives isDirty from its untouched form; flip it
      // afterwards to simulate unsaved changes.
      return {
        markDirty: () => useSettingsDetailStore.setState({ isDirty: true }),
      }
    }

    it('lets a clean detail page hand off to a clicked sidebar category', async () => {
      const user = userEvent.setup()
      renderSubagentsPage('reviewer')

      // The detail page replaces the list; the category header is suppressed.
      expect(screen.getByRole('heading', { name: 'reviewer' })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: '外观' }))

      // A clean hand-off activates the clicked category and closes the detail.
      expect(screen.getByRole('heading', { name: '外观' })).toBeInTheDocument()
      expect(useSettingsDetailStore.getState().view.kind).toBe('list')
    })

    it('keeps the detail page and blocks the category when leaving dirty via the sidebar', async () => {
      const user = userEvent.setup()
      const { markDirty } = renderSubagentsPage('reviewer')
      markDirty()

      await user.click(screen.getByRole('button', { name: '外观' }))

      // The discard dialog is pending; the category never activated.
      expect(await screen.findByRole('alertdialog', { name: '放弃更改？' })).toBeInTheDocument()
      expect(useSettingsDetailStore.getState().view.kind).toBe('detail')
      expect(useSettingsDetailStore.getState().isLeavePending).toBe(true)

      // Resolve the dialog so its portal does not leak into the next test.
      await user.click(screen.getByRole('button', { name: '放弃' }))
      expect(useSettingsDetailStore.getState().isLeavePending).toBe(false)
    })

    it('keeps the detail page and blocks the leave when the breadcrumb root is dirty', async () => {
      const user = userEvent.setup()
      const { markDirty } = renderSubagentsPage('reviewer')
      markDirty()

      await user.click(screen.getByTestId('settings-breadcrumb-root'))

      expect(await screen.findByRole('alertdialog', { name: '放弃更改？' })).toBeInTheDocument()
      expect(useSettingsDetailStore.getState().view.kind).toBe('detail')

      // Resolve the dialog so its portal does not leak into the next test.
      await user.click(screen.getByRole('button', { name: '放弃' }))
      expect(useSettingsDetailStore.getState().isLeavePending).toBe(false)
    })

    it('returns to the list directly from a clean breadcrumb root', async () => {
      const user = userEvent.setup()
      renderSubagentsPage('reviewer')

      await user.click(screen.getByTestId('settings-breadcrumb-root'))

      // A clean breadcrumb-root leave goes straight back to the list header.
      expect(screen.getByRole('heading', { name: '子智能体' })).toBeInTheDocument()
      expect(useSettingsDetailStore.getState().view.kind).toBe('list')
    })
  })

  describe('third-level detail navigation', () => {
    it('walks one level up from a clean third-level page via requestLeave', () => {
      useSettingsDetailStore.setState({
        view: {
          kind: 'detail',
          categoryId: 'agent-plugins',
          file: null,
          page: 'marketplaces',
          sub: { page: 'add', file: null },
        },
        leaf: '插件市场',
        subLeaf: '添加市场',
        isDirty: false,
      })

      useSettingsDetailStore.getState().requestLeave()

      // One level up lands on the second-level page, not the list.
      const view = useSettingsDetailStore.getState().view
      expect(view.kind).toBe('detail')
      if (view.kind === 'detail') expect(view.sub).toBeNull()
      expect(useSettingsDetailStore.getState().subLeaf).toBe('')
    })

    it('gates the level-up behind the discard dialog when the subpage is dirty', () => {
      useSettingsDetailStore.setState({
        view: {
          kind: 'detail',
          categoryId: 'agent-plugins',
          file: null,
          page: 'marketplaces',
          sub: { page: 'add', file: null },
        },
        leaf: '插件市场',
        subLeaf: '添加市场',
        isDirty: true,
      })

      useSettingsDetailStore.getState().requestLeave()
      expect(useSettingsDetailStore.getState().isLeavePending).toBe(true)

      useSettingsDetailStore.getState().confirmLeave()
      const view = useSettingsDetailStore.getState().view
      expect(view.kind).toBe('detail')
      if (view.kind === 'detail') expect(view.sub).toBeNull()
      expect(useSettingsDetailStore.getState().isDirty).toBe(false)
    })

    it('opens a subpage only within the matching open detail', () => {
      useSettingsDetailStore.setState({
        view: { kind: 'detail', categoryId: 'agent-plugins', file: null, page: 'entry', sub: null },
        leaf: '插件',
      })

      useSettingsDetailStore.getState().openSub('agent-subagents', 'add', null, '添加')
      const mismatched = useSettingsDetailStore.getState().view
      expect(mismatched.kind).toBe('detail')
      if (mismatched.kind === 'detail') expect(mismatched.sub).toBeNull()

      useSettingsDetailStore.getState().openSub('agent-plugins', 'add', null, '添加市场')
      const view = useSettingsDetailStore.getState().view
      expect(view.kind).toBe('detail')
      if (view.kind === 'detail') expect(view.sub).toEqual({ page: 'add', file: null })
      expect(useSettingsDetailStore.getState().subLeaf).toBe('添加市场')
    })

    it('renders the three breadcrumb segments while a subpage is open', () => {
      useSettingsDetailStore.setState({
        view: {
          kind: 'detail',
          categoryId: 'agent-plugins',
          file: null,
          page: 'marketplaces',
          sub: { page: 'add', file: null },
        },
        leaf: '插件市场',
        subLeaf: '添加市场',
      })
      render(<TestSettingsPage open initialCategory="agent-plugins" onOpenChange={vi.fn()} />)

      const bar = screen
        .getByTestId('settings-breadcrumb-root')
        .closest('[data-settings-breadcrumb-bar]')
      assert(bar !== null)
      expect(bar).toHaveTextContent('插件')
      expect(bar).toHaveTextContent('插件市场')
      expect(bar).toHaveTextContent('添加市场')
      // The category and middle segments are links (level-up); the leaf is plain text.
      expect(bar.querySelectorAll('a')).toHaveLength(2)
    })
  })
})
