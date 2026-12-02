import { describe, expect, it, vi } from 'vitest';
vi.mock('../config.js', () => ({ loadConfig: () => ({ logLevel: 'silent' }) }));
import { isUndecryptedPlaceholder } from './session-manager.service.js';

describe('isUndecryptedPlaceholder', () => {
  it('detecta stub CIPHERTEXT e mensagem sem conteúdo', () => {
    expect(isUndecryptedPlaceholder({ messageStubType: 2, message: null })).toBe(true);
    expect(isUndecryptedPlaceholder({ message: null })).toBe(true);
    expect(isUndecryptedPlaceholder({ message: undefined })).toBe(true);
    expect(isUndecryptedPlaceholder({ message: { messageContextInfo: {} } })).toBe(true);
  });
  it('aceita mensagens com conteúdo', () => {
    expect(isUndecryptedPlaceholder({ message: { conversation: 'oi' } })).toBe(false);
    expect(isUndecryptedPlaceholder({ message: { audioMessage: {} } })).toBe(false);
    expect(isUndecryptedPlaceholder({ message: { conversation: 'oi', messageContextInfo: {} } })).toBe(false);
  });
});
