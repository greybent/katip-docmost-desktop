'use strict';
// Runs isolated from the Docmost page and exposes nothing to it. Its only job is
// to report whether the page is light or dark so the tab bar can match.
const { ipcRenderer } = require('electron');

if (window.top === window) {
  let last;
  const report = () => {
    const scheme = document.documentElement?.getAttribute('data-mantine-color-scheme');
    if (scheme && scheme !== last) {
      last = scheme;
      ipcRenderer.send('page-scheme', scheme);
    }
  };
  window.addEventListener('DOMContentLoaded', () => {
    report();
    new MutationObserver(report).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-mantine-color-scheme'],
    });
  });
}
