// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createProject,
  ensureWorkProject,
  listClaudeProjects,
  projectPathForId,
  readRegisteredProjects,
  readRegisteredProjectsStrict,
  registerProjectPath,
  removeProject,
  setProjectDefaultModel,
  setProjectLastOpened,
  updateProject,
  writeRegisteredProjects,
} from './projects'

const sdk = vi.hoisted(() => ({ listSessions: vi.fn() }))
vi.mock('@anthropic-ai/claude-agent-sdk', () => sdk)

let directory: string
let filePath: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'clotho-projects-'))
  filePath = path.join(directory, 'projects.json')
  sdk.listSessions.mockReset().mockRejectedValue(new Error('SDK discovery is forbidden'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function folder(name: string) {
  const projectPath = path.join(directory, name)
  await mkdir(projectPath)
  return projectPath
}

describe('local project registry', () => {
  it('keeps registered identities and unavailable directories without SDK discovery', async () => {
    const existing = await folder('existing')
    const missing = path.join(directory, 'missing')
    const notDirectory = path.join(directory, 'file')
    await writeFile(notDirectory, 'source contents')
    await writeRegisteredProjects(
      [
        { id: 'legacy-existing', path: existing, created_at: 10 },
        { id: 'legacy-missing', path: missing, created_at: 11 },
        { id: 'legacy-file', path: notDirectory, created_at: 12 },
      ],
      filePath,
    )

    const projects = await listClaudeProjects(filePath)
    expect(projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'legacy-existing',
          workspace_id: 'legacy-existing',
          path: existing,
        }),
        expect.objectContaining({ id: 'legacy-missing', path: missing }),
        expect.objectContaining({ id: 'legacy-file', path: notDirectory }),
      ]),
    )
    expect(projects).toHaveLength(3)
    expect(sdk.listSessions).not.toHaveBeenCalled()
  })

  it('preserves an explicitly registered worktree instead of collapsing it to its repository', async () => {
    const repository = await folder('repository')
    const worktree = await folder('worktree')
    const gitPath = path.join(repository, '.git/worktrees/feature')
    await mkdir(gitPath, { recursive: true })
    await writeFile(path.join(worktree, '.git'), `gitdir: ${gitPath}\n`)
    await writeFile(path.join(gitPath, 'commondir'), '../..\n')

    const project = await registerProjectPath(worktree, filePath)
    expect(project.path).toBe(worktree)
    expect(project.workspace_id).toBe(project.id)
    expect((await listClaudeProjects(filePath))[0].path).toBe(worktree)
  })

  it('uses a stable UUID when changing the main directory and workspace type', async () => {
    const original = await folder('original')
    const moved = await folder('moved')
    const extra = await folder('extra')
    const created = await createProject({ path: original, name: 'Application' }, filePath)
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/)

    const updated = await updateProject(
      {
        projectId: created.id,
        path: moved,
        name: 'Application moved',
        additionalDirectories: [extra],
      },
      filePath,
    )
    expect(updated).toMatchObject({ id: created.id, workspace_id: created.id, path: moved })
    expect(updated.additional_directories).toEqual([extra])
    const plain = await updateProject(
      {
        projectId: created.id,
        path: moved,
        name: updated.name!,
        additionalDirectories: [],
      },
      filePath,
    )
    expect(plain.id).toBe(created.id)
    expect(plain.additional_directories).toBeUndefined()
    expect(await projectPathForId(created.id, filePath)).toBe(moved)
  })

  it('allows metadata edits when the saved directory no longer exists', async () => {
    const missing = path.join(directory, 'missing')
    await writeRegisteredProjects([{ id: 'project-1', path: missing, created_at: 10 }], filePath)
    const project = await updateProject(
      { projectId: 'project-1', path: missing, name: 'Moved project' },
      filePath,
    )
    expect(project).toMatchObject({ id: 'project-1', path: missing, name: 'Moved project' })
    await expect(
      updateProject(
        {
          projectId: 'project-1',
          path: path.join(directory, 'also-missing'),
          name: 'Moved project',
        },
        filePath,
      ),
    ).rejects.toThrow('Project path does not exist')
  })

  it('rejects conflicts when changing directories or adding and clearing extra directories', async () => {
    const projectPath = await folder('project')
    const extra = await folder('extra')
    const elsewhere = await folder('elsewhere')
    const plain = await createProject({ path: projectPath, name: 'Plain' }, filePath)
    const workspace = await createProject(
      { path: projectPath, name: 'Workspace', additionalDirectories: [extra] },
      filePath,
    )
    const other = await createProject({ path: elsewhere, name: 'Other' }, filePath)
    expect(plain.id).not.toBe(workspace.id)
    await expect(
      updateProject(
        { projectId: plain.id, name: 'Plain', additionalDirectories: [extra] },
        filePath,
      ),
    ).rejects.toThrow('该文件夹已存在相同类型的项目')
    await expect(
      updateProject(
        { projectId: workspace.id, name: 'Workspace', additionalDirectories: [] },
        filePath,
      ),
    ).rejects.toThrow('该文件夹已存在相同类型的项目')
    await expect(
      updateProject({ projectId: other.id, path: projectPath, name: 'Other' }, filePath),
    ).rejects.toThrow('该文件夹已存在相同类型的项目')
    await expect(createProject({ path: projectPath, name: 'Duplicate' }, filePath)).rejects.toThrow(
      '该文件夹已存在相同类型的项目',
    )
  })

  it('normalizes extra directories without including the main directory or missing paths', async () => {
    const projectPath = await folder('project')
    const extra = await folder('extra')
    const created = await createProject(
      {
        path: projectPath,
        name: 'Project',
        additionalDirectories: [
          extra,
          path.join(extra, '..', 'extra'),
          projectPath,
          path.join(directory, 'missing'),
        ],
      },
      filePath,
    )
    expect(created.additional_directories).toEqual([extra])
  })

  it('deletes the local entry permanently and generates a new identity when the folder is added again', async () => {
    const projectPath = await folder('project')
    const codePath = path.join(projectPath, 'code.ts')
    await writeFile(codePath, 'const original = true')
    const created = await createProject({ path: projectPath, name: 'Project' }, filePath)
    await removeProject({ projectId: created.id }, filePath)
    expect(await readRegisteredProjects(filePath)).toEqual([])
    expect(await readFile(codePath, 'utf8')).toBe('const original = true')
    await expect(projectPathForId(created.id, filePath)).rejects.toThrow('Unknown project')
    const replacement = await registerProjectPath(projectPath, filePath)
    expect(replacement.id).not.toBe(created.id)
    expect(sdk.listSessions).not.toHaveBeenCalled()
  })

  it('does not auto-register missing projects from reads or updates', async () => {
    await expect(
      updateProject({ projectId: 'unknown', name: 'Unknown' }, filePath),
    ).rejects.toThrow('Project to edit was not found')
    await expect(
      setProjectDefaultModel(
        { projectId: 'unknown', providerId: 'provider', modelId: 'model' },
        filePath,
      ),
    ).rejects.toThrow('Unknown project')
    await setProjectLastOpened({ projectId: 'unknown' }, filePath)
    await expect(projectPathForId('unknown', filePath)).rejects.toThrow('Unknown project')
    expect(await readRegisteredProjects(filePath)).toEqual([])
    expect(sdk.listSessions).not.toHaveBeenCalled()
  })

  it('serializes metadata and default-model updates without losing either write', async () => {
    const projectPath = await folder('project')
    const project = await createProject({ path: projectPath, name: 'Original' }, filePath)
    await Promise.all([
      updateProject(
        { projectId: project.id, name: 'Updated', icon: { type: 'emoji', char: '🚀' } },
        filePath,
      ),
      setProjectDefaultModel(
        { projectId: project.id, providerId: 'provider', modelId: 'model' },
        filePath,
      ),
    ])
    expect(await readRegisteredProjects(filePath)).toEqual([
      expect.objectContaining({
        id: project.id,
        name: 'Updated',
        icon: { type: 'emoji', char: '🚀' },
        default_provider_id: 'provider',
        default_model_id: 'model',
      }),
    ])
  })

  it('refuses to overwrite malformed project data', async () => {
    const malformed = '[{"id":"broken"}]'
    await writeFile(filePath, malformed)
    await expect(removeProject({ projectId: 'broken' }, filePath)).rejects.toThrow(
      'Unable to read the project data file',
    )
    expect(await readFile(filePath, 'utf8')).toBe(malformed)
    await expect(readRegisteredProjectsStrict(filePath)).rejects.toThrow(
      'Unable to read the project data file',
    )
  })

  it('rejects invalid names and oversized icons while retaining supported legacy icons', async () => {
    const projectPath = await folder('project')
    await expect(createProject({ path: projectPath, name: ' ' }, filePath)).rejects.toThrow(
      'Project name cannot be empty',
    )
    await expect(
      createProject({ path: projectPath, name: 'x'.repeat(51) }, filePath),
    ).rejects.toThrow('Project name cannot exceed 50 characters')
    await expect(
      createProject(
        {
          path: projectPath,
          name: 'Project',
          icon: { type: 'custom', dataUrl: 'x'.repeat(100001) },
        },
        filePath,
      ),
    ).rejects.toThrow('Project icon data is too large')
    await writeFile(
      filePath,
      JSON.stringify([
        {
          id: 'legacy-1',
          path: projectPath,
          createdAt: 10000,
          updatedAt: 10000,
          icon: { type: 'preset', name: 'folder', color: 'blue' },
        },
        {
          id: 'legacy-2',
          path: path.join(directory, 'other'),
          createdAt: 11000,
          updatedAt: 11000,
          icon: { type: 'glyph', name: 'unknown' },
        },
      ]),
    )
    expect(await readRegisteredProjects(filePath)).toEqual([
      expect.objectContaining({
        id: 'legacy-1',
        icon: { type: 'preset', name: 'folder', color: 'blue' },
      }),
      expect.objectContaining({ id: 'legacy-2', icon: undefined }),
    ])
  })
})

