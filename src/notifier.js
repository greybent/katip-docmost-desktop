'use strict';
const { Notification } = require('electron');
const { pageUrl } = require('./links');

const INTERVAL = 60_000;

const TEXT = {
  'comment.user_mention': (n) => `${n} mentioned you in a comment`,
  'comment.created': (n) => `${n} commented on a page`,
  'comment.resolved': (n) => `${n} resolved a comment`,
  'page.user_mention': (n) => `${n} mentioned you on a page`,
  'page.permission_granted': (n) => `${n} gave you access to a page`,
  'page.updated': (n) => `${n} updated a page`,
  'page.verified': (n) => `${n} verified a page`,
  'page.approval_requested': (n) => `${n} submitted a page for your approval`,
  'page.approval_rejected': (n) => `${n} returned a page for revision`,
  'page.verification_invalidated': (n) => `${n} changed a verified page`,
  'page.verification_expiring': () => 'Page verification expires soon',
  'page.verification_expired': () => 'Page verification has expired',
};

/** Polls Docmost's notification inbox and mirrors new entries to the desktop. */
class Notifier {
  constructor({ api, getServer, isEnabled, isFocused, open }) {
    Object.assign(this, { api, getServer, isEnabled, isFocused, open });
    this.seen = null; // null until the first successful poll sets the baseline
    this.shown = new Set(); // keeps references so click handlers survive GC
    this.timer = null;
  }

  start() {
    this.stop();
    this.seen = null;
    this.timer = setInterval(() => this.poll(), INTERVAL);
    this.poll();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  async poll() {
    if (!this.getServer() || !this.isEnabled()) return;
    let items;
    try {
      items = (await this.api.post('/notifications', { limit: 20 })).items || [];
    } catch (error) {
      if (error.status === 401) this.seen = null; // signed out: take a new baseline later
      return;
    }
    const fresh = this.seen ? items.filter((n) => !n.readAt && !this.seen.has(n.id)) : [];
    // Only the ids in this poll's window matter for next time; keeping every id
    // ever seen would grow without bound over a long-running background session.
    this.seen = new Set(items.map((n) => n.id));
    if (!fresh.length || this.isFocused()) return;
    if (fresh.length > 3) {
      this.show('Docmost', `${fresh.length} new notifications`, `${this.getServer()}/home`);
      return;
    }
    for (const item of fresh) {
      const text = TEXT[item.type]?.(item.actor?.name || 'Someone') || 'New notification';
      const url = item.page
        ? pageUrl(this.getServer(), {
            spaceSlug: item.space?.slug,
            slugId: item.page.slugId,
            title: item.page.title,
            query: item.commentId ? { commentId: item.commentId } : {},
          })
        : `${this.getServer()}/home`;
      this.show(text, item.page ? item.page.title || 'Untitled' : '', url);
    }
  }

  show(title, body, url) {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body });
    this.shown.add(notification);
    const forget = () => this.shown.delete(notification);
    notification.on('click', () => {
      forget();
      this.open(url);
    });
    notification.on('close', forget);
    notification.show();
  }
}

module.exports = { Notifier };
