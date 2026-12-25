import crypto from 'node:crypto';

const CRX_ID_RE = /^[a-p]{32}$/;
const CRX3_SIGNED_DATA_PREFIX = Buffer.from('CRX3 SignedData\0', 'ascii');

interface CrxKeyProof {
  publicKey: Buffer;
  signature: Buffer;
}

interface Crx3Header {
  rsaProofs: CrxKeyProof[];
  ecdsaProofs: CrxKeyProof[];
  signedHeaderData: Buffer | null;
}

function bytesToCrxId(digest16: Buffer): string {
  let out = '';
  for (let i = 0; i < 16; i++) {
    const b = digest16.readUInt8(i);
    out += String.fromCharCode(97 + ((b >> 4) & 0x0f));
    out += String.fromCharCode(97 + (b & 0x0f));
  }
  return out;
}

export function deriveCrxId(spkiDer: Buffer): string {
  const hash = crypto.createHash('sha256').update(spkiDer).digest();
  return bytesToCrxId(hash.subarray(0, 16));
}

function readVarint(buf: Buffer, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf.readUInt8(pos++);
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos };
    }
    shift += 7;
    if (shift > 53) {
      throw new Error('Cabeçalho CRX3 contém varint inválido.');
    }
  }
  throw new Error('Cabeçalho CRX3 truncado.');
}

function forEachProtoField(
  buf: Buffer,
  onField: (fieldNum: number, wireType: number, payload: Buffer | null) => void,
): void {
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const fieldNum = Math.floor(tag.value / 8);
    const wireType = tag.value % 8;
    if (fieldNum <= 0) throw new Error('Campo protobuf inválido no CRX3.');

    if (wireType === 0) {
      const v = readVarint(buf, pos);
      pos = v.next;
      onField(fieldNum, wireType, null);
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) throw new Error('Cabeçalho CRX3 truncado (64-bit).');
      pos += 8;
      onField(fieldNum, wireType, null);
    } else if (wireType === 2) {
      const len = readVarint(buf, pos);
      pos = len.next;
      if (len.value < 0 || pos + len.value > buf.length) {
        throw new Error('Cabeçalho CRX3 truncado (length-delimited).');
      }
      onField(fieldNum, wireType, buf.subarray(pos, pos + len.value));
      pos += len.value;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) throw new Error('Cabeçalho CRX3 truncado (32-bit).');
      pos += 4;
      onField(fieldNum, wireType, null);
    } else {
      throw new Error(`Wire type CRX3 não suportado (${wireType}).`);
    }
  }
}

function parseKeyProof(buf: Buffer): CrxKeyProof | null {
  let publicKey: Buffer | null = null;
  let signature: Buffer | null = null;
  forEachProtoField(buf, (fieldNum, wireType, payload) => {
    if (wireType !== 2 || !payload) return;
    if (fieldNum === 1) publicKey = payload;
    else if (fieldNum === 2) signature = payload;
  });
  return publicKey && signature ? { publicKey, signature } : null;
}

function parseCrx3Header(buf: Buffer): Crx3Header {
  const header: Crx3Header = { rsaProofs: [], ecdsaProofs: [], signedHeaderData: null };
  forEachProtoField(buf, (fieldNum, wireType, payload) => {
    if (wireType !== 2 || !payload) return;
    if (fieldNum === 2) {
      const proof = parseKeyProof(payload);
      if (proof) header.rsaProofs.push(proof);
    } else if (fieldNum === 3) {
      const proof = parseKeyProof(payload);
      if (proof) header.ecdsaProofs.push(proof);
    } else if (fieldNum === 10000) {
      header.signedHeaderData = payload;
    }
  });
  return header;
}

function parseSignedDataCrxId(buf: Buffer): string | null {
  let crxIdBytes: Buffer | null = null;
  forEachProtoField(buf, (fieldNum, wireType, payload) => {
    if (fieldNum === 1 && wireType === 2 && payload) {
      crxIdBytes = payload;
    }
  });
  if (!crxIdBytes || (crxIdBytes as Buffer).length !== 16) return null;
  return bytesToCrxId(crxIdBytes);
}

