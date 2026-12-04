import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type {
  ClaudeCreateProjectParams,
  ClaudeProject,
  ClaudeUpdateProjectParams,
} from '@/shared/rpc'

import { clothoDir } from '../app-data'
import {
  type RegisteredProject,
  readRegisteredProjects,
  readRegisteredProjectsStrict,
  updateRegisteredProjects,
  validateProjectIcon,
} from './project-registry'

export {
  type RegisteredProject,
  readRegisteredProjects,
  readRegisteredProjectsStrict,
  writeRegisteredProjects,
} from './project-registry'

const WORK_PROJECT_NAME = 'work'

export function projectsJsonPath() {
  return path.join(clothoDir(), 'projects.json')
}

function secondsNow() {
  return Date.now() / 1000
}

function isSameProjectPath(left: string, right: string) {
  return path.resolve(left) === path.resolve(right)
}

export function isWorkspaceEntry(project: Pick<RegisteredProject, 'additional_directories'>) {
  return Boolean(project.additional_directories?.length)
}

function homeProject(projects: RegisteredProject[]) {
  const candidates = projects.filter((project) => isSameProjectPath(project.path, os.homedir()))
  return candidates.find((project) => !isWorkspaceEntry(project)) ?? candidates[0]
}

function projectFromRegistered(project: RegisteredProject, isHome = false): ClaudeProject {
  return {
    id: project.id,
    workspace_id: project.id,
    path: path.resolve(project.path),
    sessions: [],
    created_at: project.created_at,
    updated_at: project.updated_at ?? project.created_at,
    ...(project.name !== undefined && { name: project.name }),
    ...(project.icon !== undefined && { icon: project.icon }),
    ...(project.additional_directories?.length && {
      additional_directories: project.additional_directories,
    }),
    ...(project.last_opened_at !== undefined && { last_opened_at: project.last_opened_at }),
    ...(project.default_provider_id !== undefined && {
      default_provider_id: project.default_provider_id,
    }),
    ...(project.default_model_id !== undefined && { default_model_id: project.default_model_id }),
    ...(isHome && {
      is_home: true,
      icon: project.icon ?? { type: 'preset', name: 'folder-kanban', color: 'neutral' },
    }),
  }
}

function projectName(project: ClaudeProject) {
  return project.name?.trim() || path.basename(project.path) || project.path
}

export async function listClaudeProjects(filePath = projectsJsonPath()) {
  const projects = await readRegisteredProjectsStrict(filePath)
  const homeId = homeProject(projects)?.id
  return projects
    .map((project) => projectFromRegistered(project, project.id === homeId))
    .sort(
      (left, right) =>
        projectName(left).localeCompare(projectName(right), undefined, { sensitivity: 'base' }) ||
        left.path.localeCompare(right.path),
    )
}

/** The built-in work project has a persistent identity independent of its directory. */
export async function ensureWorkProject(filePath = projectsJsonPath()) {
  const homePath = path.resolve(os.homedir())
  return updateRegisteredProjects(filePath, (projects) => {
    let project = homeProject(projects)
    if (!project) {
      project = {
        id: randomUUID(),
        path: homePath,
        name: WORK_PROJECT_NAME,
        created_at: secondsNow(),
        updated_at: secondsNow(),
      }
      projects.push(project)
    }
    if (!project.name) project.updated_at = secondsNow()
    if (!project.name) project.name = WORK_PROJECT_NAME
    return projectFromRegistered(project, true)
  })
}

function validateProjectName(name: string) {
  const normalized = name.trim()
  if (!normalized) throw new Error('Project name cannot be empty')
  if (normalized.length > 50) throw new Error('Project name cannot exceed 50 characters')
  return normalized
}

async function normalizeExistingDirectory(projectPath: string) {
  const candidate = projectPath.trim()
  if (!candidate) throw new Error('Select a project folder')
  const normalizedPath = path.resolve(candidate)
  let stats
  try {
    stats = await fs.stat(normalizedPath)
  } catch (caught) {
    throw new Error('Project path does not exist', { cause: caught })
  }
  if (!stats.isDirectory()) throw new Error('Project path must be a directory')
  return normalizedPath
}

async function normalizeAdditionalDirectories(
  directories: string[] | undefined,
  projectPath: string,
) {
  const seen = new Set([path.resolve(projectPath)])
  const normalized: string[] = []
  for (const directory of directories ?? []) {
    if (!directory.trim()) continue
    const candidate = path.resolve(directory.trim())
    if (seen.has(candidate)) continue
    try {
      if (!(await fs.stat(candidate)).isDirectory()) continue
    } catch {
      continue
    }
    seen.add(candidate)
    normalized.push(candidate)
  }
  return normalized.length ? normalized : undefined
}

function assertNotHomeProjectPath(projectPath: string) {
  if (isSameProjectPath(projectPath, os.homedir())) {
    throw new Error('用户主目录已保留为默认项目 work')
  }
}

function assertUniqueProject(projects: RegisteredProject[], project: RegisteredProject) {
  if (
    projects.some(
      (candidate) =>
        candidate.id !== project.id &&
        isSameProjectPath(candidate.path, project.path) &&
        isWorkspaceEntry(candidate) === isWorkspaceEntry(project),
    )
  )
    throw new Error('该文件夹已存在相同类型的项目')
}

