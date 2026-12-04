#!/usr/bin/env node
// Signs and verifies gate-module OTA images (ECDSA P-256 / SHA-256).
//
//   node sign-firmware.mjs sign   --key <private.pem> --bin build/gate-module-X.Y.Z.bin
//   node sign-firmware.mjs verify --pub <public.pem | public.hex | hex> --bin build/gate-module-X.Y.Z.bin
//   node sign-firmware.mjs pubhex --key <private.pem | public.pem>
//   node sign-firmware.mjs check  --bin build/gate-module-X.Y.Z.bin
//
// `sign` also refuses a private key that does not correspond to one of the two
// public keys embedded in ../ota_pubkeys.h (a module would reject the result);
// `--skip-key-check` disables that, for tests only. `check` runs just the image
// checks below (used by CI on the freshly built binary).
//
// The signed message is the ASCII text (no trailing newline):
//   vigilia-gate-ota-v1\n<version>\n<sha256 of the .bin, lowercase hex>
// and the signature is ECDSA over the SHA-256 of that message, DER encoded, then
// base64 (standard alphabet, one line). Binding the version into the message
// stops an old signed image from being re-labelled as a newer version.
//
// Before signing, the image is checked: ESP image magic 0xE9, size within
// [100 KiB, 0x1E0000] (the OTA slot) and the embedded marker
// `VIGILIA_FW=<version>` equal to the version in the file name; otherwise it
// refuses to sign.
//
// Encrypted PKCS#8 private keys are supported: the passphrase is read from the
// environment variable VIGILIA_OTA_KEY_PASSPHRASE if set, else asked on the TTY
// without echo. Unencrypted keys keep working unchanged.
//
// Node 22, no dependencies. The private key never leaves the --key file.

import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MESSAGE_PREFIX = 'vigilia-gate-ota-v1\n';
export const PASSPHRASE_ENV = 'VIGILIA_OTA_KEY_PASSPHRASE';
export const MIN_IMAGE_BYTES = 100 * 1024;
export const MAX_IMAGE_BYTES = 0x1e0000;
const IMAGE_MAGIC = 0xe9;
const MARKER = /VIGILIA_FW=(\d+\.\d+\.\d+)/g;
const BIN_NAME = /^gate-module-(\d+\.\d+\.\d+)\.bin$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const POINT_HEX = /^04[0-9a-f]{128}$/i;

export function versionFromBinName(binPath) {
  const match = BIN_NAME.exec(basename(binPath));
  if (!match) {
    throw new Error(`file name must be gate-module-<major>.<minor>.<patch>.bin, got '${basename(binPath)}'`);
  }
  return match[1];
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function buildSignedMessage(version, sha256) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`invalid version '${version}'`);
  if (!SHA256_HEX.test(sha256)) throw new Error('sha256 must be 64 lowercase hex chars');
  return Buffer.from(`${MESSAGE_PREFIX}${version}\n${sha256}`, 'ascii');
}

function assertP256(key) {
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('key must be an ECDSA P-256 (prime256v1) key');
  }
  return key;
}

export function isEncryptedPem(pemText) {
  return pemText.includes('BEGIN ENCRYPTED PRIVATE KEY') || /Proc-Type:\s*4,ENCRYPTED/.test(pemText);
}

export function loadPrivateKey(pemText, passphrase) {
  const key = passphrase === undefined ? pemText : { key: pemText, passphrase };
  return assertP256(createPrivateKey(key));
}

// Reads a line from the TTY without echoing it.
export function promptHidden(question, input = process.stdin, output = process.stderr) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY) {
      reject(new Error(`the key is encrypted: set ${PASSPHRASE_ENV} or run from a terminal`));
      return;
    }
    output.write(question);
    let text = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const finish = (error) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', onData);
      output.write('\n');
      if (error) reject(error);
      else resolve(text);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
        else text += ch;
      }
    };
    input.on('data', onData);
  });
}

// Loads a private key from PEM text, asking for the passphrase only if encrypted.
export async function loadPrivateKeyFromText(pemText, env = process.env, prompt = promptHidden) {
  if (!isEncryptedPem(pemText)) return loadPrivateKey(pemText);
  const passphrase = env[PASSPHRASE_ENV] ?? (await prompt('Key passphrase (hidden): '));
  return loadPrivateKey(pemText, passphrase);
}

// Throws unless `bytes` looks like a gate-module image for `version`.
export function checkImage(bytes, version) {
  if (bytes.length < MIN_IMAGE_BYTES || bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`image is ${bytes.length} bytes; must be between ${MIN_IMAGE_BYTES} and ${MAX_IMAGE_BYTES} (0x1E0000)`);
  }
  if (bytes[0] !== IMAGE_MAGIC) {
    throw new Error(`not an ESP32 app image (first byte 0x${bytes[0].toString(16)}, expected 0xe9)`);
  }
  const markers = new Set([...bytes.toString('latin1').matchAll(MARKER)].map((m) => m[1]));
  if (markers.size === 0) {
    throw new Error('the image has no VIGILIA_FW=<version> marker');
  }
  if (markers.size !== 1 || !markers.has(version)) {
    throw new Error(`embedded marker VIGILIA_FW=${[...markers].join(',')} does not match the file name version ${version}`);
  }
}

