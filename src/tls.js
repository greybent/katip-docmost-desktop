'use strict';
// Chromium ignores the system CA store on Linux, so a server certificate issued
// by an internal CA fails even when the machine trusts that CA. For that one
// error we verify again in Node, using the system bundle, and
// only accept if it sees the exact certificate Chromium was shown.
const fs = require('node:fs');
const tls = require('node:tls');

const BUNDLES = [
  process.env.SSL_CERT_FILE,
  '/etc/pki/tls/certs/ca-bundle.crt', // Fedora, RHEL, AlmaLinux
  '/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem',
  '/etc/ssl/certs/ca-certificates.crt', // Debian, Ubuntu, Arch
  '/etc/ssl/ca-bundle.pem', // openSUSE
].filter(Boolean);

const ERR_NAME = -200;
const ERR_AUTHORITY = -202;
const USE_CHROMIUM = -3;
const ACCEPT = 0;

/** Read fresh each time: it only happens on errors, and picks up a CA added meanwhile. */
function systemBundle() {
  for (const file of BUNDLES) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {}
  }
  return null;
}

/** Electron gives "sha256/<base64>", Node gives "AA:BB:..". Compare as plain hex. */
function toHex(fingerprint) {
  const text = String(fingerprint || '');
  if (text.startsWith('sha256/')) return Buffer.from(text.slice(7), 'base64').toString('hex');
  return text.replace(/:/g, '').toLowerCase();
}

function trustedBySystem(hostname, port, expectedHex) {
  const ca = systemBundle();
  if (!ca) return Promise.resolve(false);
  return new Promise((resolve) => {
    const isIp = /^[\d.]+$|:/.test(hostname);
    const socket = tls.connect({
      host: hostname.replace(/^\[|\]$/g, ''),
      port,
      ca,
      rejectUnauthorized: true,
      ...(isIp ? {} : { servername: hostname }),
    });
    const finish = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(8000, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('secureConnect', () => {
      finish(socket.authorized && toHex(socket.getPeerCertificate().fingerprint256) === expectedHex);
    });
  });
}

/**
 * @param getPins   () => ({ hostname: hex })
 * @param getPort   (hostname) => port the app uses for that host
 * @param onReject  (hostname, details) => void, so setup can offer to trust it
 */
function certificateVerifier({ getPins, getPort, onReject = () => {} }) {
  return async (request, callback) => {
    if (request.errorCode === 0) return callback(USE_CHROMIUM);
    const hex = toHex(request.certificate.fingerprint);
    try {
      if (request.errorCode === ERR_AUTHORITY || request.errorCode === ERR_NAME) {
        if (getPins()[request.hostname] === hex) return callback(ACCEPT);
      }
      if (
        request.errorCode === ERR_AUTHORITY &&
        (await trustedBySystem(request.hostname, getPort(request.hostname), hex))
      ) {
        return callback(ACCEPT);
      }
    } catch {}
    onReject(request.hostname, {
      fingerprint: hex,
      reason: request.verificationResult,
      pinnable: request.errorCode === ERR_AUTHORITY || request.errorCode === ERR_NAME,
      subject: request.certificate.subjectName,
      issuer: request.certificate.issuerName,
      validTo: request.certificate.validExpiry * 1000,
    });
    callback(USE_CHROMIUM);
  };
}

module.exports = { certificateVerifier, toHex };
