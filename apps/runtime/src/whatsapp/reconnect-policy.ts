import type { WAVersion } from '@whiskeysockets/baileys';

const RECONNECT_BASE_MS = 3_000;
const RECONNECT_MAX_MS = 5 * 60_000;
/** Uma conexão que ficou de pé por pelo menos este tempo zera a contagem de falhas seguidas. */
export const STABLE_CONNECTION_MS = 60_000;
const WA_VERSION_TTL_MS = 6 * 3_600_000;
/** O WhatsApp fecha com 405 quando recusa a versão de WhatsApp Web anunciada pelo cliente. */
export const CLIENT_VERSION_REJECTED = 405;

/**
 * Espera antes da próxima reconexão: 3 s, 6 s, 12 s... até 5 min. Reconectar em rajada contra um
 * WhatsApp que recusa o login não resolve nada e arrisca o número.
 */
export function reconnectDelayMs(failures: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, failures - 1));
}

/** Falhas seguidas depois de um fechamento. Se a conexão durou STABLE_CONNECTION_MS, recomeça do 1. */
export function nextFailureCount(previous: number, openedAt: number | undefined, now: number): number {
  return openedAt !== undefined && now - openedAt >= STABLE_CONNECTION_MS ? 1 : previous + 1;
}

/** Motivo do fechamento para o log, sem dados pessoais: código e os atributos reason/location do WhatsApp. */
export function closeReason(error: unknown): { statusCode?: number; message?: string; reason?: string; location?: string } {
  if (!error || typeof error !== 'object') return {};
  const e = error as { message?: unknown; output?: { statusCode?: unknown }; data?: unknown };
  const data = e.data && typeof e.data === 'object' ? e.data as Record<string, unknown> : {};
  return {
    ...(typeof e.output?.statusCode === 'number' ? { statusCode: e.output.statusCode } : {}),
    ...(typeof e.message === 'string' ? { message: e.message.slice(0, 120) } : {}),
    ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
    ...(typeof data.location === 'string' ? { location: data.location } : {})
  };
}

type VersionResult = { version: WAVersion; isLatest: boolean; error?: unknown };

/**
 * Versão de WhatsApp Web anunciada ao conectar. A embutida no Baileys envelhece e o WhatsApp passa a
 * recusá-la (405), então buscamos a atual e guardamos por 6 h. Se a busca falhar, fica a última boa;
 * sem nenhuma, vale a embutida do Baileys (version undefined).
 */
export function waVersionCache(fetchLatest: () => Promise<VersionResult>, ttlMs = WA_VERSION_TTL_MS, now = () => Date.now()) {
  let cached: { version: WAVersion; at: number } | undefined;
  return {
    async get(): Promise<{ version?: WAVersion; error?: unknown }> {
      if (cached && now() - cached.at < ttlMs) return { version: cached.version };
      const latest = await fetchLatest();
      if (latest.isLatest) {
        cached = { version: latest.version, at: now() };
        return { version: latest.version };
      }
      return { version: cached?.version, error: latest.error ?? new Error('current WhatsApp Web version not found') };
    },
    /** Depois de um 405 a próxima conexão busca de novo, mas a última versão boa segue como reserva. */
    invalidate() {
      if (cached) cached = { ...cached, at: Number.NEGATIVE_INFINITY };
    }
  };
}
