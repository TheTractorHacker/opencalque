/*
 * CSV formula injection: names, states and units come from drawings, devices and servers, and a
 * spreadsheet runs a cell that starts like a formula. Such a text gets a leading apostrophe.
 */

/** A text a spreadsheet may run (spaces before it and full-width signs included), or one already guarded. */
const FORMULA = /^'*(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/
/** A number with a sign is not a formula. */
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/

export const guardFormula = (text: string): string => (FORMULA.test(text) && !NUMBER.test(text) ? `'${text}` : text)

/** What `guardFormula` was given. */
export const unguardFormula = (text: string): string => (text.startsWith("'") && FORMULA.test(text) ? text.slice(1) : text)
