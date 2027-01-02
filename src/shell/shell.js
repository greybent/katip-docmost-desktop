'use strict';
const $ = (id) => document.getElementById(id);
const call = (name, ...args) => window.desktop.call(name, ...args);
let current = null;

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// ------------------------------------------------------------------- tab bar

function tabLabel(tab) {
  if (tab.title) return tab.title;
  try {
    return new URL(tab.url).pathname;
  } catch {
    return 'New tab';
  }
}

function closeIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M2.5 2.5l7 7M9.5 2.5l-7 7');
  svg.append(path);
  return svg;
}

function makeTab(id) {
  const node = element('div', { className: 'tab', draggable: true, tabIndex: 0 }, element('span'));
  node.setAttribute('role', 'tab');
  node.dataset.id = id;
  const close = element('button', { className: 'close', title: 'Close tab (Ctrl+W)', tabIndex: -1 }, closeIcon());
  close.setAttribute('aria-label', 'Close tab');
  close.addEventListener('click', (event) => {
    event.stopPropagation();
    call('close', id);
  });
  node.append(close);
  node.addEventListener('click', () => call('activate', id));
  node.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') call('activate', id);
  });
  node.addEventListener('auxclick', (event) => {
    if (event.button === 1) call('close', id);
  });
  node.addEventListener('dragstart', (event) => {
    event.dataTransfer.setData('text/x-tab', String(id));
    event.dataTransfer.effectAllowed = 'move';
  });
  node.addEventListener('dragover', (event) => {
    event.preventDefault();
    node.classList.add('over');
  });
  node.addEventListener('dragleave', () => node.classList.remove('over'));
  node.addEventListener('drop', (event) => {
    event.preventDefault();
    node.classList.remove('over');
    const moved = Number(event.dataTransfer.getData('text/x-tab'));
    if (moved) call('move', moved, current.tabs.findIndex((tab) => tab.id === id));
  });
  return node;
}

function renderTabs(state) {
  const bar = $('tabs');
  const nodes = new Map([...bar.children].map((node) => [Number(node.dataset.id), node]));
  for (const [id, node] of nodes) if (!state.tabs.some((tab) => tab.id === id)) node.remove();
  state.tabs.forEach((tab, index) => {
    const node = nodes.get(tab.id) || makeTab(tab.id);
    const label = tabLabel(tab);
    node.firstChild.textContent = label;
    node.title = label;
    node.classList.toggle('loading', tab.loading);
    node.classList.toggle('failed', tab.failed);
    node.setAttribute('aria-selected', String(tab.id === state.activeId && state.view === 'page'));
    if (bar.children[index] !== node) bar.insertBefore(node, bar.children[index] || null);
  });
}

// ------------------------------------------------------------------- screens

function describeError(error) {
  const text = error.description || '';
  if (/CERT|SSL/.test(text)) {
    return ['The server’s certificate is not trusted', 'It may have been renewed, or issued by a certificate authority this computer does not know. Check the server address to review it.'];
  }
  if (/NAME_NOT_RESOLVED/.test(text)) {
    return ['Server name not found', 'If the server is only reachable over a VPN or overlay network, make sure that is connected.'];
  }
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(text)) {
    return ['No network connection', 'The page loads by itself as soon as you are back online.'];
  }
  if (/REFUSED|TIMED_OUT|UNREACHABLE|RESET|EMPTY/.test(text)) {
    return ['The server is not answering', 'It may be restarting, or a VPN connection may be missing.'];
  }
  return ['This page could not be loaded', 'Try again in a moment.'];
}

function render(state) {
  const previous = current;
  current = state;
  document.documentElement.dataset.scheme = state.scheme;
  renderTabs(state);

  const active = state.tabs.find((tab) => tab.id === state.activeId);
  const usable = state.view !== 'setup' && Boolean(active);
  $('back').disabled = !usable || !state.canGoBack;
  $('forward').disabled = !usable || !state.canGoForward;
  for (const id of ['reload', 'newTab', 'find']) $(id).disabled = !usable;

  $('setup').hidden = state.view !== 'setup';
  $('settings').hidden = state.view !== 'settings';
  $('error').hidden = state.view !== 'page' || !state.error;

  if (state.view === 'setup' && previous?.view !== 'setup') {
    $('address').value = state.server || '';
    $('setupCancel').hidden = !state.server;
    $('result').hidden = true;
    $('address').focus();
  }
  if (state.error) {
    const [title, text] = describeError(state.error);
    $('errorTitle').textContent = title;
    $('errorText').textContent = text;
    $('errorCode').textContent = [state.error.description, state.error.url].filter(Boolean).join(' · ');
  }
  $('serverName').textContent = state.workspaceName || 'Server';
  $('serverAddress').textContent = state.server || '';
  $('version').textContent = `Docmost Desktop ${state.version}, an unofficial client`;
  for (const box of document.querySelectorAll('[data-setting]')) box.checked = state.settings[box.dataset.setting];
}

