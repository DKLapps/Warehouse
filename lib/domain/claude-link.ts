/** Longer prompts do not fit a link: they go by the clipboard alone. */
const LINK_PROMPT_MAX = 5000;

/**
 * Where a hand-off sends the owner: a new session of Claude Desktop with the prompt in its box,
 * or, without the app, Claude on the web (the prompt goes by the clipboard there).
 */
export function claudeLinks(prompt: string): { desktop: string; web: string } {
  const desktop = prompt.length > LINK_PROMPT_MAX ? 'claude://code/new' : `claude://code/new?q=${encodeURIComponent(prompt)}`;
  return { desktop, web: 'https://claude.ai/code' };
}
