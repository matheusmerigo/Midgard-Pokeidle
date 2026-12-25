import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { deriveCrxId, verifyAndExtractCrxZip } from '../src/main/extensions/crx';
import { validateManifest } from '../src/main/extensions/manifest';

test('Extension manifests require a supported format, version and name', (t) => {
  t.mock.method(fs, 'lstatSync', () => ({ isFile: () => true, size: 100 }));
  let contents = '{}';
  t.mock.method(fs, 'readFileSync', () => contents);
  for (contents of ['{}', 'null', '{"manifest_version":3,"name":"Demo"}']) {
    assert.throws(() => validateManifest('fixture'));
  }
  contents = JSON.stringify({ manifest_version: 3, name: 'Demo', version: '1' });
  validateManifest('fixture');
});

function encodeVarint(num: number): Buffer {
  const bytes: number[] = [];
  let n = num;
  do {
    let b = n & 0x7f;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    bytes.push(b);
  } while (n > 0);
  return Buffer.from(bytes);
}

function protoBytesField(fieldNum: number, payload: Buffer): Buffer {
  const tag = encodeVarint(fieldNum * 8 + 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

function crxIdToRaw16(extId: string): Buffer {
  const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) {
    const hi = extId.charCodeAt(i * 2) - 97;
    const lo = extId.charCodeAt(i * 2 + 1) - 97;
    out[i] = (hi << 4) | lo;
  }
  return out;
}

function buildSignedCrx3(zipBuffer: Buffer, ec = false): { crx: Buffer; extId: string } {
  const pair = ec
    ? crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' });
  const privateKey = pair.privateKey;
  const extId = deriveCrxId(publicKey);
  const signedHeaderData = protoBytesField(1, crxIdToRaw16(extId));
  const signedLen = Buffer.alloc(4);
  signedLen.writeUInt32LE(signedHeaderData.length, 0);

  const signer = crypto.createSign('SHA256');
  signer.update(Buffer.from('CRX3 SignedData\0', 'ascii'));
  signer.update(signedLen);
  signer.update(signedHeaderData);
  signer.update(zipBuffer);
  signer.end();
  const signature = signer.sign(privateKey);

  const proof = Buffer.concat([protoBytesField(1, publicKey), protoBytesField(2, signature)]);
  const header = Buffer.concat([
    protoBytesField(ec ? 3 : 2, proof),
    protoBytesField(10000, signedHeaderData),
  ]);

  const preamble = Buffer.alloc(12);
  preamble.write('Cr24', 0, 'ascii');
  preamble.writeUInt32LE(3, 4);
  preamble.writeUInt32LE(header.length, 8);

  return { crx: Buffer.concat([preamble, header, zipBuffer]), extId };
}

test('CRX3: accepts valid signed archive and rejects wrong ID or tampered payload', () => {
  const zip = new AdmZip();
  zip.addFile(
    'manifest.json',
    Buffer.from(JSON.stringify({ name: 'Test', manifest_version: 3, version: '1.0' })),
  );
  const zipBuf = zip.toBuffer();

  const { crx, extId } = buildSignedCrx3(zipBuf);
  const extracted = verifyAndExtractCrxZip(crx, extId);
  assert.deepEqual(extracted, zipBuf);

  assert.throws(() => verifyAndExtractCrxZip(crx, 'a'.repeat(32)));

  const tampered = Buffer.from(crx);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => verifyAndExtractCrxZip(tampered, extId));

  assert.throws(() => verifyAndExtractCrxZip(zipBuf, extId));
});

test('CRX3: verifies an ECDSA-signed extension', () => {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from('{"manifest_version":3,"version":"1","name":"Example"}'));
  const archive = zip.toBuffer();
  const { crx, extId } = buildSignedCrx3(archive, true);
  assert.deepEqual(verifyAndExtractCrxZip(crx, extId), archive);
});
