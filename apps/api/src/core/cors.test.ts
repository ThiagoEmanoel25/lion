import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { corsOptionsFor, LEONA_ORIGIN, registerCors } from './cors.js';

const WEB = 'https://www.zeno-flow.net';

async function build() {
  const app = Fastify();
  await registerCors(app, [WEB]);
  app.post('/v1/imports/leona/:code', async () => ({ ok: true }));
  app.post('/v1/imports/leona/sessions', async () => ({ ok: true }));
  app.get('/v1/me', async () => ({ ok: true }));
  return app;
}
const preflight = (app: Awaited<ReturnType<typeof build>>, url: string, origin: string) =>
  app.inject({ method: 'OPTIONS', url, headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });

describe('CORS', () => {
  it('libera a checagem prévia do favorito da Leona no envio do fluxo, sem credenciais', async () => {
    const res = await preflight(await build(), '/v1/imports/leona/EH2S6F97', LEONA_ORIGIN);
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(LEONA_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('não libera a Leona nas outras rotas, nem na criação de sessão de importação', async () => {
    const app = await build();
    for (const url of ['/v1/imports/leona/sessions', '/v1/me']) {
      const res = await preflight(app, url, LEONA_ORIGIN);
      expect(res.headers['access-control-allow-origin'], url).toBeUndefined();
    }
  });

  it('mantém o site com credenciais e recusa outras origens', async () => {
    const app = await build();
    const site = await preflight(app, '/v1/me', WEB);
    expect(site.headers['access-control-allow-origin']).toBe(WEB);
    expect(site.headers['access-control-allow-credentials']).toBe('true');
    const evil = await preflight(app, '/v1/imports/leona/EH2S6F97', 'https://evil.example');
    expect(evil.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });

  it('corsOptionsFor ignora query string', () => {
    expect(corsOptionsFor('/v1/imports/leona/ABC?x=1', WEB).origin).toBe(LEONA_ORIGIN);
    expect(corsOptionsFor('/v1/imports/leona/sessions/ABC', WEB).origin).toBe(WEB);
  });
});