// Accepts a PEM public key or the 65-byte uncompressed point as hex (130 chars).
export function loadPublicKey(text) {
  const trimmed = text.trim();
  if (POINT_HEX.test(trimmed)) {
    const raw = Buffer.from(trimmed, 'hex');
    const jwk = { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33, 65).toString('base64url') };
    return assertP256(createPublicKey({ key: jwk, format: 'jwk' }));
  }
  return assertP256(createPublicKey(trimmed));
}

export function publicKeyHex(key) {
  const jwk = (key.type === 'private' ? createPublicKey(key) : key).export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('hex');
}

export function signImage(privateKey, version, sha256) {
  const signature = sign('sha256', buildSignedMessage(version, sha256), { key: privateKey, dsaEncoding: 'der' });
  return signature.toString('base64');
}

export function verifyImage(publicKey, version, sha256, signatureBase64) {
  const text = signatureBase64.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0 || text.length > 128) return false;
  try {
    return verify('sha256', buildSignedMessage(version, sha256), { key: publicKey, dsaEncoding: 'der' }, Buffer.from(text, 'base64'));
  } catch {
    return false;
  }
}

const BOOLEAN_FLAGS = new Set(['--skip-key-check']);

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; ) {
    const name = argv[i];
    if (BOOLEAN_FLAGS.has(name)) {
      flags[name.slice(2)] = true;
      i += 1;
      continue;
    }
    if (!name.startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad arguments near '${name}'`);
    flags[name.slice(2)] = argv[i + 1];
    i += 2;
  }
  return flags;
}

// The uncompressed public points (hex) listed in ota_pubkeys.h, in file order.
export function embeddedPublicKeys(headerText) {
  return [...headerText.matchAll(/OTA_PUBKEY_\w+\[OTA_PUBKEY_BYTES\] = \{([^}]*)\}/g)].map((m) =>
    [...m[1].matchAll(/0x([0-9a-fA-F]{2})/g)].map((b) => b[1].toLowerCase()).join(''),
  );
}

export function privateKeyMatchesEmbedded(privateKey, headerText) {
  return embeddedPublicKeys(headerText).includes(publicKeyHex(privateKey));
}

const DEFAULT_HEADER = fileURLToPath(new URL('../ota_pubkeys.h', import.meta.url));

function need(flags, name) {
  if (!flags[name]) throw new Error(`missing --${name}`);
  return flags[name];
}

export async function main(argv, out = console) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  if (command === 'sign') {
    const binPath = need(flags, 'bin');
    const version = versionFromBinName(binPath);
    const image = readFileSync(binPath);
    checkImage(image, version);
    const sha256 = sha256Hex(image);
    const privateKey = await loadPrivateKeyFromText(readFileSync(need(flags, 'key'), 'utf8'));
    if (!flags['skip-key-check'] && !privateKeyMatchesEmbedded(privateKey, readFileSync(flags.header ?? DEFAULT_HEADER, 'utf8'))) {
      throw new Error('this private key does not match any public key in ota_pubkeys.h: a module would reject the signature');
    }
    const signature = signImage(privateKey, version, sha256);
    writeFileSync(`${binPath}.sig`, `${signature}\n`);
    out.log(`version:   ${version}`);
    out.log(`sha256:    ${sha256}`);
    out.log(`signature: ${signature}`);
    out.log(`written:   ${binPath}.sig`);
    return 0;
  }

  if (command === 'verify') {
    const binPath = need(flags, 'bin');
    const pubArg = need(flags, 'pub');
    const version = versionFromBinName(binPath);
    const sha256 = sha256Hex(readFileSync(binPath));
    const publicKey = loadPublicKey(existsSync(pubArg) ? readFileSync(pubArg, 'utf8') : pubArg);
    const ok = verifyImage(publicKey, version, sha256, readFileSync(`${binPath}.sig`, 'utf8'));
    out.log(ok ? `OK: signature valid for ${version} (${sha256})` : `FAIL: signature does not verify for ${version} (${sha256})`);
    return ok ? 0 : 1;
  }

  if (command === 'check') {
    const binPath = need(flags, 'bin');
    const version = versionFromBinName(binPath);
    const image = readFileSync(binPath);
    checkImage(image, version);
    out.log(`OK: ${basename(binPath)} is a valid gate-module image (${image.length} bytes, marker ${version})`);
    return 0;
  }

  if (command === 'pubhex') {
    const pem = readFileSync(need(flags, 'key'), 'utf8');
    const key = pem.includes('PRIVATE KEY') ? await loadPrivateKeyFromText(pem) : loadPublicKey(pem);
    out.log(publicKeyHex(key));
    return 0;
  }

  out.error('usage: sign-firmware.mjs sign --key <pem> --bin <bin> | verify --pub <pem|hex> --bin <bin> | pubhex --key <pem> | check --bin <bin>');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 2;
  }
}
