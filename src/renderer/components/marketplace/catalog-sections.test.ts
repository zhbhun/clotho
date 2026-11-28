import { describe, expect, it } from 'vitest'

import { catalogSections, mergePluginCatalog } from './catalog-sections'
import { type CatalogEntry, orderCatalog } from './install-catalog'

const DIRECTORY = 'anthropic-plugin-directory'

function entry(
  name: string,
  marketplaceName = DIRECTORY,
  installCount?: number,
  category?: string,
): CatalogEntry {
  return { pluginId: `${name}@${marketplaceName}`, name, marketplaceName, installCount, category }
}

function sections(directory: CatalogEntry[], local: CatalogEntry[]) {
  return catalogSections(orderCatalog(mergePluginCatalog(directory, local)))
}

describe('plugin catalog', () => {
  it('uses remote metadata, merges exact counts including zero, and preserves custom markets', () => {
    const remote = { ...entry('superpowers', DIRECTORY, undefined, 'productivity'), version: '2' }
    const merged = mergePluginCatalog(
      [remote],
      [
        { ...entry('superpowers', DIRECTORY, 0), version: '1' },
        entry('single-skill', DIRECTORY, 10000),
        entry('superpowers', 'personal', 9000),
      ],
    )
    expect(merged).toEqual([{ ...remote, installCount: 0 }, entry('superpowers', 'personal', 9000)])
  })

  it('shows remote-only entries without requiring them to appear in the local CLI catalog', () => {
    const groups = sections([entry('new-plugin', DIRECTORY, undefined, 'security')], [])
    expect(groups.map((group) => group.id)).toEqual(['category:security'])
    expect(groups[0].entries[0].pluginId).toBe(`new-plugin@${DIRECTORY}`)
  })

  it('ranks runtime counts, caps Popular at 100, and omits unknown counts', () => {
    const directory = Array.from({ length: 112 }, (_, index) =>
      entry(`plugin-${index}`, DIRECTORY, undefined, 'utilities'),
    )
    const local = directory.map((plugin, index) => ({
      ...plugin,
      installCount: index === 111 ? undefined : index,
    }))
    const popular = sections(directory, local).find((section) => section.kind === 'popular')!
    expect(popular.previewLimit).toBe(10)
    expect(popular.entries).toHaveLength(100)
    expect(popular.entries[0].name).toBe('plugin-110')
    expect(popular.entries.some((plugin) => plugin.name === 'plugin-111')).toBe(false)
  })

  it('uses downloaded categories and keeps custom market identities separate from category names', () => {
    const groups = sections(
      [entry('superpowers', DIRECTORY, undefined, 'productivity')],
      [entry('only-skill', 'productivity'), entry('only-mcp', 'popular')],
    )
    expect(groups.map((group) => group.id)).toEqual([
      'category:productivity',
      'marketplace:popular',
      'marketplace:productivity',
    ])
  })

  it('preserves source-verified alias ranking without guessing from names or recommending excluded plugins', () => {
    const directory = [entry('superpowers', DIRECTORY, undefined, 'developer-tools')]
    const local = [
      entry('superpowers', 'claude-plugins-official', 2000),
      entry('superpowers', 'unverified-same-name', 90000),
      entry('frontend-design', 'claude-plugins-official', 100000),
    ]
    const groups = sections(directory, local)
    const popular = groups.find((section) => section.kind === 'popular')!
    expect(popular.entries.map((plugin) => plugin.pluginId)).toEqual([
      'superpowers@claude-plugins-official',
    ])
    const category = groups.find((section) => section.id === 'category:developer-tools')!
    expect(category.entries).toMatchObject([
      { pluginId: `superpowers@${DIRECTORY}`, installCount: 2000 },
    ])
    expect(directory[0].installCount).toBeUndefined()
    expect(
      groups.find((section) => section.id === 'marketplace:claude-plugins-official')!.entries,
    ).toHaveLength(2)
  })

  it('ranks categories by alias counts while preferring direct counts and respecting zero', () => {
    const directory = ['superpowers', 'feature-dev', 'vercel', 'supabase'].map((name) =>
      entry(name, DIRECTORY, undefined, 'developer-tools'),
    )
    const local = [
      entry('superpowers', DIRECTORY, 50),
      entry('superpowers', 'claude-plugins-official', 10000),
      entry('feature-dev', 'claude-plugins-official', 0),
      entry('vercel', 'claude-plugins-official', -1),
      entry('supabase', 'unverified-same-name', 90000),
    ]
    const category = sections(directory, local).find(
      (section) => section.id === 'category:developer-tools',
    )!
    expect(category.entries.map((plugin) => [plugin.name, plugin.installCount])).toEqual([
      ['superpowers', 50],
      ['feature-dev', 0],
      ['supabase', undefined],
      ['vercel', undefined],
    ])
  })

  it('keeps other and unrecognized remote categories visible', () => {
    const groups = sections(
      [
        entry('uncategorized', DIRECTORY, undefined, 'other'),
        entry('new', DIRECTORY, undefined, 'new'),
      ],
      [],
    )
    expect(groups.map((group) => group.id)).toEqual(['category:other'])
    expect(groups[0].entries).toHaveLength(2)
  })
})
