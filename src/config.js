'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  server: null,
  workspaceName: null,
  pins: {}, // hostname -> sha256 fingerprint of a certificate the user accepted
  tabs: [],
  activeTab: 0,
  bounds: { width: 1280, height: 840 },
  maximized: false,
  zoom: 0,
  notifications: true,
  background: false,
  spellcheck: false,
};

class Config {
  constructor(file) {
    this.file = file;
    this.timer = null;
    let stored = {};
    try {
      stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // Keep the unreadable file so nothing is silently lost.
        try { fs.renameSync(file, `${file}.broken`); } catch {}
      }
    }
    this.data = { ...structuredClone(DEFAULTS), ...stored };
  }

  get(key) {
    return this.data[key];
  }

  set(patch) {
    Object.assign(this.data, patch);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }

  flush() {
    clearTimeout(this.timer);
    const temp = `${this.file}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }
}

module.exports = { Config, DEFAULTS };
