import { test, expect, type Page } from '@playwright/test';

const email = process.env.E2E_EMAIL ?? 'admin@nexo.local';
const password = process.env.E2E_PASSWORD ?? 'NexoDemo2026!';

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

async function newFlow(page: Page, name: string) {
  await page.goto('/playbooks');
  await page.getByRole('button', { name: 'Novo fluxo' }).first().click();
  await page.getByLabel('Nome', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Criar fluxo' }).click();
  await expect(page).toHaveURL(/\/editor/);
  return page.url().match(/playbooks\/([^/]+)\/editor/)![1]!;
}

test('renomear fluxo no editor e clicar no ajuste abre o bloco a corrigir', async ({ page }, info) => {
  await login(page);
  const tag = `${info.project.name}-${Date.now()}`;
  await newFlow(page, `Original ${tag}`);

  // Renomear: lápis ao lado do título, Enter salva, o nome novo persiste após recarregar.
  await page.getByRole('button', { name: 'Renomear fluxo' }).click();
  await page.getByLabel('Nome do fluxo').fill(`Renomeado ${tag}`);
  await page.getByLabel('Nome do fluxo').press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: `Renomeado ${tag}` })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: `Renomeado ${tag}` })).toBeVisible();

  // Nome curto demais mostra erro e não salva.
  await page.getByRole('button', { name: 'Renomear fluxo' }).click();
  await page.getByLabel('Nome do fluxo').fill('ab');
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '3 caracteres' })).toBeVisible();
  await page.getByLabel('Nome do fluxo').press('Escape');

  // Bloco recém-adicionado "Aguarda Resposta" nasce sem tempo de espera: a validação aponta o ajuste.
  const tools = page.getByRole('button', { name: /Ferramentas|Adicionar bloco$/ }).first();
  if ((await tools.getAttribute('aria-expanded')) === 'false') await tools.click();
  await page.getByRole('button', { name: /^Adicionar bloco Aguarda Resposta/ }).click();
  await page.getByRole('button', { name: /^Validar/ }).first().click();
  const issue = page.locator('.issue-group button').filter({ hasText: /tempo de espera|Aguarda Resposta/i }).first();
  await expect(issue).toBeVisible();
  await issue.click();
  await expect(page.getByRole('dialog', { name: /^Editar Aguarda Resposta/ })).toBeVisible();
  await page.screenshot({ path: `e2e/screenshots/ui6-flow-rename-issues-${info.project.name}.png`, fullPage: true });
});
