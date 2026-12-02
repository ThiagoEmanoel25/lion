import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ loadConfig: () => ({ logLevel: 'silent' }) }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); close = async () => undefined; } }));
vi.mock('@whiskeysockets/baileys', () => ({
  default: vi.fn(),
  Browsers: { ubuntu: (name: string) => ['Ubuntu', name, '22.04'] },
  DisconnectReason: { loggedOut: 401 },
  downloadMediaMessage: async () => Buffer.alloc(0),
  fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 9], isLatest: true }),
  // Igual ao Baileys: remove o sufixo de dispositivo (":12").
  jidNormalizedUser: (jid: string) => jid.replace(/:\d+@/, '@'),
  makeCacheableSignalKeyStore: (keys: unknown) => keys
}));

import { WhatsAppSessionManager } from './session-manager.service.js';

type Key = { remoteJid?: string | null; remoteJidAlt?: string | null; senderPn?: string | null };

function build(getPNForLID: (lid: string) => Promise<string | null>) {
  const manager = new WhatsAppSessionManager({} as never, {} as never, {} as never);
  const sessions = (manager as unknown as { sessions: Map<string, unknown> }).sessions;
  sessions.set('ch1', { socket: { signalRepository: { lidMapping: { getPNForLID: vi.fn(getPNForLID) } } } });
  const resolve = (key: Key) => (manager as unknown as { individualJid(channelId: string, key: Key): Promise<string | null> }).individualJid('ch1', key);
  return { resolve, lookup: (sessions.get('ch1') as { socket: { signalRepository: { lidMapping: { getPNForLID: ReturnType<typeof vi.fn> } } } }).socket.signalRepository.lidMapping.getPNForLID };
}

describe('inbound LID -> phone number', () => {
  it('keeps a phone-number JID as is', async () => {
    const { resolve, lookup } = build(async () => null);
    expect(await resolve({ remoteJid: '5511999999999@s.whatsapp.net' })).toBe('5511999999999@s.whatsapp.net');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('uses remoteJidAlt sent with the message (Baileys 7)', async () => {
    const { resolve, lookup } = build(async () => null);
    expect(await resolve({ remoteJid: '123456789012345@lid', remoteJidAlt: '5511988887777@s.whatsapp.net' })).toBe('5511988887777@s.whatsapp.net');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('accepts the legacy senderPn field', async () => {
    const { resolve } = build(async () => null);
    expect(await resolve({ remoteJid: '123456789012345@lid', senderPn: '5511977776666@s.whatsapp.net' })).toBe('5511977776666@s.whatsapp.net');
  });

  it('falls back to the stored LID mapping and drops the device suffix', async () => {
    const { resolve, lookup } = build(async () => '5511966665555:12@s.whatsapp.net');
    expect(await resolve({ remoteJid: '123456789012345@lid' })).toBe('5511966665555@s.whatsapp.net');
    expect(lookup).toHaveBeenCalledWith('123456789012345@lid');
  });

  it('ignores a LID without any mapping or when the lookup fails', async () => {
    expect(await build(async () => null).resolve({ remoteJid: '123456789012345@lid' })).toBeNull();
    expect(await build(async () => { throw new Error('db down'); }).resolve({ remoteJid: '123456789012345@lid' })).toBeNull();
  });

  it('still ignores groups, newsletters and broadcast', async () => {
    const { resolve, lookup } = build(async () => '5511966665555@s.whatsapp.net');
    for (const remoteJid of ['120363000000000000@g.us', '120363000000000000@newsletter', 'status@broadcast']) expect(await resolve({ remoteJid })).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });
});
