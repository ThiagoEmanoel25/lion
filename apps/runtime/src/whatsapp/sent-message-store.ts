import { proto } from '@whiskeysockets/baileys';

/** Por quanto tempo guardamos o conteúdo de uma mensagem enviada para reenvio. */
export const SENT_MESSAGE_TTL_SECONDS = 24 * 3600;

type RedisLike = {
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
};

const keyOf = (channelId: string, messageId: string) => `wa:sent:${channelId}:${messageId}`;

/**
 * Guarda as mensagens que enviamos para o Baileys reenviar quando o celular do destinatário não
 * consegue decifrar e pede de novo (recibo "retry"). Sem isso o getMessage devolvia undefined e a
 * mensagem ficava para sempre como "Aguardando mensagem" no WhatsApp de quem recebe.
 */
export function sentMessageStore(redis: RedisLike) {
  return {
    async save(channelId: string, messageId: string | null | undefined, message: proto.IMessage | null | undefined) {
      if (!messageId || !message) return;
      const encoded = Buffer.from(proto.Message.encode(message).finish()).toString('base64');
      await redis.set(keyOf(channelId, messageId), encoded, 'EX', SENT_MESSAGE_TTL_SECONDS);
    },
    async get(channelId: string, messageId: string | null | undefined): Promise<proto.IMessage | undefined> {
      if (!messageId) return undefined;
      const encoded = await redis.get(keyOf(channelId, messageId));
      return encoded ? proto.Message.decode(Buffer.from(encoded, 'base64')) : undefined;
    }
  };
}
