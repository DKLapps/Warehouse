import { claudeLinks } from '@/lib/domain/claude-link';

/** A page that still has the focus this long after the app's link was followed: no app took it. */
const WAIT = 1500;

/** A phone or a tablet, where there is no Claude Desktop (an iPad's Safari says «Macintosh», but has touch). */
function handheld(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function follow(href: string) {
  const a = document.createElement('a');
  a.href = href;
  a.rel = 'noreferrer';
  a.click();
}

/**
 * Opens a new Claude session with the prompt: Claude Desktop through its link on a computer, Claude
 * on the web on a phone. A page cannot see which apps are installed, so on a computer it tries the
 * app, and if the page has not lost the focus after a moment, `onStayed` offers the web instead.
 * Called from the click itself: a browser opens a window and fills the clipboard only then.
 */
export function openClaude(prompt: string, onStayed: (web: string) => void): 'desktop' | 'web' {
  const links = claudeLinks(prompt);
  if (handheld()) {
    window.open(links.web, '_blank', 'noopener,noreferrer');
    return 'web';
  }
  let left = false;
  const leave = () => {
    left = true;
  };
  window.addEventListener('blur', leave);
  document.addEventListener('visibilitychange', leave);
  follow(links.desktop);
  window.setTimeout(() => {
    window.removeEventListener('blur', leave);
    document.removeEventListener('visibilitychange', leave);
    if (!left) onStayed(links.web);
  }, WAIT);
  return 'desktop';
}
