import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { ChannelAlertProcessor, channelCameBack, channelWentDown, deliverWebhook, signChannelAlert, whatsappText, type ChannelAlertJob } from './channel-alerts.js';

type Channel = { id: string; workspaceId: string; displayName: string; phoneNumber: string; status: string; archivedAt: Date | null; provider: string; alertDownSince: Date | null; alertDownSentAt: Date | null; workspace: { timezone: string } };
const matches = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) => {
  const current = row[key];
  if (value instanceof Date || current instanceof Date) return (current as Date | null)?.getTime?.() === (value as Date | null)?.getTime?.() || current === value;
  return current === value;
});

function world(settings: Partial<{ enabled: boolean; webhookUrl: string | null; whatsappPhone: string | null; whatsappChannelId: string | null }> = {}) {
  const channels: Channel[] = [
    { id: 'ch1', workspaceId: 'w1', displayName: 'Vendas', phoneNumber: '+5511988887777', status: 'CONNECTED', archivedAt: null, provider: 'baileys', alertDownSince: null, alertDownSentAt: null, workspace: { timezone: 'America/Sao_Paulo' } },
    { id: 'ch2', workspaceId: 'w1', displayName: 'Reserva', phoneNumber: '+5511977776666', status: 'CONNECTED', archivedAt: null, provider: 'baileys', alertDownSince: null, alertDownSentAt: null, workspace: { timezone: 'America/Sao_Paulo' } }
  ];
  const config = { workspaceId: 'w1', enabled: true, webhookUrl: 'https://hooks.example.com/x', secretEncrypted: 'enc:whsec_test', whatsappPhone: '+5511900001111', whatsappChannelId: 'ch2', lastResult: null as unknown, ...settings };
  const prisma = {
    channel: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => { const row = channels.find(item => item.id === where.id); return row ? { ...row } : null; }),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => channels.find(row => matches(row as never, where)) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Partial<Channel> }) => {
        const rows = channels.filter(row => matches(row as never, where)); rows.forEach(row => Object.assign(row, data)); return { count: rows.length };
      })
    },
    channelAlertSettings: {
      findUnique: vi.fn(async () => config),
      update: vi.fn(async ({ data }: { data: { lastResult: unknown } }) => Object.assign(config, data))
    }
  };
  const jobs: { name: string; data: ChannelAlertJob; opts: Record<string, unknown> }[] = [];
  const alerts = { add: vi.fn(async (name: string, data: ChannelAlertJob, opts: Record<string, unknown> = {}) => { if (!jobs.some(job => job.opts.jobId === opts.jobId)) jobs.push({ name, data, opts }); }) };
  const outbound = { add: vi.fn(async () => undefined) };
  const deliver = vi.fn(async () => 204);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const processor = new ChannelAlertProcessor(prisma as never, alerts, outbound, value => value.replace(/^enc:/, ''), logger, deliver as never);
  const run = (name: string) => { const job = jobs.find(item => item.name === name)!; return processor.process({ data: job.data, attemptsMade: 0, opts: { attempts: job.opts.attempts as number | undefined } }); };
  const goDown = (status = 'DEGRADED', now = Date.now()) => { channels[0]!.status = status; return channelWentDown(prisma as never, alerts, 'ch1', status, { statusCode: 428, message: 'Connection Closed' }, now); };
  const comeBack = () => { channels[0]!.status = 'CONNECTED'; return channelCameBack(prisma as never, alerts, 'ch1'); };
  return { channels, config, prisma, jobs, alerts, outbound, deliver, logger, processor, run, goDown, comeBack };
}

