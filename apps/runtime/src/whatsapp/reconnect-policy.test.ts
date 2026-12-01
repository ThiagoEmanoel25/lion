import { Boom } from '@hapi/boom';
import { describe, expect, it, vi } from 'vitest';
import { closeReason, nextFailureCount, reconnectDelayMs, STABLE_CONNECTION_MS, waVersionCache } from './reconnect-policy.js';

describe('reconnectDelayMs', () => {
  it('doubles from 3 s and caps at 5 min', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 50].map(reconnectDelayMs)).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 96_000, 192_000, 300_000, 300_000]);
    expect(reconnectDelayMs(0)).toBe(3_000);
  });
});

describe('nextFailureCount', () => {
  it('counts consecutive failures when the connection never opened or dropped quickly', () => {
    expect(nextFailureCount(0, undefined, 1_000)).toBe(1);
    expect(nextFailureCount(4, undefined, 1_000)).toBe(5);
    expect(nextFailureCount(4, 1_000, 1_000 + STABLE_CONNECTION_MS - 1)).toBe(5);
  });

  it('starts over after a connection that stayed up', () => {
    expect(nextFailureCount(7, 1_000, 1_000 + STABLE_CONNECTION_MS)).toBe(1);
  });
});

describe('closeReason', () => {
  it('keeps only the status code, message and WhatsApp reason/location', () => {
    const error = new Boom('Connection Failure', { statusCode: 405, data: { reason: '405', location: 'rva', jid: '5511999999999@s.whatsapp.net' } });
    expect(closeReason(error)).toEqual({ statusCode: 405, message: 'Connection Failure', reason: '405', location: 'rva' });
  });

  it('tolerates missing or non-object errors', () => {
    expect(closeReason(undefined)).toEqual({});
    expect(closeReason('boom')).toEqual({});
    expect(closeReason(new Error('Connection Closed'))).toEqual({ message: 'Connection Closed' });
  });
});

describe('waVersionCache', () => {
  it('fetches once and reuses the version until the TTL expires', async () => {
    let now = 0;
    const fetchLatest = vi.fn(async () => ({ version: [2, 3000, 2] as [number, number, number], isLatest: true }));
    const cache = waVersionCache(fetchLatest, 1_000, () => now);
    expect(await cache.get()).toEqual({ version: [2, 3000, 2] });
    now = 999;
    await cache.get();
    expect(fetchLatest).toHaveBeenCalledTimes(1);
    now = 1_000;
    await cache.get();
    expect(fetchLatest).toHaveBeenCalledTimes(2);
  });

  it('refetches after invalidate and keeps the last good version when the fetch fails', async () => {
    const fetchLatest = vi.fn()
      .mockResolvedValueOnce({ version: [2, 3000, 2], isLatest: true })
      .mockResolvedValueOnce({ version: [2, 3000, 1], isLatest: false, error: new Error('offline') });
    const cache = waVersionCache(fetchLatest, 60_000, () => 0);
    await cache.get();
    cache.invalidate();
    const result = await cache.get();
    expect(fetchLatest).toHaveBeenCalledTimes(2);
    expect(result.version).toEqual([2, 3000, 2]);
    expect(result.error).toBeInstanceOf(Error);
  });

  it('returns no version (Baileys built-in) when it never got a current one', async () => {
    const cache = waVersionCache(async () => ({ version: [2, 3000, 1] as [number, number, number], isLatest: false }), 60_000, () => 0);
    const result = await cache.get();
    expect(result.version).toBeUndefined();
    expect(result.error).toBeInstanceOf(Error);
  });
});
