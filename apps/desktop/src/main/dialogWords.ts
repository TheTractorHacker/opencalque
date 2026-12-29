import { DIALOG_TEXTS } from '../../../web/src/dialogTexts'
import { de } from '../../../web/src/locales/de'
import { es } from '../../../web/src/locales/es'
import { fr } from '../../../web/src/locales/fr'
import { ja } from '../../../web/src/locales/ja'
import { ko } from '../../../web/src/locales/ko'
import { tr } from '../../../web/src/locales/tr'
import { zh } from '../../../web/src/locales/zh'

const LOCALES: Record<string, Record<string, string>> = { de, es, fr, ja, ko, tr, zh }

export type DialogWords = Record<keyof typeof DIALOG_TEXTS, string>

/** The words of the app's own dialogs in the language the window names; English for anything else it says. */
export function dialogWords(language: unknown): DialogWords {
  const locale = typeof language === 'string' && Object.hasOwn(LOCALES, language) ? LOCALES[language] : {}
  return Object.fromEntries(Object.entries(DIALOG_TEXTS).map(([key, text]) => [key, locale[text] ?? text])) as DialogWords
}
