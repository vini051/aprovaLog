import { describe, expect, it } from 'vitest';
import { decodeBase64ToUtf8, encodeUtf8ToBase64 } from './base64';

describe('UTF-8 Base64 codec', () => {
  it('encodes and decodes Portuguese accented strings and special symbols accurately', () => {
    const sample =
      'Direito Tributário — Licitações e Contratos (Lei nº 14.133/2021): Ação, Orçamento, Crase à, § 1º, Ênfase, Órgão, Útil, Caçapava!';
    const encoded = encodeUtf8ToBase64(sample);

    // Ensure standard Base64 alphabet only
    expect(encoded).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(decodeBase64ToUtf8(encoded)).toBe(sample);
  });

  it('strips GitHub Contents API line breaks (\\n and \\r\\n) before decoding', () => {
    const payload = JSON.stringify(
      {
        schema_version: 1,
        subjects: [
          { name: 'Língua Portuguesa', notes: 'Acentuação gráfica, regência e pontuação.' },
          { name: 'Direito Previdenciário', notes: 'Benefícios por incapacidade — INSS ✅' },
        ],
      },
      null,
      2,
    );

    const compactBase64 = encodeUtf8ToBase64(payload);
    // Simulate GitHub API 60-char line wrapping with \n
    const wrappedByGitHub = compactBase64.replace(/(.{60})/g, '$1\n') + '\r\n';

    const decoded = decodeBase64ToUtf8(wrappedByGitHub);
    expect(JSON.parse(decoded)).toEqual(JSON.parse(payload));
  });

  it('handles empty strings and throws on malformed Base64', () => {
    expect(encodeUtf8ToBase64('')).toBe('');
    expect(decodeBase64ToUtf8('')).toBe('');
    expect(() => decodeBase64ToUtf8('abc')).toThrow();
    expect(() => decodeBase64ToUtf8('@@@@')).toThrow();
  });
});
