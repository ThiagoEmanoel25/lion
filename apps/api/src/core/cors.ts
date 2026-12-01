import cors from '@fastify/cors';
import type { FastifyRequest } from 'fastify';
import type { FastifyInstance } from 'fastify';

/** Origem do favorito de importação: ele roda na página da Leona e envia o fluxo para cá. */
export const LEONA_ORIGIN = 'https://app.leonasolutions.io';
const LEONA_IMPORT_PATH = /^\/v1\/imports\/leona\/(?!sessions(\/|$|\?))[^/?]+(\?.*)?$/;

/** Só o envio do fluxo (POST /v1/imports/leona/:code) aceita a Leona, e sem credenciais; o resto fica com o site. */
export function corsOptionsFor(url: string | undefined, webOrigin: string | string[]) {
  return url && LEONA_IMPORT_PATH.test(url)
    ? { origin: LEONA_ORIGIN, credentials: false }
    : { origin: webOrigin, credentials: true };
}

/**
 * CORS decidido por requisição. A config por rota (`config.cors`) não vale para a checagem prévia (OPTIONS),
 * que o plugin responde antes da rota: por isso o navegador bloqueava o favorito com "Failed to fetch".
 */
export async function registerCors(app: FastifyInstance, webOrigin: string | string[]) {
  await app.register(cors, () => (req: FastifyRequest, callback: (error: Error | null, options: { origin: string | string[]; credentials: boolean }) => void) => callback(null, corsOptionsFor(req.url, webOrigin)));
}
