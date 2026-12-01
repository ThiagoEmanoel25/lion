import { test, expect, type Page } from '@playwright/test';

const email = process.env.E2E_EMAIL ?? 'admin@nexo.local';
const password = process.env.E2E_PASSWORD ?? 'NexoDemo2026!';

async function themeButton(page: Page) {
  const mobile = page.getByRole('button', { name: 'Abrir menu' });
  if (await mobile.isVisible()) await mobile.click();
  return page.getByRole('button', { name: /^Tema:/ });
}
async function chooseTheme(page: Page, label: 'Sistema' | 'Claro' | 'Escuro') {
  const button = await themeButton(page);
  for (let i = 0; i < 3 && !((await button.getAttribute('aria-label')) ?? '').startsWith(`Tema: ${label}`); i++) await button.click();
  await expect(button).toHaveAccessibleName(`Tema: ${label}. Alterar tema`);
  if (await page.getByRole('button', { name: 'Abrir menu' }).isVisible()) {
    await page.keyboard.press('Escape');
    await expect(page.locator('.sidebar.open')).toHaveCount(0);
  }
}
const mainBg = (page: Page) => page.locator('main#conteudo').evaluate(el => getComputedStyle(el).backgroundColor);
const isDark = (rgb: string) => { const [r, g, b] = rgb.match(/\d+/g)!.map(Number); return (r + g + b) / 3 < 60; };

test('tema escuro: alterna no menu, persiste e cobre as telas principais', async ({ page }, info) => {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Pular' }).click();

  await chooseTheme(page, 'Escuro');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(isDark(await mainBg(page))).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('zuno.theme'))).toBe('dark');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(isDark(await mainBg(page))).toBe(true);

  const shot = (name: string) => page.screenshot({ path: `e2e/screenshots/ui7-dark-${name}-${info.project.name}.png`, fullPage: true });
  await expect(page.getByRole('heading').first()).toBeVisible();
  await shot('dashboard');
  for (const [path, name] of [['/inbox', 'chats'], ['/playbooks', 'fluxos'], ['/contacts', 'contatos'], ['/settings', 'configuracoes']] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await shot(name);
  }
  await page.goto('/playbooks');
  await page.getByRole('button', { name: 'Novo fluxo' }).first().click();
  await page.getByLabel('Nome', { exact: true }).fill(`Tema escuro ${info.project.name}-${Date.now()}`);
  await page.getByRole('button', { name: 'Criar fluxo' }).click();
  await expect(page).toHaveURL(/\/editor/);
  await page.waitForLoadState('networkidle');
  await shot('editor');

  await page.goto('/');
  await chooseTheme(page, 'Claro');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(isDark(await mainBg(page))).toBe(false);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
