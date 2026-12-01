import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { Prisma, PrismaClient } from '@prisma/client';
import { CHANNEL_ALERT_DELAY_MS, channelAlertUrlIssue, isPrivateHost, type ChannelAlertEvent } from '@nexo/contracts';
import type { OutboundJob } from '../queues.js';

/**
 * Aviso de chip caído. Cada queda abre um "incidente" (Channel.alertDownSince). O aviso de queda só sai se,
 * 2 min depois, o canal continua fora no MESMO incidente; o de volta só sai se o de queda saiu (alertDownSentAt).
 */
export type AlertReason = { statusCode?: number; message?: string };
export type ChannelAlertJob =
  | { kind: 'check'; channelId: string; incident: number; status: string; reason: AlertReason | null }
  | { kind: 'up'; channelId: string; incident: number }
  | { kind: 'deliver'; workspaceId: string; payload: AlertPayload };
export type AlertPayload = { event: ChannelAlertEvent; workspaceId: string; channel: { id: string; name: string; phone: string | null }; status: string; reason: AlertReason | null; occurredAt: string };
type AddJob<T> = { add(name: string, data: T, opts?: Record<string, unknown>): Promise<unknown> };
type Db = Pick<PrismaClient, 'channel' | 'channelAlertSettings'>;
type Logger = { warn(obj: unknown, msg?: string): void; info(obj: unknown, msg?: string): void };

const keep = { removeOnComplete: 200, removeOnFail: 500 };
export const WEBHOOK_ATTEMPTS = 6;

export function signChannelAlert(secret: string, timestamp: string, body: string) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}
export const shortReason = (reason: AlertReason | null | undefined): AlertReason | null => reason ? { ...(reason.statusCode != null ? { statusCode: reason.statusCode } : {}), ...(reason.message ? { message: reason.message.slice(0, 80) } : {}) } : null;

/** Canal saiu de CONNECTED: abre o incidente (se ainda não houver) e agenda a checagem em 2 min. */
export async function channelWentDown(prisma: Db, queue: AddJob<ChannelAlertJob>, channelId: string, status: string, reason: AlertReason | null, now = Date.now()) {
  const opened = await prisma.channel.updateMany({ where: { id: channelId, alertDownSince: null }, data: { alertDownSince: new Date(now) } });
  if (opened?.count !== 1) return false;
  await queue.add('check', { kind: 'check', channelId, incident: now, status, reason: shortReason(reason) }, { jobId: `channel-alert-${channelId}-${now}`, delay: CHANNEL_ALERT_DELAY_MS, ...keep });
  return true;
}

/** Canal voltou: fecha o incidente; se o aviso de queda saiu, agenda o de volta. */
export async function channelCameBack(prisma: Db, queue: AddJob<ChannelAlertJob>, channelId: string) {
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { alertDownSince: true, alertDownSentAt: true } });
  if (!channel?.alertDownSince) return false;
  const closed = await prisma.channel.updateMany({ where: { id: channelId, alertDownSince: channel.alertDownSince }, data: { alertDownSince: null, alertDownSentAt: null } });
  if (closed?.count !== 1 || !channel.alertDownSentAt) return false;
  const incident = channel.alertDownSince.getTime();
  await queue.add('up', { kind: 'up', channelId, incident }, { jobId: `channel-alert-up-${channelId}-${incident}`, ...keep });
  return true;
}

export function whatsappText(event: 'channel.down' | 'channel.up', name: string, phone: string | null, at: Date, timezone: string) {
  let time: string;
  try { time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(at); }
  catch { time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(at); }
  const digits = (phone ?? '').replace(/\D/g, '');
  const label = digits ? `${name} (final ${digits.slice(-4)})` : name;
  return event === 'channel.down'
    ? `⚠️ Zuno Flow: o número ${label} caiu às ${time}. Abra o Zuno Flow em Conexões para reconectar.`
    : `✅ Zuno Flow: o número ${label} voltou às ${time}.`;
}

export async function deliverWebhook(url: string, secret: string, payload: AlertPayload, options: { fetchImpl?: typeof fetch; allowPrivate?: boolean; production?: boolean; resolve?: (host: string) => Promise<{ address: string }[]>; now?: number } = {}) {
  const production = options.production ?? process.env.NODE_ENV === 'production';
  const allowPrivate = options.allowPrivate ?? (!production && process.env.CHANNEL_ALERTS_ALLOW_PRIVATE === 'true');
  const issue = channelAlertUrlIssue(url, { production, allowPrivate });
  if (issue) throw new Error(issue);
  if (!allowPrivate) {
    const addresses = await (options.resolve ?? (host => lookup(host, { all: true })))(new URL(url).hostname.replace(/^\[|\]$/g, ''));
    if (!addresses.length || addresses.some(item => isPrivateHost(item.address))) throw new Error('Endereços locais ou de rede privada não são permitidos.');
  }
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor((options.now ?? Date.now()) / 1000));
  const response = await (options.fetchImpl ?? fetch)(url, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), body,
    headers: { 'content-type': 'application/json', 'user-agent': 'ZunoFlow-Alerts/1', 'x-zuno-event': payload.event, 'x-zuno-timestamp': timestamp, 'x-zuno-signature': signChannelAlert(secret, timestamp, body) }
  });
  return response.status;
}

export class ChannelAlertProcessor {
  constructor(
    private readonly prisma: Db,
    private readonly alerts: AddJob<ChannelAlertJob>,
    private readonly outbound: AddJob<OutboundJob>,
    private readonly decrypt: (value: string) => string,
    private readonly logger: Logger,
    private readonly deliver: typeof deliverWebhook = deliverWebhook
  ) {}

