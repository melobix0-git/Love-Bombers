const memoryStore = globalThis.__loveBomberMemoryStore || new Map();
globalThis.__loveBomberMemoryStore = memoryStore;

const STORAGE_PREFIX = 'love-bomber:invitation:';
const STORAGE_TIMEOUT_MS = 8_000;

export class StorageNotConfiguredError extends Error {
  constructor() {
    super('Durable invitation storage is not configured.');
    this.name = 'StorageNotConfiguredError';
  }
}

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

function canUseMemoryStorage() {
  return process.env.ALLOW_EPHEMERAL_STORAGE?.trim().toLowerCase() === 'true' && !process.env.VERCEL;
}

async function runRedisCommand(command) {
  const config = getRedisConfig();
  if (!config) {
    if (!canUseMemoryStorage()) throw new StorageNotConfiguredError();
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), STORAGE_TIMEOUT_MS);

  try {
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command),
      signal: controller.signal,
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.error) {
      throw new Error(result.error || 'Invitation storage request failed.');
    }
    return result.result;
  } catch (error) {
    if (error instanceof StorageNotConfiguredError) throw error;
    throw new Error(`Invitation storage request failed: ${error?.message || error}`, { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeTtlSeconds(ttlSeconds) {
  const value = Number(ttlSeconds);
  return Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : 1;
}

export function getInvitationTtlSeconds() {
  const days = Number.parseInt(process.env.INVITATION_TTL_DAYS || '30', 10);
  const safeDays = Number.isFinite(days) ? Math.min(Math.max(days, 1), 365) : 30;
  return safeDays * 24 * 60 * 60;
}

export async function getStoredValue(key) {
  const config = getRedisConfig();

  if (config) {
    const value = await runRedisCommand(['GET', key]);
    return value ? JSON.parse(value) : null;
  }

  if (!canUseMemoryStorage()) throw new StorageNotConfiguredError();
  const entry = memoryStore.get(key);
  if (!entry || entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  return entry.value;
}

export async function saveStoredValue(key, value, ttlSeconds) {
  const safeTtlSeconds = normalizeTtlSeconds(ttlSeconds);
  const config = getRedisConfig();

  if (config) {
    await runRedisCommand(['SET', key, JSON.stringify(value), 'EX', String(safeTtlSeconds)]);
    return value;
  }

  if (!canUseMemoryStorage()) throw new StorageNotConfiguredError();
  memoryStore.set(key, { value, expiresAt: Date.now() + safeTtlSeconds * 1000 });
  return value;
}

export async function getInvitation(id) {
  return getStoredValue(`${STORAGE_PREFIX}${id}`);
}

export async function saveInvitation(id, value, ttlSeconds) {
  const configuredTtl = ttlSeconds ?? getInvitationTtlSeconds();
  const expiresAt = value?.expiresAt ? new Date(value.expiresAt).getTime() : 0;
  const recordTtl = Number.isFinite(expiresAt) ? Math.ceil((expiresAt - Date.now()) / 1000) : 0;
  return saveStoredValue(`${STORAGE_PREFIX}${id}`, value, Math.max(configuredTtl, recordTtl));
}

export async function checkStorage() {
  if (getRedisConfig()) {
    const result = await runRedisCommand(['PING']);
    if (result !== 'PONG') throw new Error('Upstash Redis did not respond to PING.');
    return { provider: 'upstash', connected: true };
  }

  if (canUseMemoryStorage()) return { provider: 'memory', connected: true };
  throw new StorageNotConfiguredError();
}
