/*
 * The arguments the Claude CLI is run with. Every one is fixed or validated: the window gives the
 * conversation and the model, and neither may start with a dash, which the CLI would read as an
 * option of its own where the value of `--resume` is one that may be left out.
 */
export function claudeArgs(input: { session?: unknown; model?: unknown }, withPictures: boolean): string[] {
  const args = ['-p', ...(withPictures ? ['--input-format', 'stream-json'] : []), '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--settings', 'settings.json', '--restricted', '--strict-mcp-config', '--disable-slash-commands']
  if (typeof input.session === 'string' && /^[A-Za-z0-9][\w-]*$/.test(input.session)) args.push('--resume', input.session)
  if (typeof input.model === 'string' && /^[A-Za-z0-9][\w.[\]-]*$/.test(input.model)) args.push('--model', input.model)
  return args
}
