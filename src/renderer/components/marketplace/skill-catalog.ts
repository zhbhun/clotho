import type { SkillDirectoryEntry } from '@/shared/rpc'

import { CATALOG_CATEGORIES, type CatalogCategory } from './catalog-categories'
import type { CatalogSort } from './install-catalog'

export type SkillSection = {
  id: string
  category?: CatalogCategory
  entries: SkillDirectoryEntry[]
}

export function orderSkills(entries: SkillDirectoryEntry[], sort: CatalogSort = 'downloadsDesc') {
  return [...entries].sort((a, b) => {
    if (sort === 'downloadsAsc' || sort === 'downloadsDesc') {
      const difference = a.installs - b.installs
      if (difference) return sort === 'downloadsAsc' ? difference : -difference
    }
    const byName = a.name.localeCompare(b.name)
    return (sort === 'nameDesc' ? -byName : byName) || a.id.localeCompare(b.id)
  })
}

/** Search the curated directory without broadening results to excluded plugin skills. */
export function searchSkills(entries: SkillDirectoryEntry[], search: string) {
  const query = search.trim().toLowerCase()
  if (!query) return entries
  const exact: SkillDirectoryEntry[] = []
  const prefix: SkillDirectoryEntry[] = []
  const substring: SkillDirectoryEntry[] = []
  const other: SkillDirectoryEntry[] = []
  for (const entry of entries) {
    const name = entry.name.toLowerCase()
    if (name === query) exact.push(entry)
    else if (name.startsWith(query)) prefix.push(entry)
    else if (name.includes(query)) substring.push(entry)
    else if (
      entry.source.toLowerCase().includes(query) ||
      (entry.description ?? '').toLowerCase().includes(query)
    )
      other.push(entry)
  }
  prefix.sort((a, b) => a.name.length - b.name.length)
  return [...exact, ...prefix, ...substring, ...other]
}

export function skillSections(entries: SkillDirectoryEntry[]): SkillSection[] {
  const ordered = orderSkills(entries)
  if (!ordered.length) return []
  const groups = new Map<string, SkillDirectoryEntry[]>()
  for (const entry of ordered) {
    const category = (CATALOG_CATEGORIES as readonly string[]).includes(entry.category)
      ? entry.category
      : 'other'
    const group = groups.get(category) ?? []
    group.push(entry)
    groups.set(category, group)
  }
  return [
    { id: 'popular', entries: ordered.slice(0, 100) },
    ...CATALOG_CATEGORIES.flatMap((category) => {
      const group = groups.get(category)
      return group ? [{ id: `category:${category}`, category, entries: group }] : []
    }),
  ]
}
