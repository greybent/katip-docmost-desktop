'use strict';
// Pure URL helpers. No Electron imports, so `npm test` can cover them.

const SCHEME = 'docmost:';

/** "wiki.example.com" -> "https://wiki.example.com". Docmost always lives at the root of a host. */
function normalizeServer(input) {
  let text = String(input || '').trim();
  if (!text) throw new Error('Enter the address of your Docmost server.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('That is not a valid address.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The address must start with https:// or http://.');
  }
  if (url.username || url.password) {
    throw new Error('Leave user name and password out of the address.');
  }
  return url.origin;
}

function sameOrigin(url, server) {
  try {
    return new URL(url).origin === new URL(server).origin;
  } catch {
    return false;
  }
}

function isExternalSafe(url) {
  try {
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/**
 * Turns a command-line argument or docmost:// link into a URL on the configured
 * server, or null. Anything that would leave the server is refused.
 */
function resolveLink(arg, server) {
  if (!arg || !server) return null;
  const origin = new URL(server).origin;
  let target;
  try {
    if (arg.toLowerCase().startsWith(SCHEME)) {
      let rest = arg.slice(SCHEME.length).replace(/^\/+/, '');
      const host = new URL(origin).host;
      if (rest === host || rest.startsWith(`${host}/`)) rest = rest.slice(host.length + 1);
      target = new URL(`${origin}/${rest.replace(/^[/\\]+/, '')}`);
    } else {
      target = new URL(arg);
    }
  } catch {
    return null;
  }
  if (target.origin !== origin) return null;
  if (target.pathname === '/api' || target.pathname.startsWith('/api/')) return null;
  return target.href;
}

/**
 * What to do when a page navigates its own tab.
 * Sign-in through an identity provider has to stay in the app; an ordinary
 * outbound link belongs in the browser.
 */
function classifyNavigation(current, next, server) {
  if (sameOrigin(next, server)) return 'allow';
  if (!/^https?:/i.test(next)) return isExternalSafe(next) ? 'external' : 'block';
  if (!current || !sameOrigin(current, server)) return 'allow'; // already mid sign-in
  const { pathname } = new URL(current);
  const authFlow =
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname.startsWith('/sso/') ||
    pathname.startsWith('/invites/') ||
    pathname === '/settings/account/connections' ||
    pathname === '/settings/integrations';
  return authFlow ? 'allow' : 'external';
}

function pageUrl(server, { spaceSlug, slugId, title, query }) {
  const slug = String(title || 'untitled')
    .slice(0, 70)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const page = `${slug || 'untitled'}-${slugId}`;
  const path = spaceSlug ? `/s/${encodeURIComponent(spaceSlug)}/p/${page}` : `/p/${page}`;
  const url = new URL(path, server);
  for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, value);
  return url.href;
}

/** Search highlights arrive as HTML; the switcher shows plain text only. */
function plainText(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = {
  normalizeServer, sameOrigin, isExternalSafe, resolveLink, classifyNavigation, pageUrl, plainText,
};
