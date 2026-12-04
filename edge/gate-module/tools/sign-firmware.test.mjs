import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, verify as cryptoVerify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildSignedMessage,
  loadPublicKey,
  publicKeyHex,
  signImage,
  verifyImage,
  checkImage,
  embeddedPublicKeys,
  privateKeyMatchesEmbedded,
  isEncryptedPem,
  loadPrivateKeyFromText,
  MAX_IMAGE_BYTES,
  PASSPHRASE_ENV,
  versionFromBinName,
} from './sign-firmware.mjs';
import { checkPartitions, decodePartitionTable } from './check-partitions.mjs';

const TOOL = fileURLToPath(new URL('./sign-firmware.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'gate-sign-'));
after(() => rmSync(dir, { recursive: true, force: true }));

// A plausible app image: 0xE9 magic, padding, the version marker, `fill` content.
function fakeImage(version, fill = 7, size = 128 * 1024) {
  const image = Buffer.alloc(size, fill);
  image[0] = 0xe9;
  image.write('VIGILIA_FW=' + version + '\0', 1000, 'latin1');
  return image;
}
function ephemeral() {
  return generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
}
function run(...args) {
  return spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
}
const SHA = createHash('sha256').update('image').digest('hex');

describe('signed message', () => {
  it('has the exact bytes the firmware hashes', () => {
    const message = buildSignedMessage('1.2.3', SHA);
    assert.equal(message.toString('latin1'), `vigilia-gate-ota-v1\n1.2.3\n${SHA}`);
    assert.notEqual(message.at(-1), 0x0a);
  });
  it('rejects uppercase digests and bad versions', () => {
    assert.throws(() => buildSignedMessage('1.2.3', SHA.toUpperCase()));
    assert.throws(() => buildSignedMessage('1.2', SHA));
  });
  it('derives the version from the file name only', () => {
    assert.equal(versionFromBinName('/x/y/gate-module-10.0.7.bin'), '10.0.7');
    assert.throws(() => versionFromBinName('firmware.bin'));
    assert.throws(() => versionFromBinName('gate-module-1.0.bin'));
  });
});

describe('sign / verify primitives', () => {
  const { privateKey, publicKey } = ephemeral();
  const signature = signImage(privateKey, '1.1.0', SHA);

  it('produces a DER signature in base64 within the firmware limits', () => {
    const der = Buffer.from(signature, 'base64');
    assert.equal(der[0], 0x30);
    assert.equal(der[1] + 2, der.length);
    assert.ok(der.length >= 68 && der.length <= 72, `der length ${der.length}`);
    assert.ok(signature.length <= 128);
    assert.equal(signature.length % 4, 0);
  });
  it('verifies, and ties the signature to version and digest', () => {
    assert.equal(verifyImage(publicKey, '1.1.0', SHA, signature), true);
    assert.equal(verifyImage(publicKey, '1.1.1', SHA, signature), false, 'relabelled version');
    assert.equal(verifyImage(publicKey, '1.1.0', createHash('sha256').update('other').digest('hex'), signature), false);
  });
  it('rejects another key and malformed signatures', () => {
    assert.equal(verifyImage(ephemeral().publicKey, '1.1.0', SHA, signature), false);
    assert.equal(verifyImage(publicKey, '1.1.0', SHA, 'not base64!'), false);
    assert.equal(verifyImage(publicKey, '1.1.0', SHA, ''), false);
  });
  it('round-trips the 65-byte point used in ota_pubkeys.h', () => {
    const hex = publicKeyHex(publicKey);
    assert.match(hex, /^04[0-9a-f]{128}$/);
    assert.equal(verifyImage(loadPublicKey(hex), '1.1.0', SHA, signature), true);
  });
  it('matches a plain node:crypto verification of the documented message', () => {
    const message = Buffer.from(`vigilia-gate-ota-v1\n1.1.0\n${SHA}`, 'ascii');
    assert.equal(cryptoVerify('sha256', message, { key: publicKey, dsaEncoding: 'der' }, Buffer.from(signature, 'base64')), true);
  });
  it('refuses keys that are not P-256', () => {
    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    assert.throws(() => loadPublicKey(p384.publicKey.export({ type: 'spki', format: 'pem' })));
  });
});

describe('command line', () => {
  const { privateKey, publicKey } = ephemeral();
  const keyPath = join(dir, 'private.pem');
  const pubPath = join(dir, 'public.pem');
  const binPath = join(dir, 'gate-module-1.1.0.bin');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(binPath, fakeImage('1.1.0', 7));

  it('sign writes <bin>.sig and prints version, sha256 and signature', () => {
    const result = run('sign', '--skip-key-check', '--key', keyPath, '--bin', binPath);
    assert.equal(result.status, 0, result.stderr);
    const sig = readFileSync(`${binPath}.sig`, 'utf8');
    assert.match(sig, /^[A-Za-z0-9+/]+={0,2}\n$/);
    assert.ok(result.stdout.includes(sig.trim()));
    assert.ok(result.stdout.includes(createHash('sha256').update(fakeImage('1.1.0', 7)).digest('hex')));
  });
  it('verify accepts a PEM file and a hex string', () => {
    assert.equal(run('verify', '--pub', pubPath, '--bin', binPath).status, 0);
    assert.equal(run('verify', '--pub', publicKeyHex(publicKey), '--bin', binPath).status, 0);
  });
  it('pubhex prints the point of a private key', () => {
    const result = run('pubhex', '--key', keyPath);
    assert.equal(result.stdout.trim(), publicKeyHex(publicKey));
  });
  it('verify fails after the binary is tampered with', () => {
    writeFileSync(binPath, fakeImage('1.1.0', 8));
    const result = run('verify', '--pub', pubPath, '--bin', binPath);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /FAIL/);
  });
  it('verify fails with the wrong key and sign rejects a bad file name', () => {
    writeFileSync(binPath, fakeImage('1.1.0', 7));
    assert.equal(run('verify', '--pub', publicKeyHex(ephemeral().publicKey), '--bin', binPath).status, 1);
    const badName = join(dir, 'firmware.bin');
    writeFileSync(badName, fakeImage('1.1.0'));
    assert.equal(run('sign', '--skip-key-check', '--key', keyPath, '--bin', badName).status, 2);
  });
});

describe('documented artifacts', () => {
  it('the published test vector verifies with the tool', () => {
    const vector = JSON.parse(readFileSync(fileURLToPath(new URL('./ota-test-vector.json', import.meta.url)), 'utf8'));
    assert.equal(vector.message, `vigilia-gate-ota-v1\n${vector.version}\n${vector.sha256}`);
    const key = loadPublicKey(vector.publicKeyHex);
    assert.equal(verifyImage(key, vector.version, vector.sha256, vector.signature), true);
    assert.equal(verifyImage(key, '1.1.1', vector.sha256, vector.signature), false);
  });

  it('ota_pubkeys.h embeds two distinct valid P-256 public points', () => {
    const header = readFileSync(fileURLToPath(new URL('../ota_pubkeys.h', import.meta.url)), 'utf8');
    const arrays = [...header.matchAll(/OTA_PUBKEY_(\w+)\[OTA_PUBKEY_BYTES\] = \{([^}]*)\}/g)];
    assert.deepEqual(arrays.map((m) => m[1]), ['PRIMARY', 'BACKUP']);
    const hexes = arrays.map((m) => [...m[2].matchAll(/0x([0-9a-f]{2})/g)].map((b) => b[1]).join(''));
    for (const hex of hexes) {
      assert.equal(hex.length, 130);
      assert.doesNotThrow(() => loadPublicKey(hex));
    }
    assert.notEqual(hexes[0], hexes[1]);
  });
});

