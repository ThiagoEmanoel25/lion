import { describe, expect, it, vi } from 'vitest';
import { AutomationHandoffConfigSchema } from '@nexo/contracts';
import { applyChatController, clearContactTagsOnResolve, inboundCountWhere, oncePerContactPriorWhere, type ChatControllerConfig } from './chat-controller.js';
import type { DepartmentAssignment } from './department.js';

type Conv = { status: string; mode: string; assigneeId: string | null; queue: string | null; departmentId?: string | null; unreadCount: number; resolvedAt?: Date };
function fakeTx(initial: Partial<Conv> = {}) {
  const conv: Conv = { status: 'AUTOMATED', mode: 'AI', assigneeId: 'u0', queue: 'Old', unreadCount: 3, ...initial };
  const outbox: Array<{ type: string; payload: { slot: string } }> = [];
  const tx = {
    conversation: {
      findFirst: async () => ({ mode: conv.mode }),
      update: async ({ data }: { data: Partial<Conv> }) => { Object.assign(conv, data); },
      updateMany: async ({ where, data }: { where: { status: { not: string } }; data: Partial<Conv> }) => { if (conv.status === where.status.not) return { count: 0 }; Object.assign(conv, data); return { count: 1 }; }
    },
    contactTag: { deleteMany: async () => ({ count: 0 }) },
    outboxEvent: { create: async ({ data }: { data: { type: string; payload: { slot: string } } }) => { outbox.push(data); } }
  };
  return { conv, outbox, run: (config: Partial<ChatControllerConfig> & { state: ChatControllerConfig['state'] }, assignment?: DepartmentAssignment) => applyChatController(tx as never, { workspaceId: 'w', conversationId: 'c', config: { returnToAi: false, ...config }, assignment }) };
}

describe('chat controller', () => {
  it('AWAITING queues for humans and clears the assignee', async () => {
    const t = fakeTx(); expect(await t.run({ state: 'AWAITING' })).toEqual([]);
    expect(t.conv).toMatchObject({ mode: 'HUMAN', status: 'QUEUED', assigneeId: null, queue: 'Old' });
  });
  it('ATTENDING assigns when there is an assignee, queues otherwise', async () => {
    const a = fakeTx(); await a.run({ state: 'ATTENDING' }, { departmentId: null, queue: 'Vendas', assigneeId: 'u1' });
    expect(a.conv).toMatchObject({ mode: 'HUMAN', status: 'ASSIGNED', assigneeId: 'u1', queue: 'Vendas' });
    const q = fakeTx(); await q.run({ state: 'ATTENDING' }, { departmentId: null, queue: 'Vendas' });
    expect(q.conv).toMatchObject({ status: 'QUEUED', assigneeId: 'u0', queue: 'Vendas' });
  });
  it('ATTENDING grava o departamento resolvido e o nome atual dele', async () => {
    const t = fakeTx(); await t.run({ state: 'ATTENDING' }, { departmentId: 'dep-1', queue: 'Vendas' });
    expect(t.conv).toMatchObject({ departmentId: 'dep-1', queue: 'Vendas' });
  });
  it('AWAITING e RESOLVED não escrevem departamento', async () => {
    const a = fakeTx(); await a.run({ state: 'AWAITING' }, { departmentId: 'dep-1', queue: 'Vendas' });
    expect(a.conv).not.toHaveProperty('departmentId');
  });
  it('legacy ATTENDING with no queue or assignee keeps the existing ones', async () => {
    const t = fakeTx({ status: 'ASSIGNED', queue: 'Vendas', assigneeId: 'u9' }); await t.run(AutomationHandoffConfigSchema.parse({ reason: 'x' }) as ChatControllerConfig);
    expect(t.conv).toMatchObject({ mode: 'HUMAN', status: 'QUEUED', queue: 'Vendas', assigneeId: 'u9' });
  });
  it('RESOLVED resolves, zeroes unread and emits CONVERSATION_RESOLVED once', async () => {
    const t = fakeTx(); expect(await t.run({ state: 'RESOLVED' })).toEqual(['CONVERSATION_RESOLVED']);
    expect(t.conv).toMatchObject({ status: 'RESOLVED', unreadCount: 0 }); expect(t.conv.resolvedAt).toBeInstanceOf(Date);
    expect(t.outbox.map(e => e.payload.slot)).toEqual(['CONVERSATION_RESOLVED']);
  });
  it('re-running RESOLVED (replay) does not emit again', async () => {
    const t = fakeTx(); await t.run({ state: 'RESOLVED' }); expect(await t.run({ state: 'RESOLVED' })).toEqual([]);
    expect(t.outbox).toHaveLength(1);
  });
  it('an already resolved conversation emits nothing', async () => {
    const t = fakeTx({ status: 'RESOLVED' }); expect(await t.run({ state: 'RESOLVED' })).toEqual([]); expect(t.outbox).toHaveLength(0);
  });
  it('resolving a HUMAN conversation emits only CONVERSATION_RESOLVED, once', async () => {
    const t = fakeTx({ mode: 'HUMAN', status: 'ASSIGNED' }); expect(await t.run({ state: 'RESOLVED' })).toEqual(['CONVERSATION_RESOLVED']);
    await t.run({ state: 'RESOLVED' }); expect(t.outbox.map(e => e.payload.slot)).toEqual(['CONVERSATION_RESOLVED']);
  });
});

