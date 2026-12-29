import type { GitHubSyncConfig } from '../types/sync';
import { decodeBase64ToUtf8, encodeUtf8ToBase64 } from './base64';

export const SYNC_SETUP_PREFIX = 'SYNCSETUP1:';

interface SyncSetupBundleV1 {
  v: 1;
  owner: string;
  repo: string;
  branch: string;
  pat: string;
}

/**
 * Serializes GitHub Sync configuration into a copy-pasteable one-tap setup code (`SYNCSETUP1:<base64>`).
 * Never encodes credentials inside URLs.
 */
export function encodeSyncSetupBundle(config: GitHubSyncConfig): string {
  const owner = config.owner.trim();
  const repo = config.repo.trim();
  const branch = config.branch.trim() || 'main';
  const pat = config.pat.trim();

  if (!owner || !repo || !pat) {
    throw new Error('Preencha usuário, repositório e token (PAT) antes de gerar o código de conexão.');
  }

  const payload: SyncSetupBundleV1 = {
    v: 1,
    owner,
    repo,
    branch,
    pat,
  };

  return `${SYNC_SETUP_PREFIX}${encodeUtf8ToBase64(JSON.stringify(payload))}`;
}

/**
 * Decodes and strictly validates a `SYNCSETUP1:<base64>` connection bundle.
 */
export function decodeSyncSetupBundle(rawInput: string): GitHubSyncConfig {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Cole o código de conexão gerado no outro dispositivo.');
  }

  if (!trimmed.startsWith(SYNC_SETUP_PREFIX)) {
    throw new Error(
      `Código inválido: deve começar com "${SYNC_SETUP_PREFIX}". Copie novamente no dispositivo de origem.`,
    );
  }

  const base64Part = trimmed.slice(SYNC_SETUP_PREFIX.length).replace(/\s+/g, '');
  if (!base64Part) {
    throw new Error('Código de conexão incompleto após o prefixo SYNCSETUP1:.');
  }

  let jsonText: string;
  try {
    jsonText = decodeBase64ToUtf8(base64Part);
  } catch {
    throw new Error('Código de conexão corrompido (Base64 inválido).');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Conteúdo do código de conexão não é um JSON válido.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Estrutura do código de conexão inválida.');
  }

  const record = parsed as Record<string, unknown>;
  if (record.v !== 1) {
    throw new Error('Versão do código de conexão não suportada.');
  }

  const owner = typeof record.owner === 'string' ? record.owner.trim() : '';
  const repo = typeof record.repo === 'string' ? record.repo.trim() : '';
  const branch =
    typeof record.branch === 'string' && record.branch.trim() ? record.branch.trim() : 'main';
  const pat = typeof record.pat === 'string' ? record.pat.trim() : '';

  if (!owner || !repo || !pat) {
    throw new Error(
      'Código de conexão incompleto: usuário (owner), repositório (repo) e token (pat) são obrigatórios.',
    );
  }

  return { owner, repo, branch, pat };
}

/**
 * Formats a saved GitHub PAT safely for read-only display, exposing only the recognizable prefix
 * and last 4 characters (e.g. `github_pat_••••XXXX`).
 */
export function maskPatForDisplay(pat: string): string {
  const clean = pat.trim();
  if (!clean) return '';

  const knownPrefixes = ['github_pat_', 'ghp_', 'gho_', 'ghu_', 'ghs_'];
  const matchedPrefix = knownPrefixes.find((prefix) => clean.startsWith(prefix));

  if (matchedPrefix) {
    const rest = clean.slice(matchedPrefix.length);
    if (rest.length <= 4) {
      return `${matchedPrefix}••••`;
    }
    return `${matchedPrefix}••••${rest.slice(-4)}`;
  }

  if (clean.length <= 4) {
    return '••••••••';
  }
  return `••••••••${clean.slice(-4)}`;
}