function verifyProof(proof: CrxKeyProof, signedParts: Buffer[], algorithm: 'SHA256' | 'SHA1'): boolean {
  try {
    const keyObj = crypto.createPublicKey({
      key: proof.publicKey,
      format: 'der',
      type: 'spki',
    });
    const verifier = crypto.createVerify(algorithm);
    for (const part of signedParts) verifier.update(part);
    verifier.end();
    return verifier.verify(keyObj, proof.signature);
  } catch {
    return false;
  }
}

export function verifyAndExtractCrxZip(buffer: Buffer, expectedExtId: string): Buffer {
  if (!CRX_ID_RE.test(expectedExtId)) {
    throw new Error('ID de extensão inválido.');
  }
  if (buffer.length < 16 || buffer.toString('ascii', 0, 4) !== 'Cr24') {
    throw new Error('Formato CRX inválido (cabeçalho Cr24 ausente).');
  }

  const version = buffer.readUInt32LE(4);
  if (version === 3) {
    const headerLen = buffer.readUInt32LE(8);
    const headerEnd = 12 + headerLen;
    if (headerLen === 0 || headerEnd + 4 > buffer.length) {
      throw new Error('Cabeçalho CRX3 inválido.');
    }
    const headerBytes = buffer.subarray(12, headerEnd);
    const zipBuffer = buffer.subarray(headerEnd);
    if (zipBuffer[0] !== 0x50 || zipBuffer[1] !== 0x4b) {
      throw new Error('Payload ZIP do CRX3 inválido.');
    }

    const header = parseCrx3Header(headerBytes);
    if (!header.signedHeaderData) {
      throw new Error('CRX3 sem signed_header_data.');
    }
    const declaredId = parseSignedDataCrxId(header.signedHeaderData);
    if (declaredId !== expectedExtId) {
      throw new Error('ID declarado no CRX3 não corresponde à extensão solicitada.');
    }

    const signedDataLen = Buffer.alloc(4);
    signedDataLen.writeUInt32LE(header.signedHeaderData.length, 0);
    const signedParts = [CRX3_SIGNED_DATA_PREFIX, signedDataLen, header.signedHeaderData, zipBuffer];

    const proofs = [...header.rsaProofs, ...header.ecdsaProofs];
    const verified = proofs.some(
      (proof) =>
        deriveCrxId(proof.publicKey) === expectedExtId &&
        verifyProof(proof, signedParts, 'SHA256'),
    );
    if (!verified) {
      throw new Error('Assinatura criptográfica do pacote CRX3 inválida.');
    }
    return zipBuffer;
  }

  if (version === 2) {
    const pubKeyLen = buffer.readUInt32LE(8);
    const sigLen = buffer.readUInt32LE(12);
    const zipOffset = 16 + pubKeyLen + sigLen;
    if (pubKeyLen === 0 || sigLen === 0 || zipOffset + 4 > buffer.length) {
      throw new Error('Cabeçalho CRX2 inválido.');
    }
    const publicKey = buffer.subarray(16, 16 + pubKeyLen);
    const signature = buffer.subarray(16 + pubKeyLen, zipOffset);
    const zipBuffer = buffer.subarray(zipOffset);
    if (zipBuffer[0] !== 0x50 || zipBuffer[1] !== 0x4b) {
      throw new Error('Payload ZIP do CRX2 inválido.');
    }
    if (deriveCrxId(publicKey) !== expectedExtId) {
      throw new Error('Chave pública do CRX2 não corresponde ao ID solicitado.');
    }
    if (!verifyProof({ publicKey, signature }, [zipBuffer], 'SHA1')) {
      throw new Error('Assinatura criptográfica do pacote CRX2 inválida.');
    }
    return zipBuffer;
  }

  throw new Error(`Versão CRX não suportada (${version}).`);
}
