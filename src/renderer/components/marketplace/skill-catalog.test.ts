import { describe, expect, it } from 'vitest'

import type { SkillDirectoryEntry } from '@/shared/rpc'

import { orderSkills, searchSkills, skillSections } from './skill-catalog'

const entries: SkillDirectoryEntry[] = Array.from({ length: 120 }, (_, index) => ({
  id: `acme/tools/skill-${index}`,
  name: `skill-${index}`,
  source: 'acme/tools',
  installs: 10000 + index,
  category: index < 60 ? 'developer-tools' : 'utilities',
}))

describe('skill catalog', () => {
  it('ranks the top 100 by numeric installs and keeps all skills in their category', () => {
    const sections = skillSections(entries)
    expect(sections.map((section) => section.id)).toEqual([
      'popular',
      'category:developer-tools',
      'category:utilities',
    ])
    expect(sections[0].entries).toHaveLength(100)
    expect(sections[0].entries[0].name).toBe('skill-119')
    expect(sections.slice(1).flatMap((section) => section.entries)).toHaveLength(120)
    expect(entries[0].name).toBe('skill-0')
  })
  it('uses Other for unknown categories without dropping skills', () => {
    expect(skillSections([{ ...entries[0], category: 'new-category' }])[1]).toMatchObject({
      id: 'category:other',
    })
    expect(skillSections([])).toEqual([])
  })
  it('searches names, sources and descriptions with exact matches first', () => {
    const rows = [
      { ...entries[0], name: 'reviewing' },
      { ...entries[1], name: 'review' },
      { ...entries[2], source: 'review/tools' },
      { ...entries[3], description: 'Review pull requests' },
      entries[4],
    ]
    expect(searchSkills(rows, ' REVIEW ').map((row) => row.id)).toEqual([
      rows[1].id,
      rows[0].id,
      rows[2].id,
      rows[3].id,
    ])
    expect(searchSkills(rows, 'absent')).toEqual([])
    expect(orderSkills(entries, 'downloadsAsc')[0].installs).toBe(10000)
    expect(orderSkills(rows, 'nameAsc')[0].name).toBe('review')
  })
})
