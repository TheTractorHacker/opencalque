import type { CfdRoomInput } from '@opencalque/homeos/cfd'

/* The files of a solved OpenFOAM case, told apart by what they hold, not by their names. */

export interface FoamFiles {
  U?: string
  T?: string
  input?: CfdRoomInput
}

export function sortFoamFiles(texts: string[]): FoamFiles {
  const found: FoamFiles = {}
  for (const text of texts) {
    if (/\bobject\s+U\s*;/.test(text)) found.U = text
    else if (/\bobject\s+T\s*;/.test(text)) found.T = text
    else if (text.trimStart().startsWith('{')) {
      try {
        const read = JSON.parse(text)
        if (read && typeof read === 'object' && read.inlet && read.outlet && read.widthMm) found.input = read as CfdRoomInput
      } catch {
        // Not the case's input: left out.
      }
    }
  }
  return found
}
