export interface StorageStatus {
  supported: boolean;
  persisted: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      return false;
    }
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function getStorageStatus(): Promise<StorageStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return {
      supported: false,
      persisted: false,
      usageBytes: null,
      quotaBytes: null,
    };
  }

  let persisted = false;
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;

  try {
    persisted = (await navigator.storage.persisted?.()) ?? false;
  } catch {
    persisted = false;
  }

  try {
    const estimate = await navigator.storage.estimate?.();
    usageBytes = typeof estimate?.usage === 'number' ? estimate.usage : null;
    quotaBytes = typeof estimate?.quota === 'number' ? estimate.quota : null;
  } catch {
    usageBytes = null;
    quotaBytes = null;
  }

  return {
    supported: typeof navigator.storage.persist === 'function',
    persisted,
    usageBytes,
    quotaBytes,
  };
}