  async process(job: { data: ChannelAlertJob; attemptsMade: number; opts: { attempts?: number } }) {
    const data = job.data;
    if (data.kind === 'deliver') return this.processDeliver(data, job.attemptsMade + 1 >= (job.opts.attempts ?? 1));
    const channel = await this.prisma.channel.findUnique({ where: { id: data.channelId }, select: { id: true, workspaceId: true, displayName: true, phoneNumber: true, status: true, archivedAt: true, alertDownSince: true, alertDownSentAt: true, workspace: { select: { timezone: true } } } });
    if (!channel) return 'skipped';
    if (data.kind === 'check') {
      // Voltou (ou começou outro incidente) dentro dos 2 min: nada a avisar.
      if (channel.archivedAt || channel.status === 'CONNECTED' || channel.alertDownSince?.getTime() !== data.incident || channel.alertDownSentAt) return 'skipped';
      const claimed = await this.prisma.channel.updateMany({ where: { id: channel.id, alertDownSince: channel.alertDownSince, alertDownSentAt: null }, data: { alertDownSentAt: new Date() } });
      if (claimed.count !== 1) return 'skipped';
      await this.dispatch('channel.down', channel, channel.status, data.reason, new Date(data.incident));
      return 'down';
    }
    await this.dispatch('channel.up', channel, channel.status, null, new Date());
    return 'up';
  }

  private async dispatch(event: 'channel.down' | 'channel.up', channel: { id: string; workspaceId: string; displayName: string; phoneNumber: string; workspace: { timezone: string } }, status: string, reason: AlertReason | null, at: Date) {
    const settings = await this.prisma.channelAlertSettings.findUnique({ where: { workspaceId: channel.workspaceId } });
    if (!settings?.enabled) return;
    const occurredAt = at.toISOString();
    const key = `${channel.id}-${at.getTime()}-${event}`;
    const result: Record<string, unknown> = { event, at: occurredAt };
    if (settings.webhookUrl) {
      const payload: AlertPayload = { event, workspaceId: channel.workspaceId, channel: { id: channel.id, name: channel.displayName, phone: channel.phoneNumber || null }, status, reason, occurredAt };
      await this.alerts.add('deliver', { kind: 'deliver', workspaceId: channel.workspaceId, payload }, { jobId: `channel-alert-webhook-${key}`, attempts: WEBHOOK_ATTEMPTS, backoff: { type: 'exponential', delay: 30_000 }, ...keep });
    }
    if (settings.whatsappPhone) {
      const sender = settings.whatsappChannelId && settings.whatsappChannelId !== channel.id
        ? await this.prisma.channel.findFirst({ where: { id: settings.whatsappChannelId, workspaceId: channel.workspaceId, status: 'CONNECTED', archivedAt: null, provider: 'baileys' }, select: { id: true } })
        : null;
      if (sender) {
        await this.outbound.add('notification', { notification: { channelId: sender.id, phone: settings.whatsappPhone, text: whatsappText(event, channel.displayName, channel.phoneNumber, at, channel.workspace.timezone) } }, { jobId: `channel-alert-wa-${key}`, attempts: 3, backoff: { type: 'exponential', delay: 10_000 }, ...keep });
        result.whatsapp = { ok: true };
      } else {
        // O canal que caiu é o único (ou o reserva também está fora): o WhatsApp não sai; fica registrado.
        result.whatsapp = { ok: false, error: 'Nenhum número reserva conectado para enviar o aviso por WhatsApp.' };
        this.logger.warn({ channelId: channel.id, event }, 'channel alert: no connected backup channel; WhatsApp alert not sent');
      }
    }
    await this.prisma.channelAlertSettings.update({ where: { workspaceId: channel.workspaceId }, data: { lastResult: result as Prisma.InputJsonValue } });
  }

  private async processDeliver(data: Extract<ChannelAlertJob, { kind: 'deliver' }>, lastAttempt: boolean) {
    const settings = await this.prisma.channelAlertSettings.findUnique({ where: { workspaceId: data.workspaceId } });
    if (!settings?.enabled || !settings.webhookUrl) return 'skipped';
    let webhook: { ok: boolean; status?: number; error?: string };
    let retry = false;
    try {
      const status = await this.deliver(settings.webhookUrl, this.decrypt(settings.secretEncrypted), data.payload);
      webhook = status >= 200 && status < 300 ? { ok: true, status } : { ok: false, status, error: `O servidor respondeu ${status}.` };
      retry = !webhook.ok && (status >= 500 || status === 429 || status === 408);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const blocked = /permitid|URL|https/.test(message);
      webhook = { ok: false, error: blocked ? message : error instanceof Error && error.name === 'TimeoutError' ? 'Sem resposta em 10 s.' : 'Não foi possível conectar ao endereço.' };
      retry = !blocked;
    }
    if (!retry || lastAttempt) await this.recordWebhook(settings.lastResult, data.payload, webhook);
    if (retry) throw new Error(`channel alert webhook failed: ${webhook.error}`);
    return webhook.ok ? 'delivered' : 'rejected';
  }

  private async recordWebhook(current: Prisma.JsonValue | null, payload: AlertPayload, webhook: Record<string, unknown>) {
    const last = current && typeof current === 'object' && !Array.isArray(current) ? current as Record<string, unknown> : {};
    const same = last.event === payload.event && last.at === payload.occurredAt;
    await this.prisma.channelAlertSettings.update({ where: { workspaceId: payload.workspaceId }, data: { lastResult: { ...(same ? last : { event: payload.event, at: payload.occurredAt }), webhook } as Prisma.InputJsonValue } });
  }
}
