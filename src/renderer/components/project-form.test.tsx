import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ClaudeProject } from '@/shared/rpc'

import { ProjectForm } from './project-form'

const toastMock = vi.hoisted(() => ({ add: vi.fn() }))
vi.mock('@/shadcn/toast', () => ({ toast: toastMock }))

const client = vi.hoisted(() => ({
  selectProjectFolder: vi.fn(),
  updateProject: vi.fn(),
  createProject: vi.fn(),
}))
vi.mock('../services/claude/claude', () => ({ claude: client }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./project-icon-picker', () => ({ IconPicker: () => null }))
vi.mock('./additional-directories-field', () => ({ AdditionalDirectoriesField: () => null }))
vi.mock('./project-path', () => ({
  ProjectPath: ({ path }: { path: string }) => <span>{path}</span>,
}))

const project: ClaudeProject = {
  id: 'stable-project',
  path: '/old/application',
  name: 'My Application',
  sessions: [],
  created_at: 10,
}

beforeEach(() => {
  vi.clearAllMocks()
  client.selectProjectFolder.mockResolvedValue('/new/application')
  client.updateProject.mockResolvedValue({ ...project, path: '/new/application' })
})

describe('project directory editing', () => {
  it('submits the new directory with the original identity and project name', async () => {
    const onSaved = vi.fn()
    render(<ProjectForm project={project} onSaved={onSaved} onCancel={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'project.selectFolder' }))
    await screen.findByText('/new/application')
    expect(screen.getByRole('textbox')).toHaveValue('My Application')
    expect(client.selectProjectFolder).toHaveBeenCalledWith({ startingFolder: '/old/application' })

    fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => {
      expect(client.updateProject).toHaveBeenCalledWith({
        projectId: 'stable-project',
        path: '/new/application',
        name: 'My Application',
        icon: null,
        additionalDirectories: [],
      })
    })
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'stable-project', path: '/new/application' }),
    )
    expect(client.createProject).not.toHaveBeenCalled()
  })

  it('shows why a directory change is blocked by a running session', async () => {
    client.updateProject.mockRejectedValueOnce(
      new Error('Wait for running sessions before changing the directory'),
    )
    render(<ProjectForm project={project} onSaved={vi.fn()} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'project.selectFolder' }))
    await screen.findByText('/new/application')
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
    await waitFor(() => {
      expect(toastMock.add).toHaveBeenCalledWith({
        title: 'project.error.save',
        description: 'Wait for running sessions before changing the directory',
        type: 'error',
      })
    })
  })
})
