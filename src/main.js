'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  app, BrowserWindow, Menu, Tray, WebContentsView, clipboard, dialog, ipcMain,
  nativeTheme, net, session, shell, Notification,
} = require('electron');
const { Config } = require('./config');
const { DocmostApi } = require('./api');
const { Notifier } = require('./notifier');
const { certificateVerifier } = require('./tls');
const {
  normalizeServer, sameOrigin, isExternalSafe, resolveLink, classifyNavigation, pageUrl,
} = require('./links');

const BAR_HEIGHT = 46;
const FIND_HEIGHT = 40;
const ICON = path.join(__dirname, '..', 'build', 'icon.png');
const COLORS = {
  light: { bar: '#eceff1', page: '#ffffff', symbol: '#37474f' },
  dark: { bar: '#1a1b1e', page: '#242424', symbol: '#c9cdd2' },
};

// Lets the GNOME on-screen keyboard and input methods work under native Wayland.
app.commandLine.appendSwitch('enable-wayland-ime');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const config = new Config(path.join(app.getPath('userData'), 'config.json'));

  let window = null;
  let palette = null;
  let tray = null;
  let quitting = false;
  let tabs = [];
  let activeId = null;
  let nextId = 1;
  let view = 'page'; // what the area under the tab bar shows: page | setup | settings
  let scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  let fullscreenTab = null;
  let findOpen = false;
  const sessionRejected = new Set(); // hosts whose refusal the live session has cached
  const rejected = new Map(); // hostname -> details of the last refused certificate

  const server = () => config.get('server');
  const activeTab = () => tabs.find((tab) => tab.id === activeId) || null;

  // ---------------------------------------------------------------- session

  const prepared = new Set();

  function makeVerifier(getServer, onReject = () => {}) {
    return certificateVerifier({
      getPins: () => config.get('pins'),
      getPort: (hostname) => {
        const url = getServer() ? new URL(getServer()) : null;
        return url && url.hostname === hostname ? Number(url.port) || 443 : 443;
      },
      onReject: (hostname, details) => {
        rejected.set(hostname, details);
        onReject(hostname);
      },
    });
  }

  /** Each server gets its own cookie jar, so switching servers never mixes logins. */
  function appSession() {
    const partition = `persist:${new URL(server()).host.replace(/[^a-z0-9.-]/gi, '_')}`;
    const ses = session.fromPartition(partition);
    if (prepared.has(partition)) return ses;
    prepared.add(partition);

    ses.setCertificateVerifyProc(makeVerifier(server, (hostname) => sessionRejected.add(hostname)));

    const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
    const mayUse = (permission, url) => allowed.has(permission) && sameOrigin(url, server());
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(mayUse(permission, details.requestingUrl || contents.getURL()));
    });
    ses.setPermissionCheckHandler((_contents, permission, origin) => mayUse(permission, origin));

    ses.on('will-download', (_event, item, contents) => {
      // The filename comes from the server (e.g. Content-Disposition); strip any
      // path components so it cannot suggest saving outside the downloads folder.
      item.setSaveDialogOptions({
        defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())),
      });
      // A download opened as a new tab would otherwise leave an empty tab behind.
      const tab = tabs.find((t) => t.contents === contents);
      if (tab && !tab.committed && tabs.length > 1) closeTab(tab.id);
      item.once('done', (_e, state) => {
        if (state === 'cancelled') return;
        const ok = state === 'completed';
        const note = new Notification({
          title: ok ? 'Download finished' : 'Download failed',
          body: item.getFilename(),
        });
        if (ok) note.on('click', () => shell.showItemInFolder(item.getSavePath()));
        note.show();
      });
    });
    applySpellcheck(ses);
    return ses;
  }

  function applySpellcheck(ses) {
    const on = config.get('spellcheck');
    if (on) {
      const available = ses.availableSpellCheckerLanguages;
      const wanted = [...app.getPreferredSystemLanguages(), 'de', 'en-US']
        .map((lang) => (available.includes(lang) ? lang : lang.split('-')[0]))
        .filter((lang) => available.includes(lang));
      ses.setSpellCheckerLanguages([...new Set(wanted)]);
    }
    // An empty list matters: with languages set, Chromium fetches dictionaries even while disabled.
    if (!on) ses.setSpellCheckerLanguages([]);
    ses.setSpellCheckerEnabled(on);
  }

  const api = new DocmostApi(appSession, server);
  const notifier = new Notifier({
    api,
    getServer: server,
    isEnabled: () => config.get('notifications'),
    isFocused: () => Boolean(window?.isFocused()),
    open: (url) => openUrl(url),
  });

  // ------------------------------------------------------------------- tabs

  function createTab(url, { background = false, load = true, title = '', index } = {}) {
    const contentsView = new WebContentsView({
      webPreferences: {
        session: appSession(),
        preload: path.join(__dirname, 'page-preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true,
        plugins: true, // built-in PDF viewer for attachments
      },
    });
    const contents = contentsView.webContents;
    const tab = {
      id: nextId++, view: contentsView, contents, url, title,
      loading: false, error: null, committed: false, pending: !load,
    };
    contentsView.setBackgroundColor(COLORS[scheme].page);
    contentsView.setVisible(false);
    window.contentView.addChildView(contentsView);
    tabs.splice(index ?? tabs.length, 0, tab);
    wireTab(tab);
    if (load) loadTab(tab);
    if (!background) activateTab(tab.id);
    changed();
    return tab;
  }

  function loadTab(tab, url = tab.url) {
    tab.pending = false;
    tab.error = null;
    tab.url = url;
    tab.contents.loadURL(url).catch(() => {}); // failures arrive via did-fail-load
  }

  function wireTab(tab) {
    const { contents } = tab;

    contents.setWindowOpenHandler(({ url, disposition }) => {
      if (sameOrigin(url, server())) {
        const index = tabs.indexOf(tab) + 1;
        createTab(url, { background: disposition === 'background-tab', index });
      } else if (isExternalSafe(url)) {
        shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    contents.on('will-navigate', (event) => {
      if (!event.isMainFrame) return;
      const verdict = classifyNavigation(contents.getURL(), event.url, server());
      if (verdict === 'allow') return;
      event.preventDefault();
      if (verdict === 'external') shell.openExternal(event.url);
    });

    contents.on('did-start-loading', () => update({ loading: true }));
    contents.on('did-stop-loading', () => update({ loading: false }));
    contents.on('page-title-updated', (_event, title) => update({ title }));
    contents.on('did-navigate', (_event, url) => {
      update({ url, error: null, committed: true });
      contents.setZoomLevel(config.get('zoom'));
      if (tab === activeTab()) closeFind();
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) update({ url });
    });
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: superseded by another navigation
      update({ error: { code, description, url }, url });
    });
    contents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      update({ error: { code: 0, description: `The page stopped working (${details.reason}).`, url: tab.url } });
    });
    contents.on('will-prevent-unload', (event) => {
      const choice = dialog.showMessageBoxSync(window, {
        type: 'question',
        message: 'Leave this page?',
        detail: 'Changes that have not been saved yet will be lost.',
        buttons: ['Leave', 'Stay'],
        defaultId: 1,
        cancelId: 1,
      });
      if (choice === 0) event.preventDefault();
    });
    contents.on('enter-html-full-screen', () => {
      fullscreenTab = tab;
      window.setFullScreen(true);
      layout();
    });
    contents.on('leave-html-full-screen', () => {
      fullscreenTab = null;
      window.setFullScreen(false);
      layout();
    });
    contents.on('context-menu', (_event, params) => contextMenu(tab, params));
    contents.on('found-in-page', (_event, result) => {
      if (findOpen && tab === activeTab()) window.webContents.send('find-result', result);
    });

    function update(patch) {
      Object.assign(tab, patch);
      changed();
    }
  }

  function activateTab(id) {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    closeFind();
    activeId = id;
    view = 'page';
    if (tab.pending) loadTab(tab);
    if (tab.scheme) setScheme(tab.scheme);
    changed();
    if (!tab.error) tab.contents.focus();
  }

  function closeTab(id) {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    if (tabs.length === 1) {
      loadTab(tabs[0], `${server()}/home`);
      return;
    }
    const [tab] = tabs.splice(index, 1);
    window.contentView.removeChildView(tab.view);
    tab.contents.close();
    if (activeId === id) activateTab(tabs[Math.min(index, tabs.length - 1)].id);
    changed();
  }

  function closeAllTabs() {
    for (const tab of tabs) {
      window.contentView.removeChildView(tab.view);
      tab.contents.close();
    }
    tabs = [];
    activeId = null;
  }

  function stepTab(delta) {
    if (tabs.length < 2) return;
    const index = tabs.findIndex((tab) => tab.id === activeId);
    activateTab(tabs[(index + delta + tabs.length) % tabs.length].id);
  }

  function moveTab(id, toIndex) {
    const from = tabs.findIndex((tab) => tab.id === id);
    if (from < 0 || !Number.isInteger(toIndex)) return;
    const [tab] = tabs.splice(from, 1);
    tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, tab);
    changed();
  }

  /** Reuse the tab that already shows a page, otherwise open a new one. */
  function openUrl(url) {
    showWindow();
    if (!server()) return;
    const bare = (value) => value.split(/[?#]/)[0];
    const existing = tabs.find((tab) => bare(tab.url) === bare(url));
    if (!existing) return createTab(url);
    activateTab(existing.id);
    if (existing.url !== url) loadTab(existing, url);
  }

  function reload(ignoreCache = false) {
    const tab = activeTab();
    if (!tab) return;
    if (tab.error) loadTab(tab);
    else if (ignoreCache) tab.contents.reloadIgnoringCache();
    else tab.contents.reload();
  }

  function setZoom(level) {
    const zoom = Math.max(-4, Math.min(6, level));
    config.set({ zoom });
    for (const tab of tabs) if (!tab.pending) tab.contents.setZoomLevel(zoom);
  }

  function contextMenu(tab, params) {
    const { contents } = tab;
    const items = [];
    if (params.misspelledWord) {
      for (const word of params.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: word, click: () => contents.replaceMisspelling(word) });
      }
      items.push({
        label: 'Add to dictionary',
        click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      }, { type: 'separator' });
    }
    if (params.linkURL) {
      if (sameOrigin(params.linkURL, server())) {
        items.push({
          label: 'Open link in new tab',
          click: () => createTab(params.linkURL, { background: true, index: tabs.indexOf(tab) + 1 }),
        });
      }
      if (isExternalSafe(params.linkURL)) {
        items.push({ label: 'Open link in browser', click: () => shell.openExternal(params.linkURL) });
      }
      items.push({ label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) }, { type: 'separator' });
    }
    if (params.mediaType === 'image') {
      items.push(
        { label: 'Copy image', click: () => contents.copyImageAt(params.x, params.y) },
        { label: 'Save image as…', click: () => contents.downloadURL(params.srcURL) },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      items.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { label: 'Paste without formatting', enabled: params.editFlags.canPaste, click: () => contents.pasteAndMatchStyle() },
        { role: 'selectAll' },
      );
    } else if (params.selectionText) {
      items.push({ role: 'copy' });
    }
    if (items.at(-1)?.type === 'separator') items.pop();
    if (items.length) Menu.buildFromTemplate(items).popup({ window });
  }

  // ----------------------------------------------------------------- window

  function createWindow() {
    const colors = COLORS[scheme];
    window = new BrowserWindow({
      ...config.get('bounds'),
      minWidth: 480,
      minHeight: 400,
      title: 'Docmost',
      icon: ICON,
      show: false,
      backgroundColor: colors.page,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: colors.bar, symbolColor: colors.symbol, height: BAR_HEIGHT },
      webPreferences: { preload: path.join(__dirname, 'shell-preload.js'), spellcheck: false },
    });
    if (config.get('maximized')) window.maximize();
    lockDown(window.webContents);
    window.loadFile(path.join(__dirname, 'shell', 'index.html'));
    window.once('ready-to-show', () => window.show());

    palette = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'shell-preload.js'), spellcheck: false },
    });
    palette.setBackgroundColor('#00000000');
    palette.setVisible(false);
    lockDown(palette.webContents);
    palette.webContents.loadFile(path.join(__dirname, 'shell', 'palette.html'));
    window.contentView.addChildView(palette);

    window.on('resize', layout);
    window.on('close', (event) => {
      saveWindow();
      if (!quitting && config.get('background')) {
        event.preventDefault();
        window.hide();
      }
    });
    window.on('closed', () => {
      window = null;
      tabs = [];
      activeId = null;
    });
  }

  /** The app's own pages never navigate or open anything. */
  function lockDown(contents) {
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  function saveWindow() {
    config.set({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
    config.flush();
  }

  function showWindow() {
    if (!window) start();
    else {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  }

  function layout() {
    if (!window) return;
    const { width, height } = window.getContentBounds();
    const current = activeTab();
    for (const tab of tabs) {
      const visible = tab === current && view === 'page' && !tab.error;
      if (visible) {
        const top = fullscreenTab === tab ? 0 : BAR_HEIGHT + (findOpen ? FIND_HEIGHT : 0);
        tab.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
      }
      tab.view.setVisible(visible);
    }
    palette.setBounds({ x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) });
  }

  function state() {
    const tab = activeTab();
    return {
      view,
      scheme,
      server: server(),
      workspaceName: config.get('workspaceName'),
      tabs: tabs.map(({ id, title, url, loading, error }) => ({ id, title, url, loading, failed: Boolean(error) })),
      activeId,
      canGoBack: Boolean(tab?.contents.navigationHistory.canGoBack()),
      canGoForward: Boolean(tab?.contents.navigationHistory.canGoForward()),
      error: tab?.error || null,
      settings: {
        notifications: config.get('notifications'),
        background: config.get('background'),
        spellcheck: config.get('spellcheck'),
      },
      version: app.getVersion(),
    };
  }

  let queued = false;
  function changed() {
    if (queued) return;
    queued = true;
    setImmediate(() => {
      queued = false;
      if (!window || window.isDestroyed()) return;
      layout();
      window.webContents.send('state', state());
      window.setTitle(activeTab()?.title || 'Docmost');
      if (tabs.length) {
        config.set({
          tabs: tabs.filter((tab) => sameOrigin(tab.url, server())).map(({ url, title }) => ({ url, title })),
          activeTab: tabs.findIndex((tab) => tab.id === activeId),
        });
      }
    });
  }

  function setScheme(next) {
    if (next === scheme || !COLORS[next]) return;
    scheme = next;
    const colors = COLORS[scheme];
    window?.setTitleBarOverlay({ color: colors.bar, symbolColor: colors.symbol, height: BAR_HEIGHT });
    for (const tab of tabs) tab.view.setBackgroundColor(colors.page);
    palette?.webContents.send('scheme', scheme);
    changed();
  }

  function setView(next) {
    if (next !== 'page') closeFind();
    view = next;
    changed();
    if (next !== 'page') window.webContents.focus();
  }

  function openFind() {
    if (!activeTab() || view !== 'page' || findOpen) return;
    findOpen = true;
    layout();
    window.webContents.send('find-open');
  }

  function closeFind() {
    if (!findOpen) return;
    findOpen = false;
    activeTab()?.contents.stopFindInPage('clearSelection');
    layout();
    window.webContents.send('find-close');
  }

  /** Writes the active page to a PDF the user picks a location for. */
  async function savePdf() {
    const tab = activeTab();
    if (!tab) return;
    const name = String(tab.title || 'page').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 150) || 'page';
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: path.join(app.getPath('downloads'), `${name}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return;
    try {
      fs.writeFileSync(filePath, await tab.contents.printToPDF({}));
      new Notification({ title: 'Saved as PDF', body: path.basename(filePath) }).show();
    } catch (error) {
      dialog.showErrorBox('Could not save PDF', error.message);
    }
  }

  function togglePalette(open = !palette.getVisible()) {
    if (!server() || view === 'setup') return;
    palette.setVisible(open);
    if (open) {
      window.contentView.addChildView(palette); // re-adding raises it above newer tabs
      layout();
      palette.webContents.focus();
      palette.webContents.send('open', scheme);
    } else {
      activeTab()?.contents.focus();
    }
  }

  function updateTray() {
    if (config.get('background') && !tray) {
      tray = new Tray(ICON);
      tray.setToolTip('Docmost');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Docmost', click: showWindow },
        { label: 'Find a page…', click: () => { showWindow(); togglePalette(true); } },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]));
      tray.on('click', showWindow);
    } else if (!config.get('background') && tray) {
      tray.destroy();
      tray = null;
    }
  }

  // ------------------------------------------------------------------- menu

  function buildMenu() {
    const tabNumbers = Array.from({ length: 9 }, (_, i) => ({
      label: `Tab ${i + 1}`,
      accelerator: `Ctrl+${i + 1}`,
      visible: false,
      acceleratorWorksWhenHidden: true,
      click: () => {
        const tab = i === 8 ? tabs.at(-1) : tabs[i];
        if (tab) activateTab(tab.id);
      },
    }));
    return Menu.buildFromTemplate([
      { label: 'New tab', accelerator: 'Ctrl+T', click: () => server() && createTab(`${server()}/home`) },
      { label: 'Close tab', accelerator: 'Ctrl+W', click: () => activeTab() && closeTab(activeId) },
      { label: 'Find a page…', accelerator: 'Ctrl+P', click: () => togglePalette() },
      { label: 'Find in page…', accelerator: 'Ctrl+F', click: () => openFind() },
      { type: 'separator' },
      { label: 'Copy page link', accelerator: 'Ctrl+Shift+C', click: () => activeTab() && clipboard.writeText(activeTab().url) },
      { label: 'Open page in browser', click: () => activeTab() && shell.openExternal(activeTab().url) },
      { label: 'Print…', accelerator: 'Ctrl+Shift+P', click: () => activeTab()?.contents.print() },
      { label: 'Save page as PDF…', accelerator: 'Ctrl+Shift+S', click: () => savePdf() },
      { type: 'separator' },
      { label: 'Zoom in', accelerator: 'Ctrl+Plus', click: () => setZoom(config.get('zoom') + 0.5) },
      { label: 'Zoom in', accelerator: 'Ctrl+=', visible: false, acceleratorWorksWhenHidden: true, click: () => setZoom(config.get('zoom') + 0.5) },
      { label: 'Zoom out', accelerator: 'Ctrl+-', click: () => setZoom(config.get('zoom') - 0.5) },
      { label: 'Actual size', accelerator: 'Ctrl+0', click: () => setZoom(0) },
      { label: 'Full screen', accelerator: 'F11', click: () => window.setFullScreen(!window.isFullScreen()) },
      { type: 'separator' },
      { label: 'Back', accelerator: 'Alt+Left', visible: false, acceleratorWorksWhenHidden: true, click: () => go(-1) },
      { label: 'Forward', accelerator: 'Alt+Right', visible: false, acceleratorWorksWhenHidden: true, click: () => go(1) },
      { label: 'Reload', accelerator: 'Ctrl+R', visible: false, acceleratorWorksWhenHidden: true, click: () => reload() },
      { label: 'Reload', accelerator: 'F5', visible: false, acceleratorWorksWhenHidden: true, click: () => reload() },
      { label: 'Reload without cache', accelerator: 'Ctrl+Shift+R', visible: false, acceleratorWorksWhenHidden: true, click: () => reload(true) },
      { label: 'Next tab', accelerator: 'Ctrl+Tab', visible: false, acceleratorWorksWhenHidden: true, click: () => stepTab(1) },
      { label: 'Previous tab', accelerator: 'Ctrl+Shift+Tab', visible: false, acceleratorWorksWhenHidden: true, click: () => stepTab(-1) },
      ...tabNumbers,
      { label: 'Settings', accelerator: 'Ctrl+,', click: () => setView(view === 'settings' ? 'page' : 'settings') },
      { label: 'Developer tools', accelerator: 'Ctrl+Shift+I', click: () => (activeTab()?.contents || window.webContents).openDevTools({ mode: 'detach' }) },
      { type: 'separator' },
      { label: 'Quit', accelerator: 'Ctrl+Q', click: () => app.quit() },
    ]);
  }

  function go(delta) {
    const tab = activeTab();
    if (!tab) return;
    tab.error = null;
    const history = tab.contents.navigationHistory;
    if (history.canGoToOffset(delta)) history.goToOffset(delta);
  }

  // ------------------------------------------------------------------ setup

  /** Checks an address before saving it. Uses a throwaway session so nothing is cached. */
  async function probe(input) {
    let origin;
    try {
      origin = normalizeServer(input);
    } catch (error) {
      return { status: 'invalid', message: error.message };
    }
    const { hostname, protocol } = new URL(origin);
    rejected.delete(hostname);
    const ses = session.fromPartition(`probe-${Date.now()}`);
    ses.setCertificateVerifyProc(makeVerifier(() => origin));
    ses.setSpellCheckerLanguages([]);
    try {
      const response = await ses.fetch(`${origin}/api/workspace/public`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(15000),
      });
      const json = await response.json().catch(() => null);
      const isDocmost =
        (response.ok && json?.success === true) ||
        /workspace not found/i.test(json?.message || '');
      return {
        status: isDocmost ? 'ok' : 'unknown',
        origin,
        name: json?.data?.name || null,
        httpStatus: response.status,
        insecure: protocol === 'http:',
      };
    } catch (error) {
      const certificate = rejected.get(hostname);
      if (certificate) return { status: 'certificate', origin, hostname, certificate };
      const code = /ERR_[A-Z_]+/.exec(String(error.message))?.[0];
      return { status: 'unreachable', origin, message: code || (error.name === 'TimeoutError' ? 'The server did not answer within 15 seconds.' : error.message) };
    }
  }

  /** Chromium remembers a refused certificate until the process ends. */
  function restart() {
    app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : {});
    app.quit();
  }

  function connect(origin, name) {
    const changedServer = origin !== server();
    closeAllTabs();
    config.set({ server: origin, workspaceName: name || null, ...(changedServer ? { tabs: [], activeTab: 0 } : {}) });
    config.flush();
    if (sessionRejected.has(new URL(origin).hostname)) return restart();
    openTabs();
    notifier.start();
  }

  function openTabs(startUrl) {
    view = 'page';
    const saved = (config.get('tabs') || []).filter((tab) => sameOrigin(tab.url, server()));
    const active = Math.min(Math.max(config.get('activeTab'), 0), saved.length - 1);
    if (!saved.length) createTab(startUrl || `${server()}/home`);
    else {
      const restored = saved.map((tab) => createTab(tab.url, { title: tab.title, load: false, background: true }));
      if (startUrl) openUrl(startUrl);
      else activateTab(restored[active].id);
    }
  }

  // -------------------------------------------------------------------- ipc

  function isOwnPage(event) {
    return event.sender === window?.webContents || event.sender === palette?.webContents;
  }

  const handlers = {
    state: () => state(),
    probe: (address) => probe(address),
    connect: async (address) => {
      // Probe again here so the renderer cannot hand over an unchecked origin.
      const result = await probe(address);
      if (result.status === 'ok' || result.status === 'unknown') connect(result.origin, result.name);
      return result;
    },
    trust: async (address) => {
      const origin = normalizeServer(address);
      const { hostname } = new URL(origin);
      const certificate = rejected.get(hostname);
      if (certificate?.pinnable) {
        config.set({ pins: { ...config.get('pins'), [hostname]: certificate.fingerprint } });
      }
      return handlers.connect(origin);
    },
    activate: (id) => activateTab(id),
    close: (id) => closeTab(id),
    move: (id, index) => moveTab(id, index),
    newTab: () => { createTab(`${server()}/home`); },
    back: () => go(-1),
    forward: () => go(1),
    reload: () => (activeTab()?.loading ? activeTab().contents.stop() : reload()),
    home: () => { if (activeTab()) loadTab(activeTab(), `${server()}/home`); },
    menu: (x, y) => { Menu.getApplicationMenu().popup({ window, x: Math.round(x), y: Math.round(y) }); },
    find: (query, opts = {}) => {
      if (!findOpen) return;
      const tab = activeTab();
      if (!tab) return;
      if (!query) tab.contents.stopFindInPage('clearSelection');
      else tab.contents.findInPage(query, { forward: opts.forward !== false, findNext: Boolean(opts.findNext), matchCase: false });
    },
    findClose: () => closeFind(),
    view: (next) => {
      if (['page', 'setup', 'settings'].includes(next)) setView(next === 'page' && !server() ? 'setup' : next);
    },
    setting: (key, value) => {
      if (!['notifications', 'background', 'spellcheck'].includes(key)) return;
      config.set({ [key]: Boolean(value) });
      if (key === 'spellcheck' && server()) applySpellcheck(appSession());
      if (key === 'background') updateTray();
      if (key === 'notifications' && value) notifier.start();
      changed();
    },
    signOut: async () => {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question',
        message: 'Sign out and clear local data?',
        detail: 'This removes the login, cache and offline copies for this server from this computer. Edits that have not reached the server yet are lost.',
        buttons: ['Sign out', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return;
      const ses = appSession();
      await api.post('/auth/logout').catch(() => {});
      closeAllTabs();
      await ses.clearData();
      config.set({ tabs: [], activeTab: 0 });
      openTabs();
    },
    palette: (open) => togglePalette(open),
    recent: () => api.recent(),
    search: (query) => api.search(String(query).slice(0, 200)),
    openPage: (page, newTab) => {
      togglePalette(false);
      const url = pageUrl(server(), page);
      const tab = activeTab();
      if (newTab || !tab) createTab(url);
      else {
        loadTab(tab, url);
        activateTab(tab.id);
      }
    },
  };

  ipcMain.handle('call', async (event, name, ...args) => {
    if (!isOwnPage(event) || !Object.hasOwn(handlers, name)) throw new Error('Not allowed');
    try {
      return { value: await handlers[name](...args) };
    } catch (error) {
      return { error: { message: error.message, status: error.status } };
    }
  });

  // Docmost has its own light/dark setting; the tab bar follows the visible page.
  ipcMain.on('page-scheme', (event, next) => {
    const tab = tabs.find((t) => t.contents === event.sender);
    if (!tab) return;
    tab.scheme = next;
    if (tab === activeTab()) setScheme(next);
  });

  // -------------------------------------------------------------- lifecycle

  const linkFrom = (argv) => argv.map((arg) => resolveLink(arg, server())).find(Boolean);

  function start(argv = []) {
    createWindow();
    if (server()) {
      openTabs(linkFrom(argv));
    } else {
      view = 'setup';
      changed();
    }
    if (argv.includes('--search')) {
      palette.webContents.once('did-finish-load', () => togglePalette(true));
    }
  }

  app.on('second-instance', (_event, argv) => {
    showWindow();
    const link = linkFrom(argv.slice(1));
    if (link) openUrl(link);
    if (argv.includes('--search')) togglePalette(true);
  });

  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => config.flush());
  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(() => {
    session.defaultSession.setSpellCheckerLanguages([]);
    Menu.setApplicationMenu(buildMenu());
    updateTray();
    start(process.argv.slice(1));
    if (server()) notifier.start();

    // Retry failed pages by themselves once the network is back (VPN, suspend, Wi-Fi).
    let wasOnline = net.isOnline();
    setInterval(() => {
      const online = net.isOnline();
      if (online && !wasOnline) for (const tab of tabs) if (tab.error) loadTab(tab);
      wasOnline = online;
    }, 5000);
  });
}
