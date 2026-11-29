import { Puzzle, Sparkles, Store } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shadcn/tabs'

import { APP_CONTENT_CONTAINER_CLASS } from '../app-layout'
import { TransientScrollArea } from '../transient-scroll-area'
import { InstallPluginDetailPage, InstallPluginPage } from './install-page'
import { MarketplaceAddPage, MarketplaceDetailPage, MarketplaceListPage } from './marketplace-pages'
import { useSettingsDetailStore } from './settings-detail-store'
import { SkillDetailPage } from './skill-detail-page'
import { SkillMarketplace } from './skill-marketplace'

export type MarketplaceEntryTab = 'plugins' | 'skills'

export function MarketplaceSettings({
  initialTab,
  hideTabs = false,
  sectionToolbar,
  isActive = true,
}: {
  initialTab: MarketplaceEntryTab
  hideTabs?: boolean
  sectionToolbar?: HTMLElement | null
  isActive?: boolean
}) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<string>(initialTab)
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const view = useSettingsDetailStore((state) => state.view)

  let detailContent: ReactNode = null
  if (view.kind === 'detail' && view.categoryId === 'agent-marketplace') {
    if (view.page === 'skills' && view.file)
      detailContent = (
        <SkillDetailPage
          key={view.marketSkill?.source + view.file}
          name={view.file}
          marketSkill={view.marketSkill}
        />
      )
    if (view.page === 'skill-section') {
      detailContent =
        view.sub?.page === 'skill-detail' && view.sub.file ? (
          <SkillDetailPage
            key={view.sub.marketSkill?.source + view.sub.file}
            name={view.sub.file}
            marketSkill={view.sub.marketSkill}
          />
        ) : (
          <SkillMarketplace key={view.file} toolbar={sectionToolbar} isActive={isActive} />
        )
    }
    if (view.page === 'install' && view.file)
      detailContent = <InstallPluginDetailPage pluginId={view.file} />
    if (view.page === 'install-section') {
      detailContent =
        view.sub?.page === 'install-detail' && view.sub.file ? (
          <InstallPluginDetailPage pluginId={view.sub.file} />
        ) : (
          <InstallPluginPage key={view.file} toolbar={sectionToolbar} isActive={isActive} />
        )
    }
    if (view.page === 'marketplaces') {
      detailContent = view.file ? (
        <MarketplaceDetailPage marketplaceName={view.file} />
      ) : (
        <MarketplaceAddPage />
      )
    }
  }
  if (detailContent) {
    return hideTabs ? detailContent : <MarketContent isDetail>{detailContent}</MarketContent>
  }

  if (hideTabs)
    return initialTab === 'skills' ? (
      <SkillMarketplace isActive={isActive} />
    ) : (
      <InstallPluginPage isActive={isActive} />
    )

  return (
    <Tabs className="min-h-0 flex-1 gap-0" value={tab} onValueChange={setTab}>
      <header
        className="window-titlebar content-titlebar session-tabs app-region-drag flex h-10 shrink-0 items-center justify-between gap-3 px-4"
        data-has-tabs="true"
      >
        <TabsList className="app-region-no-drag shrink-0 gap-1 bg-transparent p-0 group-data-horizontal/tabs:h-7">
          {(
            [
              ['plugins', t('settings.agent.title.plugins'), Puzzle],
              ['skills', t('settings.agent.title.skills'), Sparkles],
              ['marketplaces', t('settings.agent.plugins.marketplaces'), Store],
            ] as const
          ).map(([value, label, Icon]) => (
            <TabsTrigger
              key={value}
              className="session-tab h-7 min-w-16 flex-none border-0 px-3 font-normal"
              value={value}
            >
              <Icon aria-hidden strokeWidth={1.5} />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="app-region-no-drag relative z-1 min-w-0" ref={setToolbar} />
      </header>
      <MarketContent>
        <TabsContent value="plugins">
          <InstallPluginPage
            toolbar={tab === 'plugins' ? toolbar : null}
            isActive={isActive && tab === 'plugins'}
          />
        </TabsContent>
        <TabsContent value="skills">
          <SkillMarketplace
            toolbar={tab === 'skills' ? toolbar : null}
            isActive={isActive && tab === 'skills'}
          />
        </TabsContent>
        <TabsContent value="marketplaces">
          <MarketplaceListPage toolbar={tab === 'marketplaces' ? toolbar : null} />
        </TabsContent>
      </MarketContent>
    </Tabs>
  )
}

function MarketContent({
  children,
  isDetail = false,
}: {
  children: ReactNode
  isDetail?: boolean
}) {
  return (
    <TransientScrollArea className="min-h-0 flex-1">
      <div className={`px-6 pb-12 ${isDetail ? 'pt-12' : 'pt-17'}`}>
        <div className={APP_CONTENT_CONTAINER_CLASS}>{children}</div>
      </div>
    </TransientScrollArea>
  )
}
