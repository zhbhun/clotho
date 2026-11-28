export const CATALOG_CATEGORIES = [
  'app-plugins',
  'developer-tools',
  'utilities',
  'productivity',
  'creativity',
  'data-analytics',
  'security',
  'finance',
  'business',
  'education',
  'research',
  'healthcare',
  'travel',
  'other',
] as const

export type CatalogCategory = (typeof CATALOG_CATEGORIES)[number]
