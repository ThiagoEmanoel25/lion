import { test, expect, type Page } from '@playwright/test';

const email = process.env.E2E_EMAIL ?? 'admin@nexo.local';
const password = process.env.E2E_PASSWORD ?? 'NexoDemo2026!';

// Fluxo de teste: gatilho > boas-vindas > menu (Comprar | Suporte).
// Comprar: pergunta, condição pela resposta (sim -> espera + resultado "venda"; senão -> mensagem + resultado).
// Suporte: atendimento humano. Tudo roda no simulador, sem WhatsApp e sem enviar mensagem real.
const n = (id: string, kind: string, name: string, x: number, y: number, config: Record<string, unknown> = {}) => ({ id, kind, name, config, position: { x, y } });
export const TEST_FLOW = {
  start: 't',
  nodes: [
    n('t', 'trigger', 'Início', 0, 0, { event: 'conversation.created' }),
    n('hi', 'message', 'Boas-vindas', 0, 140, { text: 'Olá {{contact.name}}! Este é um fluxo de teste.' }),
    n('menu', 'buttons', 'Menu', 0, 280, { text: 'Como posso ajudar?', buttons: [{ id: 'a', label: 'Comprar' }, { id: 'b', label: 'Suporte' }], saveAs: 'escolha' }),
    n('ask', 'wait_response', 'Pergunta', -260, 440, { message: 'Quer receber o catálogo? Responda sim ou não.', timeoutValue: 1, timeoutUnit: 'hours' }),
    n('cond', 'condition', 'Respondeu sim?', -260, 600),
    n('wait', 'delay', 'Espera curta', -420, 760, { mode: 'duration', duration: 5, unit: 'seconds' }),
    n('sale', 'outcome', 'Venda', -420, 920, { type: 'SALE' }),
    n('no', 'message', 'Sem catálogo', -100, 760, { text: 'Tudo bem, {{contact.name}}! Fico à disposição.' }),
    n('lost', 'outcome', 'Sem interesse', -100, 920, { type: 'DISQUALIFIED' }),
    n('human', 'handoff', 'Suporte humano', 260, 440, { reason: 'Cliente pediu suporte' })
  ],
  edges: [
    { id: 'e1', source: 't', target: 'hi' },
    { id: 'e2', source: 'hi', target: 'menu' },
    { id: 'e3', source: 'menu', target: 'ask', condition: { field: 'menu.choice', operator: 'equals', value: 'a' } },
    { id: 'e4', source: 'menu', target: 'human', condition: { field: 'menu.choice', operator: 'equals', value: 'b' } },
    { id: 'e5', source: 'ask', target: 'cond', port: 'reply' },
    { id: 'e6', source: 'cond', target: 'wait', condition: { field: 'last_message', operator: 'contains', value: 'sim' } },
    { id: 'e7', source: 'cond', target: 'no', isDefault: true },
    { id: 'e8', source: 'wait', target: 'sale' },
    { id: 'e9', source: 'no', target: 'lost' }
  ]
};

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Pular' }).click();
}

test('simulador: conversa de teste percorre o fluxo sem WhatsApp', async ({ page }, info) => {
  await login(page);
  await page.goto('/playbooks');
  await page.getByRole('button', { name: 'Novo fluxo' }).first().click();
  await page.getByLabel('Nome', { exact: true }).fill(`Teste do simulador ${info.project.name}-${Date.now()}`);
  await page.getByRole('button', { name: 'Criar fluxo' }).click();
  await expect(page).toHaveURL(/\/editor/);
  const id = page.url().match(/playbooks\/([^/]+)\/editor/)?.[1];
  expect(id, page.url()).toBeTruthy();

  const auth = await page.request.post('/api/v1/auth/login', { data: { email, password } });
  const token = (await auth.json()).accessToken as string;
  const headers = { authorization: `Bearer ${token}` };
  const playbook = await (await page.request.get(`/api/v1/playbooks/${id}`, { headers })).json();
  const versions = JSON.stringify(playbook).match(/"version":(\d+)/g)?.map(v => Number(v.split(':')[1])) ?? [0];
  const saved = await page.request.post(`/api/v1/playbooks/${id}/versions`, { headers, data: { expectedVersion: Math.max(...versions), definition: TEST_FLOW } });
  expect(saved.status(), await saved.text()).toBeLessThan(300);

  await page.reload();
  await page.getByRole('button', { name: /Simular/ }).first().click();
  const sim = page.getByRole('region', { name: 'Simulador do fluxo' }).or(page.getByLabel('Simulador do fluxo')).first();
  await expect(sim.getByText('Este é um fluxo de teste.')).toBeVisible();
  await expect(sim.getByText('Como posso ajudar?')).toBeVisible();

  await sim.getByRole('button', { name: 'Comprar' }).click();
  await expect(sim.getByText(/Quer receber o catálogo/)).toBeVisible();
  await sim.getByLabel('Mensagem do cliente').fill('sim, quero');
  await sim.getByRole('button', { name: 'Enviar' }).click();
  // Espera não bloqueia o teste: o simulador oferece "Pular espera".
  await sim.getByRole('button', { name: 'Pular espera' }).click();
  await expect(sim.getByText(/Resultado registrado/)).toBeVisible();
  await page.screenshot({ path: `e2e/screenshots/ui5-simulator-comprar-${info.project.name}.png`, fullPage: true });

  await sim.getByRole('button', { name: 'Reiniciar' }).click();
  await sim.getByRole('button', { name: 'Suporte' }).click();
  await expect(sim.getByText(/atendimento humano/)).toBeVisible();
  await page.screenshot({ path: `e2e/screenshots/ui5-simulator-suporte-${info.project.name}.png`, fullPage: true });
});
