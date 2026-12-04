// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import {
  readRegisteredProjects,
  readRegisteredProjectsStrict,
  writeRegisteredProjects,
} from './project-registry'
import { setProjectDefaultModel, setProjectLastOpened, updateProject } from './projects'

let directory: string
let filePath: string
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'clotho-project-schema-'))
  filePath = path.join(directory, 'projects.json')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { force: true, recursive: true })
})
const disk = async () => JSON.parse(await readFile(filePath, 'utf8'))

test('round trips canonical timestamps at millisecond precision and keeps all project metadata', async () => {
  const stored = {
    id: 'stable-project',
    path: path.join(directory, 'missing'),
    name: 'Offline project',
    createdAt: 1_790_000_000_123,
    updatedAt: 1_790_000_001_456,
    lastOpenedAt: 1_790_000_002_789,
    additionalDirectories: ['/additional'],
    icon: { type: 'emoji', char: '🚀' },
    defaultProviderId: 'provider',
    defaultModelId: 'model',
  }
  await writeFile(filePath, JSON.stringify([stored]))
  const runtime = await readRegisteredProjectsStrict(filePath)
  expect(runtime[0]).toMatchObject({
    id: stored.id,
    created_at: stored.createdAt / 1000,
    updated_at: stored.updatedAt / 1000,
    last_opened_at: stored.lastOpenedAt / 1000,
    additional_directories: ['/additional'],
  })
  await writeRegisteredProjects(runtime, filePath)
  expect(await disk()).toEqual([stored])
})

test('updates metadata and model timestamps while retaining the original creation time and stable ID', async () => {
  const projectPath = path.join(directory, 'project')
  await mkdir(projectPath)
  await writeFile(
    filePath,
    JSON.stringify([
      {
        id: 'stable-project',
        path: projectPath,
        name: 'Old name',
        createdAt: 1_790_000_000_123,
        updatedAt: 1_790_000_000_123,
      },
    ]),
  )
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_790_000_003_456)
  const updated = await updateProject({ projectId: 'stable-project', name: 'New name' }, filePath)
  expect(updated.updated_at).toBe(1_790_000_003.456)
  expect((await disk())[0]).toMatchObject({
    id: 'stable-project',
    createdAt: 1_790_000_000_123,
    updatedAt: 1_790_000_003_456,
  })
  clock.mockReturnValue(1_790_000_004_567)
  await setProjectDefaultModel(
    { projectId: 'stable-project', providerId: 'provider', modelId: 'model' },
    filePath,
  )
  expect((await disk())[0]).toMatchObject({
    defaultProviderId: 'provider',
    defaultModelId: 'model',
    updatedAt: 1_790_000_004_567,
  })
  clock.mockReturnValue(1_790_000_005_678)
  await setProjectLastOpened({ projectId: 'stable-project' }, filePath)
  expect((await disk())[0]).toMatchObject({
    lastOpenedAt: 1_790_000_005_678,
    updatedAt: 1_790_000_005_678,
  })
})

test('rejects obsolete and malformed records while a tolerant read keeps valid entries', async () => {
  await writeFile(
    filePath,
    JSON.stringify([
      { id: 'old-id', path: '/old', created_at: 10 },
      { id: 'new-id', path: '/new', createdAt: 20000, updatedAt: 21000 },
      { id: 'bad-id', path: '/bad', createdAt: 10000, additionalDirectories: [42] },
    ]),
  )
  await expect(readRegisteredProjectsStrict(filePath)).rejects.toThrow(
    'Unable to read the project data file',
  )
  expect(await readRegisteredProjects(filePath)).toEqual([
    expect.objectContaining({ id: 'new-id', created_at: 20, updated_at: 21 }),
  ])
})
