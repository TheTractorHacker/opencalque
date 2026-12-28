import { platform } from '../platform'
import { toast } from '../windows'
import { t } from '../i18n'

/** Saves a text or bytes under a name, through the platform: a dialog where there is one, else a download. */
export async function saveFile(content: string | Uint8Array, name: string): Promise<void> {
  try {
    const saved = await platform.save(content, name, null)
    if (saved) toast(t('Saved {name}', { name: saved.name }))
  } catch (error) {
    toast(t('Could not save the file: {reason}', { reason: (error as Error).message }))
  }
}

export const openText = (extensions: string[]) => platform.open(extensions)

/** A name fit for a file, from a drawing's or a scenario's. */
export const fileStem = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'homeos'
