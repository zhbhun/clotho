import path from 'node:path'

import { clothoDir } from './app-data'
import { ensureWorkProject, projectsJsonPath } from './claude/projects'
import { createSessionStorage } from './session-storage'

export async function initializeSessions(
  directory = path.join(clothoDir(), 'sessions'),
  projectFile = projectsJsonPath(),
) {
  const home = await ensureWorkProject(projectFile)
  const storage = createSessionStorage(directory, home.id)
  await storage.initialize()
  return storage
}
