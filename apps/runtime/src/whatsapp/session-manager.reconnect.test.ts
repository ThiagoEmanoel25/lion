import { EventEmitter } from 'node:events';
import { Boom } from '@hapi/boom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ queueAdd: vi.fn(), fetchVersion: vi.fn(), makeSocket: vi.fn() }));

vi.mock('../config.js', () => ({ loadConfig: () => ({ logLevel: 'silent' }) }));
vi.mock('bullmq', () => ({ Queue: class { add = h.queueAdd; close = async () => undefined; } }));
vi.mock('@whiskeysockets/baileys', () => ({
  default: (config: unknown) => h.makeSocket(config),
  Browsers: { ubuntu: (name: string) => ['Ubuntu', name, '22.04'] },
  DisconnectReason: { loggedOut: 401 },
  downloadMediaMessage: async () => Buffer.alloc(0),
  fetchLatestWaWebVersion: (options: unknown) => h.fetchVersion(options),
  jidNormalizedUser: (jid: string) => jid,
  makeCacheableSignalKeyStore: (keys: unknown) => keys
}));

import { STABLE_CONNECTION_MS } from './reconnect-policy.js';
import { WhatsAppSessionManager } from './session-manager.service.js';

type FakeSocket = { ev: EventEmitter; end: ReturnType<typeof vi.fn>; user: { id: string } };

const failure = (statusCode: number, message = 'Connection Failure') => ({ connection: 'close', lastDisconnect: { error: new Boom(message, { statusCode, data: { reason: String(statusCode), location: 'rva' } }) } });

function build() {
  const sockets: FakeSocket[] = [];
  let lockBusy = false;
  h.makeSocket.mockImplementation(() => {
    const socket: FakeSocket = { ev: new EventEmitter(), end: vi.fn(), user: { id: 'device@s.whatsapp.net' } };
    sockets.push(socket);
    return socket;
  });
  const prisma = { channel: { findFirst: vi.fn(async () => ({ id: 'ch1' })), update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({})) } };
  const redis = {
    set: vi.fn(async (key: string) => (key.startsWith('wa:lock:') && lockBusy ? null : 'OK')),
    eval: vi.fn(async () => 1),
    expire: vi.fn(async () => 1)
  };
  const authStore = { load: vi.fn(async () => ({ state: { creds: { registered: true } }, saveCreds: vi.fn() })), clear: vi.fn(async () => undefined) };
  const manager = new WhatsAppSessionManager(prisma as never, redis as never, authStore as never);
  const emit = (index: number, update: unknown) => sockets[index]!.ev.emit('connection.update', update);
  const reconnectDelays = () => h.queueAdd.mock.calls.filter(call => call[0] === 'reconnect').map(call => (call[2] as { delay: number }).delay);
  return { manager, prisma, sockets, emit, reconnectDelays, setLockBusy: (value: boolean) => { lockBusy = value; } };
}

