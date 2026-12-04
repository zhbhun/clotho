/** Legacy Claude transcript bucket used to locate existing conversation records. */
export function projectDirNameFromPath(projectPath: string) {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-')
}
