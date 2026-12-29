/**
 * Small readers of text written by hand instead of as regular expressions, which would take a time
 * growing with the square of the length on some texts a file may hold.
 */

/** Where the run of characters matching `one` (a pattern of one character) that ends `text` starts. */
export function runStart(text: string, one: RegExp): number {
  let start = text.length
  while (start > 0 && one.test(text[start - 1])) start--
  return start
}

/** The number `text` ends with, spaces after it left aside: "3" of "Elevation 3 ". Undefined when it ends with none. */
export function trailingNumber(text: string): string | undefined {
  const trimmed = text.trimEnd()
  return trimmed.slice(runStart(trimmed, /[0-9]/)) || undefined
}

/** `text` cut at each "{…}", the pieces between braces at the odd places. A "{" never closed is literal. */
export function splitBraces(text: string): string[] {
  const pieces: string[] = []
  let from = 0
  for (;;) {
    const open = text.indexOf('{', from)
    const close = open < 0 ? -1 : text.indexOf('}', open + 1)
    if (close < 0) break
    pieces.push(text.slice(from, open), text.slice(open + 1, close))
    from = close + 1
  }
  pieces.push(text.slice(from))
  return pieces
}
