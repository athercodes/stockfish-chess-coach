import { defineConfig } from 'vite'
import { resolve } from 'path'

// Bundles the stdio MCP server into ONE self-contained file (out/mcp/server.cjs). In the installed app it
// is shipped outside the asar archive and run by the app's own Electron binary (ELECTRON_RUN_AS_NODE=1).
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  ssr: { noExternal: true },
  build: {
    ssr: resolve('mcp-server/index.ts'),
    outDir: 'out/mcp',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: { output: { format: 'cjs', entryFileNames: 'server.cjs' } }
  }
})
