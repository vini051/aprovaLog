const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

/**
 * Encodes a Uint8Array directly to RFC 4648 Base64 without calling btoa on UTF-8 strings.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';

  // Encode in bounded chunks to avoid large intermediate array pressure on >100KB payloads
  const CHUNK_TRIPLE_BYTES = 12_288; // Multiple of 3 (12 KB)
  const parts: string[] = [];

  for (let offset = 0; offset < len; offset += CHUNK_TRIPLE_BYTES) {
    const end = Math.min(len, offset + CHUNK_TRIPLE_BYTES);
    let chunkStr = '';
    for (let i = offset; i < end; ) {
      const b0 = bytes[i++];
      const hasB1 = i < end;
      const b1 = hasB1 ? bytes[i++] : 0;
      const hasB2 = i < end;
      const b2 = hasB2 ? bytes[i++] : 0;

      const triple = (b0 << 16) | (b1 << 8) | b2;

      chunkStr +=
        BASE64_ALPHABET[(triple >> 18) & 0x3f] +
        BASE64_ALPHABET[(triple >> 12) & 0x3f] +
        (hasB1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=') +
        (hasB2 ? BASE64_ALPHABET[triple & 0x3f] : '=');
    }
    parts.push(chunkStr);
  }

  return parts.join('');
}

/**
 * Decodes a Base64 string (stripping GitHub API line breaks / whitespace) to raw bytes.
 */
export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/[\r\n\s]/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) {
    throw new Error('Conteúdo Base64 inválido (comprimento não múltiplo de 4).');
  }

  let padding = 0;
  if (cleaned.endsWith('==')) padding = 2;
  else if (cleaned.endsWith('=')) padding = 1;

  // Reject any '=' padding appearing outside the final 1-2 padding slots
  const firstPad = cleaned.indexOf('=');
  if (firstPad !== -1 && firstPad < cleaned.length - padding) {
    throw new Error('Padding Base64 malformado fora do final do conteúdo.');
  }

  const byteLength = (cleaned.length / 4) * 3 - padding;
  const output = new Uint8Array(byteLength);

  let outIdx = 0;
  const lastBlockIndex = cleaned.length - 4;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);

    const isLastBlock = i === lastBlockIndex;
    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : 255;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : 255;
    const v2 =
      isLastBlock && padding === 2 && c2 === 61 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2] : 255;
    const v3 =
      isLastBlock && padding >= 1 && c3 === 61 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3] : 255;

    if (v0 === 255 || v1 === 255 || v2 === 255 || v3 === 255) {
      throw new Error('Caractere Base64 inválido encontrado durante a decodificação.');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;

    if (outIdx < byteLength) output[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < byteLength) output[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < byteLength) output[outIdx++] = triple & 0xff;
  }

  return output;
}

/**
 * Safe UTF-8 string -> Base64 encoding using TextEncoder + Uint8Array.
 * Preserves Portuguese accents, ç, symbols, and emojis reliably.
 */
export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return bytesToBase64(bytes);
}

/**
 * Safe Base64 -> UTF-8 string decoding using Uint8Array + TextDecoder('utf-8').
 * Strips `\n` / `\r` inserted by GitHub Contents API before decoding.
 */
export function decodeBase64ToUtf8(base64: string): string {
  const bytes = base64ToBytes(base64);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
