import { promises as fs } from 'fs'
import { dirname } from 'path'
import { randomBytes } from 'crypto'

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(file, 'utf8')
    return JSON.parse(raw) as T
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    if (err.code === 'ENOENT') return fallback
    if (e instanceof SyntaxError) {
      // corrupt file: keep a copy for inspection and fall back
      try {
        await fs.rename(file, `${file}.corrupt-${Date.now()}`)
      } catch {
        /* ignore */
      }
      return fallback
    }
    throw e
  }
}

/** Write via a temp file in the same directory, then rename (atomic on the same volume). */
export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data), 'utf8')
  await fs.rename(tmp, file)
}
