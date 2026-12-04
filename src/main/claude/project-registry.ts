import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import type { ProjectIcon, ProjectIconColor, ProjectIconName } from '@/shared/rpc'

import { clothoDir } from '../app-data'
import { getLogger } from '../logging/runtime'

export type RegisteredProject = {
  id: string
  path: string
  name?: string
  icon?: ProjectIcon
  additional_directories?: string[]
  created_at: number
  updated_at?: number
  last_opened_at?: number
  default_provider_id?: string
  default_model_id?: string
}

const registryQueues = new Map<string, Promise<void>>()
const logger = getLogger('projects')

const MAX_CUSTOM_ICON_DATA_URL_LENGTH = 100_000
const CUSTOM_ICON_PATTERN = /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/
/** One emoji cluster: pictographics joined by ZWJ, plus flags, keycaps and skin-tone modifiers. */
const EMOJI_ICON_PATTERN =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[#*0-9]\uFE0F?\u20E3|\u200D|\uFE0F)+$/u
const MAX_EMOJI_ICON_LENGTH = 32
/** Preset icons can no longer be picked but stay valid for projects saved by older builds. */
const PROJECT_ICON_NAMES = new Set<ProjectIconName>([
  'book-open',
  'briefcase',
  'chart',
  'code-xml',
  'flask-conical',
  'folder',
  'folder-code',
  'folder-kanban',
  'globe',
  'graduation-cap',
  'heart',
  'music',
  'palette',
  'paw-print',
  'pen-tool',
  'pencil',
  'terminal',
  'wrench',
])
const PROJECT_ICON_COLORS = new Set<ProjectIconColor>([
  'neutral',
  'red',
  'orange',
  'amber',
  'green',
  'blue',
  'violet',
  'pink',
])
/** Unrecognizable icon shapes are dropped rather than rejecting the whole entry. */
function withLoadedIcon(project: RegisteredProject): RegisteredProject {
  return {
    ...project,
    icon: project.icon && isProjectIcon(project.icon) ? project.icon : undefined,
  }
}

function isProjectIcon(value: unknown): value is ProjectIcon {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  if (candidate.type === 'preset') {
    return (
      typeof candidate.name === 'string' &&
      PROJECT_ICON_NAMES.has(candidate.name as ProjectIconName) &&
      typeof candidate.color === 'string' &&
      PROJECT_ICON_COLORS.has(candidate.color as ProjectIconColor)
    )
  }
  if (candidate.type === 'emoji') {
    const char = candidate.char
    return (
      typeof char === 'string' &&
      char.length <= MAX_EMOJI_ICON_LENGTH &&
      EMOJI_ICON_PATTERN.test(char)
    )
  }
  return (
    candidate.type === 'custom' &&
    typeof candidate.dataUrl === 'string' &&
    candidate.dataUrl.length <= MAX_CUSTOM_ICON_DATA_URL_LENGTH &&
    CUSTOM_ICON_PATTERN.test(candidate.dataUrl)
  )
}

/** Runtime contracts retain seconds; persisted project data uses camelCase and milliseconds. */
function projectOf(value: unknown): RegisteredProject | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const candidate = value as Record<string, unknown>
  const createdAt = candidate.createdAt
  const updatedAt = candidate.updatedAt
  const lastOpenedAt = candidate.lastOpenedAt
  const directories = candidate.additionalDirectories
  const provider = candidate.defaultProviderId
  const model = candidate.defaultModelId
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.path !== 'string' ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt) ||
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt) ||
    !(candidate.name === undefined || typeof candidate.name === 'string') ||
    !(
      candidate.icon === undefined ||
      (candidate.icon !== null && typeof candidate.icon === 'object')
    ) ||
    !(
      directories === undefined ||
      (Array.isArray(directories) && directories.every((item) => typeof item === 'string'))
    ) ||
    !(
      lastOpenedAt === undefined ||
      (typeof lastOpenedAt === 'number' && Number.isFinite(lastOpenedAt))
    ) ||
    !(provider === undefined || typeof provider === 'string') ||
    !(model === undefined || typeof model === 'string')
  )
    return undefined
  return withLoadedIcon({
    id: candidate.id,
    path: path.resolve(candidate.path),
    created_at: createdAt / 1000,
    updated_at: updatedAt / 1000,
    ...(candidate.name !== undefined && { name: candidate.name }),
    ...(candidate.icon !== undefined && { icon: candidate.icon as ProjectIcon }),
    ...(directories !== undefined && { additional_directories: directories as string[] }),
    ...(lastOpenedAt !== undefined && { last_opened_at: (lastOpenedAt as number) / 1000 }),
    ...(provider !== undefined && { default_provider_id: provider as string }),
    ...(model !== undefined && { default_model_id: model as string }),
  })
}