// --------------------------------------------------------------------- setup

function showResult(title, text, ...extra) {
  $('result').replaceChildren(element('strong', { textContent: title }), element('p', { textContent: text }), ...extra);
  $('result').hidden = false;
}

function button(label, onClick) {
  const node = element('button', { className: 'button', type: 'button', textContent: label });
  node.addEventListener('click', onClick);
  return node;
}

async function busy(task) {
  $('connect').disabled = true;
  $('connect').textContent = 'Checking…';
  const { value, error } = await task();
  $('connect').disabled = false;
  $('connect').textContent = 'Connect';
  if (error) showResult('That did not work', error.message);
  return value;
}

async function submitAddress(event) {
  event.preventDefault();
  $('result').hidden = true;
  const address = $('address').value;
  const result = await busy(() => call('probe', address));
  if (!result) return;

  if (result.status === 'ok' && !result.insecure) {
    await busy(() => call('connect', address));
  } else if (result.status === 'ok') {
    showResult('This connection is not encrypted', 'Your password and pages are sent as readable text over http. That is fine on this computer or inside a VPN tunnel, but not on an open network.',
      button('Connect anyway', () => busy(() => call('connect', address))));
  } else if (result.status === 'unknown') {
    showResult('This does not look like Docmost', `${result.origin} answered with status ${result.httpStatus}, but not the way Docmost does. If a login proxy such as Authelia or Authentik sits in front of it, you can continue.`,
      button('Continue anyway', () => busy(() => call('connect', address))));
  } else if (result.status === 'certificate') {
    showCertificate(address, result);
  } else if (result.status === 'invalid') {
    showResult('Check the address', result.message);
  } else {
    showResult('The server could not be reached', `${result.origin}: ${result.message}`);
  }
}

function showCertificate(address, { hostname, certificate }) {
  const details = element('dl');
  const add = (name, value, mono) =>
    details.append(element('dt', { textContent: name }), element('dd', { textContent: value, className: mono ? 'mono' : '' }));
  add('Issued to', certificate.subject || hostname);
  add('Issued by', certificate.issuer || 'Unknown');
  add('Valid until', new Date(certificate.validTo).toLocaleDateString());
  add('SHA-256', certificate.fingerprint.toUpperCase().match(/../g).join(':'), true);
  if (!certificate.pinnable) {
    showResult('The certificate is not valid', `The server’s certificate was rejected (${certificate.reason}). It has to be fixed on the server.`, details);
    return;
  }
  showResult('This certificate is not trusted', 'This computer does not know who issued it. Compare the fingerprint with the one on your server before you trust it. If you use your own certificate authority, add it to the system trust store instead and connect again.',
    details, button('Trust this certificate', () => busy(() => call('trust', address))));
}

// ----------------------------------------------------------------- find bar

function doFind(forward, findNext) {
  const query = $('findInput').value;
  if (!query) $('findCount').textContent = '';
  call('find', query, { forward, findNext });
}

$('findInput').addEventListener('input', () => doFind(true, false));
$('findInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    doFind(!event.shiftKey, true);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    call('findClose');
  }
});
$('findPrev').addEventListener('click', () => doFind(false, true));
$('findNext').addEventListener('click', () => doFind(true, true));
$('findCloseBtn').addEventListener('click', () => call('findClose'));
window.desktop.on('find-open', () => {
  $('findbar').hidden = false;
  $('findInput').value = '';
  $('findCount').textContent = '';
  $('findInput').focus();
});
window.desktop.on('find-close', () => { $('findbar').hidden = true; });
window.desktop.on('find-result', (result) => {
  $('findCount').textContent = result.matches ? `${result.activeMatchOrdinal}/${result.matches}` : 'No results';
});

// -------------------------------------------------------------------- events

$('setupForm').addEventListener('submit', submitAddress);
$('setupCancel').addEventListener('click', () => call('view', 'page'));
for (const id of ['back', 'forward', 'reload', 'newTab', 'signOut']) $(id).addEventListener('click', () => call(id));
$('find').addEventListener('click', () => call('palette', true));
$('menu').addEventListener('click', () => {
  const box = $('menu').getBoundingClientRect();
  call('menu', box.left, box.bottom + 2);
});
$('retry').addEventListener('click', () => call('reload'));
$('errorServer').addEventListener('click', () => call('view', 'setup'));
$('changeServer').addEventListener('click', () => call('view', 'setup'));
$('settingsDone').addEventListener('click', () => call('view', 'page'));
for (const box of document.querySelectorAll('[data-setting]')) {
  box.addEventListener('change', () => call('setting', box.dataset.setting, box.checked));
}
window.desktop.on('state', render);
call('state').then(({ value }) => value && render(value));
