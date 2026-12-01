import { z } from 'zod';

/** Aviso de chip caído: eventos enviados ao webhook do workspace. */
export const CHANNEL_ALERT_EVENTS = ['channel.down', 'channel.up', 'channel.test'] as const;
export type ChannelAlertEvent = typeof CHANNEL_ALERT_EVENTS[number];
/** Tempo que o canal precisa ficar fora antes de avisar (quedas curtas reconectam sozinhas). */
export const CHANNEL_ALERT_DELAY_MS = 120_000;

const privateIpv4 = (host: string): boolean => {
  const parts = host.split('.').map(Number);
  const [a, b] = parts as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
};
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** true se o host (nome ou IP literal) aponta para a rede local/privada. Usado também com o IP resolvido por DNS. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (IPV4.test(host)) return privateIpv4(host);
  if (host.includes(':')) {
    const mapped = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return privateIpv4(mapped[1]!);
    return host === '::' || host === '::1' || host.startsWith('::ffff:') || /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
  }
  // Inteiros/hex disfarçados de IP (http://2130706433, http://0x7f.1) são recusados.
  return /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+))*$/.test(host);
}

/**
 * Valida a URL do webhook de alerta. Devolve a mensagem de erro (pt-BR) ou null.
 * Produção exige https; localhost e IPs privados são sempre recusados (SSRF), salvo `allowPrivate` (só dev/teste).
 */
export function channelAlertUrlIssue(value: string, options: { production?: boolean; allowPrivate?: boolean } = {}): string | null {
  if (value.length > 2048) return 'URL longa demais.';
  let url: URL;
  try { url = new URL(value); } catch { return 'Informe uma URL válida, começando com https://.'; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'A URL precisa começar com https://.';
  if (options.production && url.protocol !== 'https:') return 'Em produção a URL precisa usar https://.';
  if (url.username || url.password) return 'Não coloque usuário ou senha na URL.';
  if (!options.allowPrivate && isPrivateHost(url.hostname)) return 'Endereços locais ou de rede privada não são permitidos.';
  return null;
}

export const E164Schema = z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Telefone no formato internacional, ex.: +5511999998888.');

export const ChannelAlertSettingsInput = z.object({
  enabled: z.boolean(),
  webhookUrl: z.string().trim().max(2048).nullable().transform(value => value || null),
  whatsappPhone: E164Schema.nullable(),
  whatsappChannelId: z.string().trim().min(1).max(64).nullable()
}).superRefine((value, ctx) => {
  if (value.enabled && !value.webhookUrl && !value.whatsappPhone) ctx.addIssue({ code: 'custom', path: ['webhookUrl'], message: 'Informe a URL do webhook ou um telefone para ativar os alertas.' });
  if (value.whatsappPhone && !value.whatsappChannelId) ctx.addIssue({ code: 'custom', path: ['whatsappChannelId'], message: 'Escolha o canal que vai enviar o aviso por WhatsApp.' });
});
export type ChannelAlertSettingsInputT = z.infer<typeof ChannelAlertSettingsInput>;

export type ChannelAlertLastResult = { event: ChannelAlertEvent; at: string; webhook?: { ok: boolean; status?: number; error?: string }; whatsapp?: { ok: boolean; error?: string } };
export type ChannelAlertSettingsView = {
  enabled: boolean;
  webhookUrl: string | null;
  whatsappPhone: string | null;
  whatsappChannelId: string | null;
  /** Só vem preenchido na resposta que criou/regenerou o segredo. */
  secret?: string;
  secretLast4: string;
  lastResult: ChannelAlertLastResult | null;
};