export async function registerProjectPath(projectPath: string, filePath = projectsJsonPath()) {
  const normalizedPath = await normalizeExistingDirectory(projectPath)
  assertNotHomeProjectPath(normalizedPath)
  return updateRegisteredProjects(filePath, (projects) => {
    const existing = projects.find(
      (candidate) =>
        isSameProjectPath(candidate.path, normalizedPath) && !isWorkspaceEntry(candidate),
    )
    if (existing) {
      existing.last_opened_at = secondsNow()
      existing.updated_at = secondsNow()
      return projectFromRegistered(existing)
    }
    const project = {
      id: randomUUID(),
      path: normalizedPath,
      created_at: secondsNow(),
      updated_at: secondsNow(),
      last_opened_at: secondsNow(),
    }
    projects.push(project)
    return projectFromRegistered(project)
  })
}

export async function createProject(
  params: ClaudeCreateProjectParams,
  filePath = projectsJsonPath(),
) {
  const name = validateProjectName(params.name)
  validateProjectIcon(params.icon)
  const projectPath = await normalizeExistingDirectory(params.path)
  assertNotHomeProjectPath(projectPath)
  const additionalDirectories = await normalizeAdditionalDirectories(
    params.additionalDirectories,
    projectPath,
  )
  return updateRegisteredProjects(filePath, (projects) => {
    const project: RegisteredProject = {
      id: randomUUID(),
      path: projectPath,
      name,
      created_at: secondsNow(),
      updated_at: secondsNow(),
      last_opened_at: secondsNow(),
      ...(params.icon && { icon: params.icon }),
      ...(additionalDirectories && { additional_directories: additionalDirectories }),
    }
    assertUniqueProject(projects, project)
    projects.push(project)
    return projectFromRegistered(project)
  })
}

export async function updateProject(
  params: ClaudeUpdateProjectParams,
  filePath = projectsJsonPath(),
) {
  const name = validateProjectName(params.name)
  validateProjectIcon(params.icon)
  return updateRegisteredProjects(filePath, async (projects) => {
    const project = projects.find((candidate) => candidate.id === params.projectId)
    if (!project) throw new Error('Project to edit was not found')
    let nextPath = project.path
    if (params.path !== undefined) {
      if (!params.path.trim()) throw new Error('Select a project folder')
      if (!isSameProjectPath(params.path, project.path)) {
        if (isSameProjectPath(project.path, os.homedir())) {
          throw new Error('默认项目 work 的目录不可修改')
        }
        nextPath = await normalizeExistingDirectory(params.path)
        assertNotHomeProjectPath(nextPath)
      }
    }
    const additionalDirectories = await normalizeAdditionalDirectories(
      params.additionalDirectories,
      nextPath,
    )
    const updated: RegisteredProject = {
      ...project,
      path: nextPath,
      name,
      updated_at: secondsNow(),
    }
    if (params.icon) updated.icon = params.icon
    else delete updated.icon
    if (additionalDirectories) updated.additional_directories = additionalDirectories
    else delete updated.additional_directories
    assertUniqueProject(projects, updated)
    Object.assign(project, updated)
    if (!updated.icon) delete project.icon
    if (!updated.additional_directories) delete project.additional_directories
    return projectFromRegistered(project, project.id === homeProject(projects)?.id)
  })
}

export async function removeProject(
  { projectId }: { projectId: string },
  filePath = projectsJsonPath(),
) {
  await updateRegisteredProjects(filePath, (projects) => {
    const index = projects.findIndex((project) => project.id === projectId)
    if (index >= 0) projects.splice(index, 1)
  })
}

export async function setProjectLastOpened(
  { projectId }: { projectId: string },
  filePath = projectsJsonPath(),
) {
  await updateRegisteredProjects(filePath, (projects) => {
    const project = projects.find((candidate) => candidate.id === projectId)
    if (project) {
      project.last_opened_at = secondsNow()
      project.updated_at = secondsNow()
    }
  })
}

export async function setProjectDefaultModel(
  { projectId, providerId, modelId }: { projectId: string; providerId: string; modelId: string },
  filePath = projectsJsonPath(),
) {
  await updateRegisteredProjects(filePath, (projects) => {
    const project = projects.find((candidate) => candidate.id === projectId)
    if (!project) throw new Error('Unknown project')
    project.default_provider_id = providerId
    project.default_model_id = modelId
    project.updated_at = secondsNow()
  })
}

export async function projectPathForId(projectId: string, filePath = projectsJsonPath()) {
  const project = (await readRegisteredProjects(filePath)).find(
    (candidate) => candidate.id === projectId,
  )
  if (!project) throw new Error('Unknown project')
  return project.path
}

export async function addProjectFromFolder() {
  const { showFolderPicker } = await import('../dialogs')
  const selectedPath = await showFolderPicker({ startingFolder: os.homedir() })
  return selectedPath ? registerProjectPath(selectedPath) : null
}

export async function selectProjectFolder({ startingFolder }: { startingFolder?: string } = {}) {
  const { showFolderPicker } = await import('../dialogs')
  const selectedPath = await showFolderPicker({
    startingFolder: startingFolder?.trim() || os.homedir(),
  })
  return selectedPath ? path.resolve(selectedPath) : null
}

export async function selectFiles({
  allowsMultipleSelection = true,
  startingFolder,
}: {
  allowsMultipleSelection?: boolean
  startingFolder?: string
} = {}) {
  const { showFilesPicker } = await import('../dialogs')
  const selectedPaths = await showFilesPicker({
    allowsMultipleSelection,
    startingFolder: startingFolder?.trim() || os.homedir(),
  })
  return selectedPaths.filter(Boolean).map((selectedPath) => path.resolve(selectedPath))
}
