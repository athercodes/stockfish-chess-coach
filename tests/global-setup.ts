// Builds the MCP server bundle ONCE before any test file starts (several files need it, and building it
// from each file at the same time made them overwrite each other).
import { execFileSync } from 'child_process'
import { resolve } from 'path'

export default function setup(): void {
  const root = resolve(__dirname, '..')
  execFileSync(
    process.execPath,
    [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'vite.mcp.config.ts'],
    { cwd: root, stdio: 'ignore' }
  )
}