describe('WhatsAppSessionManager reconnection', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    h.queueAdd.mockReset().mockResolvedValue(undefined);
    h.makeSocket.mockReset();
    h.fetchVersion.mockReset().mockResolvedValue({ version: [2, 3000, 9], isLatest: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('backs off between consecutive failures and starts over after a stable connection', async () => {
    const { manager, prisma, emit, reconnectDelays } = build();
    await manager.connect('ch1');
    emit(0, failure(405));
    await vi.waitFor(() => expect(reconnectDelays()).toEqual([3_000]));

    await manager.connect('ch1');
    emit(1, failure(405));
    await vi.waitFor(() => expect(reconnectDelays()).toEqual([3_000, 6_000]));

    await manager.connect('ch1');
    emit(2, { connection: 'open' });
    await vi.waitFor(() => expect(prisma.channel.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'CONNECTED' }) })));
    // vi.waitFor adianta o relógio falso a cada checagem: conta 1 min a partir de agora, não do zero.
    vi.setSystemTime(Date.now() + STABLE_CONNECTION_MS);
    emit(2, failure(500, 'Stream Errored (ack)'));
    await vi.waitFor(() => expect(reconnectDelays()).toEqual([3_000, 6_000, 3_000]));
  });

  it('connects with the current WhatsApp Web version and fetches it again only after a 405', async () => {
    const { manager, emit, reconnectDelays } = build();
    await manager.connect('ch1');
    expect(h.makeSocket.mock.calls[0]![0]).toMatchObject({ version: [2, 3000, 9] });

    emit(0, failure(500, 'Stream Errored (ack)'));
    await vi.waitFor(() => expect(reconnectDelays()).toHaveLength(1));
    await manager.connect('ch1');
    expect(h.fetchVersion).toHaveBeenCalledTimes(1);

    h.fetchVersion.mockResolvedValue({ version: [2, 3000, 10], isLatest: true });
    emit(1, failure(405));
    await vi.waitFor(() => expect(reconnectDelays()).toHaveLength(2));
    await manager.connect('ch1');
    expect(h.fetchVersion).toHaveBeenCalledTimes(2);
    expect(h.makeSocket.mock.calls[2]![0]).toMatchObject({ version: [2, 3000, 10] });
  });

  it('throws when another runtime holds the lock, so the queue retries instead of giving up', async () => {
    const { manager, setLockBusy } = build();
    setLockBusy(true);
    await expect(manager.connect('ch1')).rejects.toThrow(/owned by another runtime/);
    expect(h.makeSocket).not.toHaveBeenCalled();
  });

  it('ignores a late close from an old socket instead of dropping the current session (conflict: replaced loop)', async () => {
    const { manager, emit, reconnectDelays } = build();
    await manager.connect('ch1');
    emit(0, failure(515, 'Stream Errored (restart required)'));
    await vi.waitFor(() => expect(reconnectDelays()).toHaveLength(1));
    await manager.connect('ch1');
    const current = manager.getSocket('ch1');

    // The old socket reports another close after the new session exists (e.g. 440 replaced).
    emit(0, failure(440, 'Stream Errored (conflict)'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(manager.getSocket('ch1')).toBe(current);
    expect(reconnectDelays()).toHaveLength(1);
    await manager.connect('ch1');
    expect(h.makeSocket).toHaveBeenCalledTimes(2);
  });

  it('schedules the 2-minute channel alert check once per incident and closes it when the channel is back', async () => {
    const { manager, prisma, emit, reconnectDelays } = build();
    let downSince: Date | null = null; let sentAt: Date | null = null;
    prisma.channel.updateMany.mockImplementation((async ({ where, data }: { where: { alertDownSince?: Date | null }; data: { alertDownSince?: Date | null; alertDownSentAt?: Date | null } }) => {
      if ('alertDownSince' in where && where.alertDownSince === null && downSince) return { count: 0 };
      if ('alertDownSince' in data) downSince = data.alertDownSince ?? null;
      if ('alertDownSentAt' in data) sentAt = data.alertDownSentAt ?? null;
      return { count: 1 };
    }) as never);
    (prisma.channel as Record<string, unknown>).findUnique = vi.fn(async () => ({ alertDownSince: downSince, alertDownSentAt: sentAt }));
    const alertCalls = () => h.queueAdd.mock.calls.filter(call => call[0] !== 'reconnect');
    await manager.connect('ch1');
    emit(0, failure(428, 'Connection Closed'));
    await vi.waitFor(() => expect(reconnectDelays()).toHaveLength(1));
    await manager.connect('ch1');
    emit(1, failure(428, 'Connection Closed'));
    await vi.waitFor(() => expect(reconnectDelays()).toHaveLength(2));
    expect(alertCalls()).toHaveLength(1);
    expect(alertCalls()[0]).toMatchObject(['check', { kind: 'check', channelId: 'ch1', status: 'DEGRADED', reason: { statusCode: 428 } }, { delay: 120_000 }]);
    await manager.connect('ch1');
    emit(2, { connection: 'open' });
    await vi.waitFor(() => expect(downSince).toBeNull());
    expect(alertCalls()).toHaveLength(1); // voltou sem aviso de queda: nada de "voltou"
  });

  it('does not start sessions while the runtime shuts down', async () => {
    const { manager } = build();
    await manager.onModuleDestroy();
    await expect(manager.connect('ch1')).rejects.toThrow(/shutting down/);
    expect(h.makeSocket).not.toHaveBeenCalled();
  });
});
