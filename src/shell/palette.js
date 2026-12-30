'use strict';
const $ = (id) => document.getElementById(id);
const call = (name, ...args) => window.desktop.call(name, ...args);
let results = [];
let selected = 0;
let request = 0;
let timer = null;

function span(className, text) {
  return Object.assign(document.createElement('span'), { className, textContent: text });
}

function render() {
  $('results').replaceChildren(...results.map((page, index) => {
    const item = document.createElement('li');
    item.id = `result-${index}`;
    item.setAttribute('role', 'option');
    item.append(span('emoji', page.icon || '·'), span('title', page.title), span('space', page.spaceName));
    if (page.snippet) item.append(span('snippet', page.snippet));
    item.addEventListener('mousemove', () => index !== selected && select(index));
    item.addEventListener('click', (event) => open(event.ctrlKey));
    item.addEventListener('pointerdown', () => select(index));
    return item;
  }));
  $('results').hidden = !results.length;
  select(0);
}

function select(index) {
  if (!results.length) return $('query').removeAttribute('aria-activedescendant');
  selected = (index + results.length) % results.length;
  [...$('results').children].forEach((item, i) => item.setAttribute('aria-selected', String(i === selected)));
  $('results').children[selected].scrollIntoView({ block: 'nearest' });
  $('query').setAttribute('aria-activedescendant', `result-${selected}`);
}

function note(text) {
  $('note').textContent = text;
  $('note').hidden = !text;
}

async function load() {
  const id = ++request;
  const query = $('query').value.trim();
  const { value, error } = query ? await call('search', query) : await call('recent');
  if (id !== request) return; // a newer query is already running
  results = value || [];
  render();
  if (error) note(error.status === 401 ? 'Sign in to Docmost first.' : 'Search is not available right now.');
  else if (results.length) note('');
  else note(query ? `No pages match “${query}”.` : 'Pages you open will be listed here.');
}

function open(newTab) {
  const page = results[selected];
  if (page) call('openPage', { spaceSlug: page.spaceSlug, slugId: page.slugId, title: page.title }, newTab);
}

$('query').addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(load, 140);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') select(selected + 1);
  else if (event.key === 'ArrowUp') select(selected - 1);
  else if (event.key === 'Enter' && !event.isComposing) open(event.ctrlKey);
  else if (event.key === 'Escape') call('palette', false);
  else return;
  event.preventDefault();
});
$('scrim').addEventListener('mousedown', (event) => {
  if (event.target === $('scrim')) call('palette', false);
});
window.desktop.on('scheme', (scheme) => { document.documentElement.dataset.scheme = scheme; });
window.desktop.on('open', (scheme) => {
  document.documentElement.dataset.scheme = scheme;
  $('query').value = '';
  results = [];
  render();
  note('');
  $('query').focus();
  load();
});