describe('image checks before signing', () => {
  it('accepts a good image and rejects bad magic, size and marker', () => {
    assert.doesNotThrow(() => checkImage(fakeImage('1.1.0'), '1.1.0'));
    const badMagic = fakeImage('1.1.0');
    badMagic[0] = 0x00;
    assert.throws(() => checkImage(badMagic, '1.1.0'), /magic|app image/);
    assert.throws(() => checkImage(fakeImage('1.1.0', 7, 100 * 1024 - 1), '1.1.0'), /bytes/);
    assert.doesNotThrow(() => checkImage(fakeImage('1.1.0', 7, 100 * 1024), '1.1.0'));
    assert.doesNotThrow(() => checkImage(fakeImage('1.1.0', 7, MAX_IMAGE_BYTES), '1.1.0'));
    assert.throws(() => checkImage(fakeImage('1.1.0', 7, MAX_IMAGE_BYTES + 1), '1.1.0'), /bytes/);
    assert.throws(() => checkImage(fakeImage('1.1.1'), '1.1.0'), /does not match/);
    const noMarker = Buffer.alloc(128 * 1024, 7);
    noMarker[0] = 0xe9;
    assert.throws(() => checkImage(noMarker, '1.1.0'), /no VIGILIA_FW/);
    const two = fakeImage('1.1.0');
    two.write('VIGILIA_FW=1.0.0\0', 5000, 'latin1');
    assert.throws(() => checkImage(two, '1.1.0'), /does not match/);
  });
  it('the CLI refuses to sign a mismatched image and writes no .sig', () => {
    const { privateKey } = ephemeral();
    const keyPath = join(dir, 'k2.pem');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const bin = join(dir, 'gate-module-2.0.0.bin');
    writeFileSync(bin, fakeImage('1.1.0'));
    const result = run('sign', '--skip-key-check', '--key', keyPath, '--bin', bin);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /does not match/);
    assert.throws(() => readFileSync(bin + '.sig'));
  });
});

