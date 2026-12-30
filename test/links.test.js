'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeServer, resolveLink, classifyNavigation, pageUrl, plainText } = require('../src/links');
const S = 'https://wiki.example.com';

test('server address', () => {
  assert.equal(normalizeServer(' wiki.example.com '), S);
  assert.equal(normalizeServer('https://wiki.example.com/s/general/p/x'), S);
  assert.equal(normalizeServer('http://localhost:3000/'), 'http://localhost:3000');
  assert.equal(normalizeServer('10.0.0.5:3000'), 'https://10.0.0.5:3000');
  for (const bad of ['', 'ftp://x', 'file:///etc/passwd', 'https://u:p@x.de', 'https://']) {
    assert.throws(() => normalizeServer(bad), undefined, bad);
  }
});

test('deep links stay on the server', () => {
  assert.equal(resolveLink('docmost://s/it/p/dns-abc?x=1#h', S), `${S}/s/it/p/dns-abc?x=1#h`);
  assert.equal(resolveLink('docmost://wiki.example.com/s/it/p/dns-abc', S), `${S}/s/it/p/dns-abc`);
  assert.equal(resolveLink(`${S}/home`, S), `${S}/home`);
  assert.equal(resolveLink('https://evil.example/x', S), null);
  assert.equal(resolveLink('https://wiki.example.com.evil.example/', S), null);
  assert.equal(resolveLink('docmost:////evil.example/x', S), `${S}/evil.example/x`);
  assert.equal(resolveLink('docmost://\\\\evil.example/x', S), `${S}/evil.example/x`);
  assert.equal(resolveLink('docmost://api/pages/export', S), null);
  assert.equal(resolveLink('docmost://x/../api/pages/export', S), null);
  assert.equal(resolveLink('javascript:alert(1)', S), null);
  assert.equal(resolveLink('--search', S), null);
});

test('navigation', () => {
  assert.equal(classifyNavigation(`${S}/home`, `${S}/s/x`, S), 'allow');
  assert.equal(classifyNavigation(`${S}/home`, 'https://example.org', S), 'external');
  assert.equal(classifyNavigation(`${S}/login`, 'https://idp.example.org/auth', S), 'allow');
  assert.equal(classifyNavigation('https://idp.example.org/auth', 'https://mfa.example.org', S), 'allow');
  assert.equal(classifyNavigation(`${S}/home`, 'mailto:a@b.de', S), 'external');
  assert.equal(classifyNavigation(`${S}/login`, 'file:///etc/passwd', S), 'block');
});

test('page urls and snippets', () => {
  assert.equal(pageUrl(S, { spaceSlug: 'it', slugId: 'AbC123', title: 'Überblick: DNS & DHCP' }), `${S}/s/it/p/uberblick-dns-dhcp-AbC123`);
  assert.equal(pageUrl(S, { slugId: 'AbC123', title: '日本' }), `${S}/p/untitled-AbC123`);
  assert.equal(pageUrl(S, { slugId: 'A', title: 'x', query: { commentId: '1' } }), `${S}/p/x-A?commentId=1`);
  assert.equal(plainText('a <b>DNS</b>&nbsp;&amp;lt; b'), 'a DNS &lt; b');
});
