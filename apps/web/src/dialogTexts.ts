/*
 * The words of the questions the desktop app asks in dialogs of the system's. The app's main process
 * reads them here and in `locales/` itself, by the language the window names: the window never
 * supplies a word of a question that is there to hold it back.
 */

// `msg` of i18n.ts, written here so that the main process does not take the whole of it, which reads the page.
const msg = (source: string): string => source

export const DIALOG_TEXTS = {
  unsaved: msg('You have unsaved changes.'),
  discard: msg('Discard changes'),
  cancel: msg('Cancel'),
  connect: msg('Let the assistant connect to {origin}?'),
  connectDetail: msg('HomeOS Planner reaches an AI service only at an address set in Preferences. Allow it if you entered this address yourself.'),
  allow: msg('Allow'),
  deny: msg('Do not allow'),
  connectHome: msg('Send the Home Assistant token to {url}?'),
  connectHomeDetail: msg('The app will only read from it. Allow it if you entered this address yourself.'),
  chooseEnergyPlus: msg('Choose the EnergyPlus program'),
  chooseWeather: msg('Choose a weather file (EPW)'),
}