function loadedProjects(parsed: unknown, strict = true): RegisteredProject[] {
  if (!Array.isArray(parsed)) throw new Error('Unable to read the project data file')
  const projects = parsed.map(projectOf)
  if (strict && projects.some((project) => !project))
    throw new Error('Unable to read the project data file')
  return projects.filter((project): project is RegisteredProject => project !== undefined)
}

function projectToFile(project: RegisteredProject) {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    icon: project.icon,
    additionalDirectories: project.additional_directories,
    createdAt: Math.round(project.created_at * 1000),
    updatedAt: Math.round((project.updated_at ?? project.created_at) * 1000),
    lastOpenedAt:
      project.last_opened_at === undefined ? undefined : Math.round(project.last_opened_at * 1000),
    defaultProviderId: project.default_provider_id,
    defaultModelId: project.default_model_id,
  }
}

export async function readRegisteredProjectsStrict(filePath: string): Promise<RegisteredProject[]> {
  let content: string
  try {
    content = await fs.readFile(filePath, 'utf8')
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error('Unable to read the project data file', { cause: caught })
  }
  try {
    return loadedProjects(JSON.parse(content))
  } catch (caught) {
    throw new Error('Unable to read the project data file', { cause: caught })
  }
}

export async function readRegisteredProjects(
  filePath = path.join(clothoDir(), 'projects.json'),
): Promise<RegisteredProject[]> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'))
    if (!Array.isArray(parsed)) throw new Error('Unable to read the project data file')
    return loadedProjects(parsed, false)
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === 'ENOENT') return []
    logger.warning('projects.read_failed', 'Failed to read the Clotho projects file', {
      errorName: caught instanceof Error ? caught.name : 'Error',
      filePath,
    })
    return []
  }
}

export async function writeRegisteredProjects(
  projects: RegisteredProject[],
  filePath = path.join(clothoDir(), 'projects.json'),
) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    const stored = projects.map(projectToFile)
    await fs.writeFile(temporaryPath, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
    await fs.rename(temporaryPath, filePath)
  } finally {
    await fs.unlink(temporaryPath).catch(() => {})
  }
}

export function updateRegisteredProjects<T>(
  filePath: string,
  update: (projects: RegisteredProject[]) => Promise<T> | T,
): Promise<T> {
  const previous = registryQueues.get(filePath) ?? Promise.resolve()
  const result = previous
    .catch(() => {})
    .then(async () => {
      const projects = await readRegisteredProjectsStrict(filePath)
      const value = await update(projects)
      await writeRegisteredProjects(projects, filePath)
      return value
    })
  const queued = result.then(
    () => undefined,
    () => undefined,
  )
  registryQueues.set(filePath, queued)
  void queued.finally(() => {
    if (registryQueues.get(filePath) === queued) registryQueues.delete(filePath)
  })
  return result
}

export function validateProjectIcon(icon: ProjectIcon | undefined | null) {
  if (!icon) return
  if (icon.type === 'custom' && icon.dataUrl.length > MAX_CUSTOM_ICON_DATA_URL_LENGTH) {
    throw new Error('Project icon data is too large')
  }
  if (!isProjectIcon(icon)) throw new Error('Invalid project icon')
}