describe('encrypted private keys', () => {
  const { privateKey, publicKey } = ephemeral();
  const encrypted = privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'correct horse' });
  const keyPath = join(dir, 'enc.pem');
  writeFileSync(keyPath, encrypted);

  it('is detected, and unencrypted keys are not', () => {
    assert.equal(isEncryptedPem(encrypted), true);
    assert.equal(isEncryptedPem(privateKey.export({ type: 'pkcs8', format: 'pem' })), false);
  });
  it('loads with the passphrase from the environment or from a prompt', async () => {
    const fromEnv = await loadPrivateKeyFromText(encrypted, { [PASSPHRASE_ENV]: 'correct horse' }, () => assert.fail('no prompt'));
    assert.equal(fromEnv.type, 'private');
    const fromPrompt = await loadPrivateKeyFromText(encrypted, {}, async () => 'correct horse');
    assert.equal(fromPrompt.type, 'private');
  });
  it('fails with a wrong passphrase', async () => {
    await assert.rejects(loadPrivateKeyFromText(encrypted, { [PASSPHRASE_ENV]: 'nope' }));
  });
  it('the CLI signs with an encrypted key via the environment variable', () => {
    const bin = join(dir, 'gate-module-1.1.0.bin');
    writeFileSync(bin, fakeImage('1.1.0', 9));
    const env = { ...process.env, [PASSPHRASE_ENV]: 'correct horse' };
    const ok = spawnSync(process.execPath, [TOOL, 'sign', '--skip-key-check', '--key', keyPath, '--bin', bin], { encoding: 'utf8', env });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(run('verify', '--pub', publicKeyHex(publicKey), '--bin', bin).status, 0);
    const wrong = spawnSync(process.execPath, [TOOL, 'sign', '--skip-key-check', '--key', keyPath, '--bin', bin], {
      encoding: 'utf8',
      env: { ...process.env, [PASSPHRASE_ENV]: 'wrong' },
    });
    assert.equal(wrong.status, 2);
  });
  it('without a TTY or the variable it refuses instead of hanging', () => {
    const bin = join(dir, 'gate-module-1.1.0.bin');
    const env = { ...process.env };
    delete env[PASSPHRASE_ENV];
    const result = spawnSync(process.execPath, [TOOL, 'sign', '--skip-key-check', '--key', keyPath, '--bin', bin], { encoding: 'utf8', env, input: '' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /encrypted/);
  });
});

describe('boot self-test vector', () => {
  it('ota_selftest_vector.h holds a valid and an invalid signature for a throwaway key', () => {
    const header = readFileSync(fileURLToPath(new URL('../ota_selftest_vector.h', import.meta.url)), 'utf8');
    const text = (name) => new RegExp(name + '\\[\\] = "([^"]+)"').exec(header)[1];
    const point = [...header.match(/SELFTEST_PUBKEY\[65\] = \{([^}]*)\}/)[1].matchAll(/0x([0-9a-f]{2})/g)].map((m) => m[1]).join('');
    const key = loadPublicKey(point);
    const version = text('SELFTEST_VERSION');
    const sha = text('SELFTEST_SHA256');
    assert.equal(verifyImage(key, version, sha, text('SELFTEST_SIGNATURE_VALID')), true);
    assert.equal(verifyImage(key, version, sha, text('SELFTEST_SIGNATURE_INVALID')), false);
    const prod = readFileSync(fileURLToPath(new URL('../ota_pubkeys.h', import.meta.url)), 'utf8');
    assert.ok(!prod.includes(point.slice(2, 40)), 'test key must not be a production key');
  });
});