describe('channel alerts (chip caído)', () => {
  it('agenda uma única checagem de 2 min por incidente, mesmo com várias quedas seguidas', async () => {
    const w = world();
    expect(await w.goDown('DEGRADED', 1_000)).toBe(true);
    expect(await w.goDown('DEGRADED', 4_000)).toBe(false);
    expect(await w.goDown('DISCONNECTED', 9_000)).toBe(false);
    expect(w.jobs).toHaveLength(1);
    expect(w.jobs[0]).toMatchObject({ name: 'check', data: { kind: 'check', channelId: 'ch1', incident: 1_000, reason: { statusCode: 428, message: 'Connection Closed' } }, opts: { jobId: 'channel-alert-ch1-1000', delay: 120_000 } });
  });

  it('queda curta (volta antes de 2 min): não avisa nada, nem queda nem volta', async () => {
    const w = world();
    await w.goDown();
    expect(await w.comeBack()).toBe(false);
    expect(await w.run('check')).toBe('skipped');
    expect(w.deliver).not.toHaveBeenCalled(); expect(w.outbound.add).not.toHaveBeenCalled();
    expect(w.jobs.map(job => job.name)).toEqual(['check']);
  });

  it('queda longa: avisa a queda uma vez (webhook + WhatsApp pelo reserva) e a volta só depois', async () => {
    const w = world();
    await w.goDown('DEGRADED', Date.UTC(2026, 11, 1, 15, 7));
    expect(await w.run('check')).toBe('down');
    expect(await w.run('check')).toBe('skipped'); // reexecução do mesmo job não duplica
    expect(w.jobs.find(job => job.name === 'deliver')).toMatchObject({ data: { payload: { event: 'channel.down', status: 'DEGRADED', channel: { id: 'ch1', name: 'Vendas', phone: '+5511988887777' }, reason: { statusCode: 428 } } }, opts: { attempts: 6 } });
    expect(w.outbound.add).toHaveBeenCalledTimes(1);
    expect(w.outbound.add).toHaveBeenCalledWith('notification', { notification: { channelId: 'ch2', phone: '+5511900001111', text: '⚠️ Zuno Flow: o número Vendas (final 7777) caiu às 12:07. Abra o Zuno Flow em Conexões para reconectar.' } }, expect.objectContaining({ attempts: 3 }));
    expect(await w.run('deliver')).toBe('delivered');
    expect(w.config.lastResult).toMatchObject({ event: 'channel.down', whatsapp: { ok: true }, webhook: { ok: true, status: 204 } });

    expect(await w.comeBack()).toBe(true);
    expect(await w.run('up')).toBe('up');
    expect(w.jobs.filter(job => job.name === 'deliver').map(job => (job.data as { payload: { event: string } }).payload.event)).toEqual(['channel.down', 'channel.up']);
    expect(w.channels[0]).toMatchObject({ alertDownSince: null, alertDownSentAt: null });
  });

  it('sem canal reserva conectado: não envia WhatsApp e registra o motivo', async () => {
    const w = world({ whatsappChannelId: 'ch1' });
    await w.goDown();
    expect(await w.run('check')).toBe('down');
    expect(w.outbound.add).not.toHaveBeenCalled();
    expect(w.config.lastResult).toMatchObject({ event: 'channel.down', whatsapp: { ok: false, error: expect.stringMatching(/reserva/) } });
    expect(w.logger.warn).toHaveBeenCalled();

    const other = world(); other.channels[1]!.status = 'DEGRADED';
    await other.goDown(); await other.run('check');
    expect(other.outbound.add).not.toHaveBeenCalled();
  });

  it('alertas desativados não enviam', async () => {
    const w = world({ enabled: false });
    await w.goDown(); await w.run('check');
    expect(w.jobs.some(job => job.name === 'deliver')).toBe(false); expect(w.outbound.add).not.toHaveBeenCalled();
  });

  it('webhook 5xx lança para o BullMQ repetir; 4xx registra e para', async () => {
    const w = world();
    await w.goDown(); await w.run('check');
    w.deliver.mockResolvedValueOnce(503);
    await expect(w.run('deliver')).rejects.toThrow(/503/);
    w.deliver.mockResolvedValueOnce(404);
    expect(await w.run('deliver')).toBe('rejected');
    expect(w.config.lastResult).toMatchObject({ webhook: { ok: false, status: 404 } });
  });

  it('texto de volta em pt-BR', () => {
    expect(whatsappText('channel.up', 'Vendas', '+5511988887777', new Date(Date.UTC(2026, 11, 1, 15, 30)), 'America/Sao_Paulo')).toBe('✅ Zuno Flow: o número Vendas (final 7777) voltou às 12:30.');
  });
});

describe('channel alert webhook', () => {
  it('chega assinado a um servidor local, sem seguir redirect, e recusa rede privada sem opt-in', async () => {
    const got: { headers: Record<string, unknown>; body: string; url?: string }[] = [];
    const server = createServer((req, res) => { let body = ''; req.on('data', chunk => { body += chunk; }); req.on('end', () => { got.push({ headers: req.headers, body, url: req.url }); if (req.url === '/redirect') { res.writeHead(307, { location: '/hook' }); res.end(); return; } res.writeHead(200); res.end('ok'); }); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const payload = { event: 'channel.down' as const, workspaceId: 'w1', channel: { id: 'ch1', name: 'Vendas', phone: '+5511988887777' }, status: 'DEGRADED', reason: { statusCode: 428 }, occurredAt: '2026-12-01T15:07:00.000Z' };
      expect(await deliverWebhook(`${base}/hook`, 'whsec_test', payload, { allowPrivate: true, now: 1_764_601_620_000 })).toBe(200);
      const [first] = got;
      expect(first!.headers['x-zuno-event']).toBe('channel.down');
      expect(first!.headers['x-zuno-timestamp']).toBe('1764601620');
      expect(first!.headers['x-zuno-signature']).toBe(signChannelAlert('whsec_test', '1764601620', first!.body));
      expect(JSON.parse(first!.body)).toEqual(payload);
      expect(await deliverWebhook(`${base}/redirect`, 'whsec_test', payload, { allowPrivate: true })).toBe(307);
      expect(got.map(item => item.url)).toEqual(['/hook', '/redirect']);
      await expect(deliverWebhook(`${base}/hook`, 'whsec_test', payload, { allowPrivate: false })).rejects.toThrow(/privada/);
      await expect(deliverWebhook('https://evil.example.com/x', 's', payload, { resolve: async () => [{ address: '169.254.169.254' }] })).rejects.toThrow(/privada/);
    } finally { server.close(); }
  });
});
