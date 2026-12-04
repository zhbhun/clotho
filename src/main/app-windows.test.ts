// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import type { WorkbenchWindowUiState } from '@/shared/rpc'

import { createAppWindows } from './app-windows'
import { DEFAULT_APP_PREFERENCES } from './claude/settings'
import { createStorageStore } from './storage'
import { sanitizeProjectStates, sanitizeWindowsState, windowUiStateOf } from './window-state'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  Menu: {},
  screen: {},
  dialog: {},
  nativeTheme: {},
}))

const frame = { x: 10, y: 20, width: 800, height: 600 }
const staleUi: WorkbenchWindowUiState = {
  currentWorkspaceKey: 'project:p',
  sessionTabsByWorkspace: {
    'project:p': ['p1'],
    claude: ['p2', 'home'],
    'project:q': ['p1', 'q1'],
  },
  activeSessionByWorkspace: { 'project:p': 'p1', claude: 'p2', 'project:q': 'q1' },
}

function setup() {
  const stateStore = createStorageStore(
    {
      windowsState: {
        lastActiveWindow: 'project-window',
        openedWindows: [
          { id: 'project-window', kind: 'project', projectId: 'p' },
          { id: 'free-window', kind: 'free', ui: { frame, isMaximized: false, ...staleUi } },
        ],
      },
      projectState: {
        p: { ui: { frame, isMaximized: false, sessionIds: ['p1', 'p2'], activeSessionId: 'p2' } },
        q: { ui: { frame, isMaximized: true, sessionIds: ['p1', 'q1'], activeSessionId: 'p1' } },
      },
      unrelated: 'keep',
    },
    async () => {},
  )
  const windows = createAppWindows({
    preloadPath: '/preload.js',
    appearance: DEFAULT_APP_PREFERENCES.appearance,
    target: { kind: 'dev-server', url: 'http://localhost' },
    stateStore,
    contextMenuLabels: () => ({
      copy: 'Copy',
      cut: 'Cut',
      paste: 'Paste',
      redo: 'Redo',
      selectAll: 'All',
      undo: 'Undo',
    }),
  })
  return { windows, stateStore }
}

describe('project window removal', () => {
  it('cleans all persisted references and keeps unrelated window state', async () => {
    const { windows, stateStore } = setup()
    await windows.forgetProjectState('p', ['p1', 'p2'])
    const storage = stateStore.get()
    const persisted = sanitizeWindowsState(storage.windowsState)
    expect(persisted?.openedWindows.map((window) => window.id)).toEqual(['free-window'])
    expect(persisted?.lastActiveWindow).toBeUndefined()
    expect(windowUiStateOf(persisted, 'free-window')).toEqual({
      currentWorkspaceKey: 'claude',
      sessionTabsByWorkspace: { claude: ['home'], 'project:q': ['q1'] },
      activeSessionByWorkspace: { claude: 'home', 'project:q': 'q1' },
    })
    expect(sanitizeProjectStates(storage.projectState)).toEqual({
      q: { ui: { frame, isMaximized: true, sessionIds: ['q1'], activeSessionId: 'q1' } },
    })
    expect(storage.unrelated).toBe('keep')
  })

  it('filters queued and late UI writes so deleted project data cannot reappear', async () => {
    const { windows, stateStore } = setup()
    const pending = windows.persistWindowUi('free-window', staleUi)
    await windows.forgetProjectState('p', ['p1', 'p2'])
    await pending
    await windows.persistWindowUi('free-window', staleUi)
    await windows.persistProjectUi('p', { sessionIds: ['p1'], activeSessionId: 'p1' })
    await windows.persistProjectUi('q', { sessionIds: ['q1', 'p2'], activeSessionId: 'p2' })
    windows.closeProjectWindow('p')
    await stateStore.flush()

    const storage = stateStore.get()
    expect(sanitizeProjectStates(storage.projectState)).toEqual({
      q: { ui: { frame, isMaximized: true, sessionIds: ['q1'], activeSessionId: 'q1' } },
    })
    expect(windowUiStateOf(sanitizeWindowsState(storage.windowsState), 'free-window')).toEqual({
      currentWorkspaceKey: 'claude',
      sessionTabsByWorkspace: { claude: ['home'], 'project:q': ['q1'] },
      activeSessionByWorkspace: { claude: 'home', 'project:q': 'q1' },
    })
  })
})