describe('key check and check subcommand', () => {
  const { privateKey } = ephemeral();
  const keyPath = join(dir, 'k3.pem');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));

  it('embeddedPublicKeys reads both production points from ota_pubkeys.h', () => {
    const header = readFileSync(fileURLToPath(new URL('../ota_pubkeys.h', import.meta.url)), 'utf8');
    const keys = embeddedPublicKeys(header);
    assert.equal(keys.length, 2);
    for (const hex of keys) assert.match(hex, /^04[0-9a-f]{128}$/);
  });
  it('privateKeyMatchesEmbedded accepts only a key listed in the header', () => {
    const header = `inline constexpr uint8_t OTA_PUBKEY_PRIMARY[OTA_PUBKEY_BYTES] = {${publicKeyHex(privateKey)
      .match(/../g)
      .map((b) => '0x' + b)
      .join(', ')}};`;
    assert.equal(privateKeyMatchesEmbedded(privateKey, header), true);
    assert.equal(privateKeyMatchesEmbedded(ephemeral().privateKey, header), false);
  });
  it('sign refuses a key that is not one of the embedded public keys', () => {
    const bin = join(dir, 'gate-module-4.0.0.bin');
    writeFileSync(bin, fakeImage('4.0.0', 3));
    const result = run('sign', '--key', keyPath, '--bin', bin);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /does not match any public key/);
    assert.throws(() => readFileSync(bin + '.sig'));
  });
  it('sign accepts it when the header lists the key (--header override)', () => {
    const header = join(dir, 'header.h');
    writeFileSync(
      header,
      `inline constexpr uint8_t OTA_PUBKEY_PRIMARY[OTA_PUBKEY_BYTES] = {${publicKeyHex(privateKey)
        .match(/../g)
        .map((b) => '0x' + b)
        .join(', ')}};`,
    );
    const bin = join(dir, 'gate-module-4.0.0.bin');
    assert.equal(run('sign', '--key', keyPath, '--header', header, '--bin', bin).status, 0);
  });
  it('check validates magic, size and marker without any key', () => {
    const good = join(dir, 'gate-module-3.0.0.bin');
    writeFileSync(good, fakeImage('3.0.0'));
    assert.equal(run('check', '--bin', good).status, 0);
    const bad = join(dir, 'gate-module-3.0.1.bin');
    writeFileSync(bad, fakeImage('3.0.0'));
    const result = run('check', '--bin', bad);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /does not match/);
  });
});

describe('partition table check', () => {
  const entry = (name, type, subtype, offset, size) => {
    const b = Buffer.alloc(32);
    b[0] = 0xaa;
    b[1] = 0x50;
    b[2] = type;
    b[3] = subtype;
    b.writeUInt32LE(offset, 4);
    b.writeUInt32LE(size, 8);
    b.write(name, 12, 'latin1');
    return b;
  };
  const good = () => [
    entry('nvs', 1, 2, 0x9000, 0x5000),
    entry('otadata', 1, 0, 0xe000, 0x2000),
    entry('app0', 0, 0x10, 0x10000, 0x1e0000),
    entry('app1', 0, 0x11, 0x1f0000, 0x1e0000),
    entry('cfg', 1, 2, 0x3d0000, 0x10000),
  ];
  it('accepts the required layout and rejects deviations', () => {
    assert.deepEqual(checkPartitions(decodePartitionTable(Buffer.concat(good()))), []);
    const noCfg = good().slice(0, 4);
    assert.match(checkPartitions(decodePartitionTable(Buffer.concat(noCfg)))[0], /missing partition 'cfg'/);
    const small = good();
    small[2] = entry('app0', 0, 0x10, 0x10000, 0x140000);
    assert.match(checkPartitions(decodePartitionTable(Buffer.concat(small)))[0], /app0: size/);
    const moved = good();
    moved[4] = entry('cfg', 1, 2, 0x3e0000, 0x10000);
    assert.match(checkPartitions(decodePartitionTable(Buffer.concat(moved)))[0], /cfg: offset/);
  });
  it('partitions.csv in the repo declares the same layout', () => {
    const csv = readFileSync(fileURLToPath(new URL('../partitions.csv', import.meta.url)), 'utf8');
    const rows = csv.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).map((l) => l.split(',').map((c) => c.trim()));
    const byName = Object.fromEntries(rows.map((r) => [r[0], r]));
    assert.deepEqual(Object.keys(byName), ['nvs', 'otadata', 'app0', 'app1', 'cfg']);
    assert.equal(parseInt(byName.cfg[3], 16), 0x3d0000);
    assert.equal(parseInt(byName.app1[4], 16), 0x1e0000);
  });
});
