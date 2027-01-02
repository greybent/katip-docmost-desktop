# Docmost Desktop

Unofficial Linux desktop client for a self-hosted [Docmost](https://docmost.com) server. Docmost's own editor runs inside a native window, so pages, comments, real-time editing and SSO work as they do in the browser.

## Install

Fedora, RHEL, AlmaLinux:

    sudo dnf install ./docmost-desktop-1.0.0.x86_64.rpm

On first start, enter your server address and sign in.

## Shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+P | Find a page (Ctrl+Enter opens it in a new tab) |
| Ctrl+F | Find in page (Enter / Shift+Enter for next / previous match) |
| Ctrl+T / Ctrl+W | New tab / close tab |
| Ctrl+Tab, Ctrl+1 to 9 | Switch tabs |
| Alt+Left / Alt+Right | Back / forward |
| Ctrl+Shift+C | Copy page link |
| Ctrl+Shift+P | Print |
| Ctrl+Shift+S | Save page as PDF |
| Ctrl+, | Settings |

Docmost's own shortcuts, such as Ctrl+K for search, are unchanged.

## Command line and links

    docmost-desktop --search                      # open the page finder
    docmost-desktop https://wiki.example.com/...  # open a page from your server
    xdg-open docmost://s/general/p/my-page-abc123

For a system-wide shortcut, assign `docmost-desktop --search` under GNOME Settings > Keyboard > Custom Shortcuts.

## Certificates

Certificates from an internal CA work once the CA is in the system trust store:

    sudo cp my-ca.crt /etc/pki/ca-trust/source/anchors/ && sudo update-ca-trust

A self-signed certificate can be trusted during setup after comparing its fingerprint. Only that exact certificate is accepted, so a renewed one has to be confirmed again.

## Limits

- Opening pages needs a connection to the server; there is no offline mode.
- HTTP basic auth and TLS client certificates in front of Docmost are not supported.
- "Keep running" shows a tray icon only if the desktop has one. GNOME needs the AppIndicator extension; without it, start the app again to bring the window back.
- No automatic updates. Rebuild now and then to pick up Chromium security fixes.

## Build

Needs Node.js 22 or later and `rpm-build`.

    npm install
    npm start        # run from source
    npm test
    npm run dist     # RPM and AppImage in dist/

To update Electron, change its version in `package.json`, then `npm install && npm run dist`.

Settings are in `~/.config/Docmost Desktop/config.json`.
