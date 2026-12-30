'use strict';
const { plainText } = require('./links');

/** Calls Docmost's own API with the cookies of the signed-in session. */
class DocmostApi {
  constructor(getSession, getServer) {
    this.getSession = getSession;
    this.getServer = getServer;
  }

  async post(path, body = {}) {
    const response = await this.getSession().fetch(`${this.getServer()}/api${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const json = await response.json();
    return json && typeof json === 'object' && 'data' in json ? json.data : json;
  }

  async recent() {
    let pages;
    try {
      pages = await this.post('/pages/recently-viewed');
    } catch (error) {
      if (error.status !== 404) throw error;
      pages = []; // older servers do not have this endpoint
    }
    if (!pages.length) pages = (await this.post('/pages/recent', { limit: 15 })).items || [];
    return pages.map(toResult);
  }

  /** Title matches first, then full-text matches that are not already listed. */
  async search(query) {
    const [titles, texts] = await Promise.allSettled([
      this.post('/search/suggest', { query, includePages: true, limit: 8 }),
      this.post('/search', { query }),
    ]);
    if (titles.status === 'rejected' && texts.status === 'rejected') throw titles.reason;
    const results = new Map();
    for (const page of titles.value?.pages || []) results.set(page.slugId, toResult(page));
    const found = Array.isArray(texts.value) ? texts.value : texts.value?.items || [];
    for (const page of found) {
      const known = results.get(page.slugId);
      if (known) known.snippet ||= plainText(page.highlight);
      else results.set(page.slugId, toResult(page));
    }
    return [...results.values()].slice(0, 25);
  }
}

function toResult(page) {
  return {
    slugId: page.slugId,
    title: page.title || 'Untitled',
    icon: page.icon || '',
    spaceSlug: page.space?.slug,
    spaceName: page.space?.name || '',
    snippet: plainText(page.highlight),
  };
}

module.exports = { DocmostApi };