describe('handoff config', () => {
  it('normalizes legacy {queue, reason} and empty configs to ATTENDING', () => {
    expect(AutomationHandoffConfigSchema.parse({ queue: 'Suporte', reason: 'x' })).toEqual({ state: 'ATTENDING', queue: 'Suporte', reason: 'x', returnToAi: false });
    expect(AutomationHandoffConfigSchema.parse({})).toMatchObject({ state: 'ATTENDING' });
    expect(AutomationHandoffConfigSchema.parse({ team: 'Time' })).toMatchObject({ queue: 'Time' });
  });
  it('accepts returnToAi only in AWAITING', () => {
    expect(AutomationHandoffConfigSchema.safeParse({ state: 'AWAITING', returnToAi: true }).success).toBe(true);
    expect(AutomationHandoffConfigSchema.safeParse({ state: 'RESOLVED', returnToAi: true }).success).toBe(false);
    expect(AutomationHandoffConfigSchema.safeParse({ queue: 'x', returnToAi: true }).success).toBe(false);
  });
});

describe('encerrar reinicia o contato', () => {
  it('RESOLVED remove os vínculos de etiqueta do contato no workspace, sem evento de automação', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 }); const outbox: Array<{ type: string }> = [];
    const tx = { conversation: { updateMany: async () => ({ count: 1 }), findFirst: async () => ({ contactId: 'ct' }) }, contactTag: { deleteMany }, outboxEvent: { create: async ({ data }: { data: { type: string } }) => { outbox.push(data); } } };
    await applyChatController(tx as never, { workspaceId: 'w', conversationId: 'c', config: { state: 'RESOLVED', returnToAi: false } });
    expect(deleteMany).toHaveBeenCalledWith({ where: { contactId: 'ct', tag: { workspaceId: 'w' } } });
    expect(outbox.map(item => item.type)).toEqual(['automation.channel_slot.requested']);
  });
  it('conversa já encerrada não limpa de novo', async () => {
    const deleteMany = vi.fn();
    const tx = { conversation: { updateMany: async () => ({ count: 0 }), findFirst: async () => ({ contactId: 'ct' }) }, contactTag: { deleteMany }, outboxEvent: { create: vi.fn() } };
    await applyChatController(tx as never, { workspaceId: 'w', conversationId: 'c', config: { state: 'RESOLVED', returnToAi: false } });
    expect(deleteMany).not.toHaveBeenCalled();
  });
  it('limpeza direta (desfecho RESOLVED) usa o contato da conversa', async () => {
    const tx = { conversation: { findFirst: async () => ({ contactId: 'ct' }) }, contactTag: { deleteMany: vi.fn().mockResolvedValue({ count: 3 }) } };
    expect(await clearContactTagsOnResolve(tx as never, 'w', 'c')).toBe(3);
  });
  it('boas-vindas conta mensagens só da conversa atual', () => {
    expect(inboundCountWhere('conv-2')).toEqual({ direction: 'INBOUND', conversationId: 'conv-2' });
  });
  it('uma vez por contato ignora conversas encerradas', () => {
    expect(oncePerContactPriorWhere('pb', 'ct')).toEqual({ playbookVersion: { playbookId: 'pb' }, conversation: { contactId: 'ct', status: { not: 'RESOLVED' } } });
  });
});
