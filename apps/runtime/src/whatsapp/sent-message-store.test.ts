import { describe, expect, it } from 'vitest';
import { SENT_MESSAGE_TTL_SECONDS, sentMessageStore } from './sent-message-store.js';

function fakeRedis() {
  const data = new Map<string, { value: string; ttl: number }>();
  return { data, set: async (key: string, value: string, _mode: 'EX', ttl: number) => { data.set(key, { value, ttl }); return 'OK'; }, get: async (key: string) => data.get(key)?.value ?? null };
}

describe('sentMessageStore', () => {
  it('guarda e devolve texto e áudio enviados, por canal e id, com validade de 24 h', async () => {
    const redis = fakeRedis();
    const store = sentMessageStore(redis);
    await store.save('ch1', 'MSG1', { conversation: 'Olá!' });
    await store.save('ch1', 'MSG2', { audioMessage: { url: 'https://mmg.whatsapp.net/x', mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 7 } });
    expect((await store.get('ch1', 'MSG1'))?.conversation).toBe('Olá!');
    const audio = (await store.get('ch1', 'MSG2'))?.audioMessage;
    expect(audio).toMatchObject({ mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 7 });
    expect(redis.data.get('wa:sent:ch1:MSG1')?.ttl).toBe(SENT_MESSAGE_TTL_SECONDS);
    expect(await store.get('ch2', 'MSG1')).toBeUndefined();
  });

  it('ignora id ou conteúdo ausente', async () => {
    const redis = fakeRedis();
    const store = sentMessageStore(redis);
    await store.save('ch1', undefined, { conversation: 'x' });
    await store.save('ch1', 'MSG3', null);
    expect(redis.data.size).toBe(0);
    expect(await store.get('ch1', undefined)).toBeUndefined();
  });
});