describe('work project', () => {
  it('persists its generated identity across initialization', async () => {
    const first = await ensureWorkProject(filePath)
    const second = await ensureWorkProject(filePath)
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(second.id).toBe(first.id)
    expect(second.is_home).toBe(true)
  })

  it('keeps the work identity when additional directories are edited', async () => {
    const work = await ensureWorkProject(filePath)
    const extra = await folder('extra')
    const updated = await updateProject(
      { projectId: work.id, name: 'work', additionalDirectories: [extra] },
      filePath,
    )
    expect(updated.is_home).toBe(true)
    expect((await ensureWorkProject(filePath)).id).toBe(work.id)
    expect(await listClaudeProjects(filePath)).toHaveLength(1)
  })

  it('reserves the home path and prevents changing the built-in work directory', async () => {
    const work = await ensureWorkProject(filePath)
    const other = await folder('other')
    await expect(createProject({ path: os.homedir(), name: 'Home' }, filePath)).rejects.toThrow(
      '用户主目录已保留为默认项目 work',
    )
    await expect(registerProjectPath(os.homedir(), filePath)).rejects.toThrow(
      '用户主目录已保留为默认项目 work',
    )
    await expect(
      updateProject({ projectId: work.id, path: other, name: 'work' }, filePath),
    ).rejects.toThrow('默认项目 work 的目录不可修改')
  })
})
