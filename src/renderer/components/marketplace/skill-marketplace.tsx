import { ArrowDownUp, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shadcn/button'
import { Input } from '@/shadcn/input'
import { Separator } from '@/shadcn/separator'
import type { MarketSkill } from '@/shared/rpc'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../dropdown-menu'
import { FailureEmpty } from '../failure-empty'
import { type CatalogSort, catalogSorts } from './install-catalog'
import { MarketplaceToolbar } from './marketplace-toolbar'
import { InstallPageSkeleton } from './plugin-skeletons'
import { useSettingsDetailStore } from './settings-detail-store'
import { type SkillSection, orderSkills, searchSkills, skillSections } from './skill-catalog'
import { refreshSkillCatalog, useSkillCatalogCache } from './skill-catalog-cache'
import { SkillGrid } from './skill-grid'
import { useSkillInstallation } from './use-skill-installation'

const PAGE_SIZE = 100

export function SkillMarketplace({
  toolbar,
  isActive = true,
}: { toolbar?: HTMLElement | null; isActive?: boolean } = {}) {
  const { t } = useTranslation()
  const view = useSettingsDetailStore((state) => state.view)
  const openDetail = useSettingsDetailStore((state) => state.openDetail)
  const openSub = useSettingsDetailStore((state) => state.openSub)
  const entries = useSkillCatalogCache((state) => state.entries)
  const loading = useSkillCatalogCache((state) => state.loading)
  const error = useSkillCatalogCache((state) => state.error)
  const sectionId =
    view.kind === 'detail' &&
    view.categoryId === 'agent-marketplace' &&
    view.page === 'skill-section'
      ? view.file
      : null
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<CatalogSort>('downloadsDesc')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const isGrouped = !sectionId && !search.trim()
  const sections = useMemo(() => skillSections(entries ?? []), [entries])
  const section = sections.find((item) => item.id === sectionId)
  const ordered = useMemo(
    () => orderSkills(sectionId ? (section?.entries ?? []) : (entries ?? []), sort),
    [entries, sectionId, section, sort],
  )
  const rows = useMemo(() => searchSkills(ordered, search), [ordered, search])
  const ranks = useMemo(() => {
    const popular = sections.find((item) => item.id === 'popular')
    return new Map(popular?.entries.map((entry, index) => [entry.id, index + 1]))
  }, [sections])
  const hasMore = !isGrouped && rows.length > limit
  const sectionTitle = (group: SkillSection) =>
    group.category
      ? t(`settings.agent.plugins.categories.${group.category}`)
      : t('settings.agent.plugins.popular')

  useEffect(() => {
    if (isActive) void refreshSkillCatalog()
  }, [isActive])
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!hasMore || !sentinel) return
    const observer = new IntersectionObserver((items) => {
      if (items.some((item) => item.isIntersecting)) setLimit((current) => current + PAGE_SIZE)
    })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore])

  const installation = useSkillInstallation(isActive)
  const gridActions = {
    ...installation,
    onOpen(directory: string, marketSkill?: MarketSkill) {
      if (sectionId)
        openSub(
          'agent-marketplace',
          'skill-detail',
          directory,
          marketSkill?.name ?? directory,
          marketSkill,
        )
      else
        openDetail(
          'agent-marketplace',
          directory,
          marketSkill?.name ?? directory,
          'skills',
          marketSkill,
        )
    },
  }

  return (
    <section className="flex flex-col gap-4" data-skill-marketplace>
      <MarketplaceToolbar target={toolbar}>
        <Input
          className="w-60 max-w-full in-[.window-titlebar]:h-7"
          type="search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setLimit(PAGE_SIZE)
          }}
          placeholder={t('settings.agent.skillMarket.search')}
        />
        {sectionId && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon-sm" />}
              aria-label={t('settings.agent.skillMarket.sort')}
              title={t('settings.agent.skillMarket.sort')}
            >
              <ArrowDownUp />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              <DropdownMenuRadioGroup
                value={sort}
                onValueChange={(value: CatalogSort) => {
                  setSort(value)
                  setLimit(PAGE_SIZE)
                }}
              >
                {catalogSorts.map((option) => (
                  <DropdownMenuRadioItem closeOnClick key={option} value={option}>
                    {t(`settings.agent.plugins.sortOptions.${option}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </MarketplaceToolbar>
      {section && (
        <h1 className="px-2 text-xl font-semibold tracking-tight">{sectionTitle(section)}</h1>
      )}
      {error && entries !== null && (
        <div className="flex items-center justify-center gap-2 text-sm text-foreground-subtle">
          {t('settings.agent.skillMarket.unavailable')}
          <Button variant="outline" size="sm" onClick={() => void refreshSkillCatalog()}>
            {t('settings.agent.skillMarket.retry')}
          </Button>
        </div>
      )}
      {entries === null && (loading || !error) ? (
        <InstallPageSkeleton />
      ) : entries === null ? (
        <FailureEmpty
          title={t('settings.agent.loadError')}
          description={t('settings.agent.skillMarket.unavailable')}
          actionLabel={t('settings.agent.skillMarket.retry')}
          onAction={() => void refreshSkillCatalog()}
        />
      ) : !rows.length ? (
        <div className="py-8 text-center text-sm text-foreground-subtle">
          {t('settings.agent.skillMarket.noResults')}
        </div>
      ) : isGrouped ? (
        <div className="flex flex-col gap-8">
          {sections.map((group) => (
            <section className="flex flex-col gap-2" data-skill-section={group.id} key={group.id}>
              <div className="flex flex-col gap-2">
                <div
                  className="flex w-fit cursor-pointer items-center gap-1 px-2"
                  onClick={() => {
                    setLimit(PAGE_SIZE)
                    openDetail('agent-marketplace', group.id, sectionTitle(group), 'skill-section')
                  }}
                >
                  <h2 className="text-lg font-semibold tracking-tight">{sectionTitle(group)}</h2>
                  <ChevronRight
                    aria-hidden
                    className="size-4 translate-y-px text-foreground-subtlest/60"
                  />
                </div>
                <Separator />
              </div>
              <SkillGrid
                rows={group.entries.slice(0, 10)}
                {...gridActions}
                ranks={group.id === 'popular' ? ranks : undefined}
                onOpen={(directory, marketSkill) => {
                  openDetail('agent-marketplace', group.id, sectionTitle(group), 'skill-section')
                  openSub(
                    'agent-marketplace',
                    'skill-detail',
                    directory,
                    marketSkill?.name ?? directory,
                    marketSkill,
                  )
                }}
              />
            </section>
          ))}
        </div>
      ) : (
        <SkillGrid
          rows={rows.slice(0, limit)}
          {...gridActions}
          ranks={sectionId === 'popular' ? ranks : undefined}
        />
      )}
      {hasMore && <div data-skill-sentinel ref={sentinelRef} />}
    </section>
  )
}
