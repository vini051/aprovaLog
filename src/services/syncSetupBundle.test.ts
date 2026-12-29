import { describe, expect, it } from 'vitest';
import { encodeUtf8ToBase64 } from './base64';
import {
  decodeSyncSetupBundle,
  encodeSyncSetupBundle,
  maskPatForDisplay,
  SYNC_SETUP_PREFIX,
} from './syncSetupBundle';

describe('SYNCSETUP1 connection bundle encode/decode and PAT masking', () => {
  it('encodes and decodes a valid GitHub sync configuration losslessly', () => {
    const code = encodeSyncSetupBundle({
      owner: 'vini051',
      repo: 'aprovalog-dados-privados',
      branch: 'main',
      pat: 'github_pat_11ABC_secreto_9876',
    });

    expect(code.startsWith(SYNC_SETUP_PREFIX)).toBe(true);
    // Must never look like a URL
    expect(code).not.toMatch(/^https?:\/\//i);

    const decoded = decodeSyncSetupBundle(`  ${code} \n `);
    expect(decoded).toEqual({
      owner: 'vini051',
      repo: 'aprovalog-dados-privados',
      branch: 'main',
      pat: 'github_pat_11ABC_secreto_9876',
    });
  });

  it('defaults blank branch to "main" during encode and decode', () => {
    const rawPayload = encodeUtf8ToBase64(
      JSON.stringify({ v: 1, owner: 'user', repo: 'notes', branch: '', pat: 'ghp_123456' }),
    );
    const decoded = decodeSyncSetupBundle(`${SYNC_SETUP_PREFIX}${rawPayload}`);
    expect(decoded.branch).toBe('main');
  });

  it('rejects empty, wrong-prefix, corrupted Base64, invalid JSON, unsupported version, and incomplete payloads', () => {
    expect(() => decodeSyncSetupBundle('')).toThrow(/Cole o código/);
    expect(() => decodeSyncSetupBundle('INVALID:abc123')).toThrow(/SYNCSETUP1:/);
    expect(() => decodeSyncSetupBundle('SYNCSETUP1:')).toThrow(/incompleto/);
    expect(() => decodeSyncSetupBundle('SYNCSETUP1:!!!not-base64!!!')).toThrow(/Base64 inválido/);

    const badJson = `${SYNC_SETUP_PREFIX}${encodeUtf8ToBase64('{broken-json')}`;
    expect(() => decodeSyncSetupBundle(badJson)).toThrow(/JSON válido/);

    const wrongVersion = `${SYNC_SETUP_PREFIX}${encodeUtf8ToBase64(
      JSON.stringify({ v: 2, owner: 'a', repo: 'b', branch: 'main', pat: 'c' }),
    )}`;
    expect(() => decodeSyncSetupBundle(wrongVersion)).toThrow(/Versão/);

    const missingPat = `${SYNC_SETUP_PREFIX}${encodeUtf8ToBase64(
      JSON.stringify({ v: 1, owner: 'a', repo: 'b', branch: 'main', pat: '' }),
    )}`;
    expect(() => decodeSyncSetupBundle(missingPat)).toThrow(/obrigatórios/);

    expect(() =>
      encodeSyncSetupBundle({ owner: 'a', repo: '', branch: 'main', pat: 'tok' }),
    ).toThrow(/Preencha/);
  });

  it('masks PAT safely exposing only known prefix and last 4 characters', () => {
    expect(maskPatForDisplay('github_pat_11AAAABBBBCCCC9876')).toBe('github_pat_••••9876');
    expect(maskPatForDisplay('ghp_abcdefghij4321')).toBe('ghp_••••4321');
    expect(maskPatForDisplay('custom_token_value_5678')).toBe('••••••••5678');
    expect(maskPatForDisplay('1234')).toBe('••••••••');
    expect(maskPatForDisplay('')).toBe('');
  });
});
