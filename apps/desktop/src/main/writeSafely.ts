import { chmod, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/**
 * Writes a file so that it is never left half-written, whatever happens while it is being
 * written (the app stopped, the computer switched off, the disk full): the content goes to a file
 * beside it, which then takes its place in one step. The file that was there stays whole until then.
 */
export async function writeSafely(path: string, content: string | Uint8Array): Promise<void> {
  // A link is followed, so that the file it points to is replaced, not the link.
  const target = await realpath(path).catch(() => path)
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}-${Date.now()}.tmp`)
  // Who may read and write the file stays as it was: the one that takes its place is made so.
  // Not on Windows, where this says only "read only", and would stand in the way of the rename.
  const mode = process.platform === 'win32' ? undefined : await stat(target).then((info) => info.mode & 0o777, () => undefined)
  await writeFile(temporary, content, mode === undefined ? undefined : { mode })
  // Past what the umask took from it; a file system without permissions refuses, and nothing is lost.
  if (mode !== undefined) await chmod(temporary, mode).catch(() => {})
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(temporary, target)
    } catch (error) {
      // On Windows a program that has the file open for a moment (a cloud folder synchronising it, an
      // antivirus reading it) makes the replacement fail: it is tried again, and in the end the file
      // is written over in place, which is what saving did before, rather than not saved at all.
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (attempt < 5 && ['EPERM', 'EBUSY', 'EACCES'].includes(code)) {
        await new Promise((done) => setTimeout(done, 100 * attempt))
        continue
      }
      await unlink(temporary).catch(() => {})
      if (!['EPERM', 'EBUSY', 'EACCES', 'EXDEV'].includes(code)) throw error
      return writeFile(target, content)
    }
  }
}
