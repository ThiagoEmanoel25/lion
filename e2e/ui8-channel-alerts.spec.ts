import { test, expect } from '@playwright/test';

const email = process.env.E2E_EMAIL ?? 'admin@nexo.local';
const password = process.env.E2E_PASSWORD ?? 'NexoDemo2026!';

test('alertas de conexão: valida a URL, salva, mostra o segredo uma vez e persiste', async ({ page }, info) => {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Pular' }).click();

  await page.goto('/settings?tab=channel-alerts');
  const form = page.getByRole('form', { name: 'Alertas de conexão' });
  await expect(page.getByRole('heading', { name: 'Alertas de conexão' })).toBeVisible();
  const url = form.getByLabel('URL do webhook');
  const save = form.getByRole('button', { name: 'Salvar alertas' });
  await form.getByLabel('Alertas ativos').check();

  // URL inválida e URL de rede privada (SSRF) são recusadas com mensagem em português.
  await url.fill('isso-nao-e-url');
  await save.click();
  await expect(form.getByRole('alert')).toContainText('URL válida');
  await url.fill('https://192.168.0.10/hook');
  await save.click();
  await expect(form.getByRole('alert')).toContainText('rede privada');

  // O servidor repete a regra mesmo sem a validação do navegador.
  const direct = await page.evaluate(async () => {
    const session = Object.values(localStorage).map(value => { try { return JSON.parse(value) as { accessToken?: string }; } catch { return null; } }).find(value => value?.accessToken);
    const response = await fetch('/api/v1/settings/channel-alerts', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${session?.accessToken ?? ''}` }, body: JSON.stringify({ enabled: true, webhookUrl: 'https://127.0.0.1/x', whatsappPhone: null, whatsappChannelId: null }) });
    return { status: response.status, code: (await response.json() as { code?: string }).code };
  });
  expect(direct).toEqual({ status: 422, code: 'INVALID_ALERT_URL' });

  const hook = `https://hooks.example.com/zuno/${info.project.name}`;
  await url.fill(hook);
  await save.click();
  await expect(page.getByText('Alertas de conexão salvos.')).toBeVisible();
  await expect(form.getByRole('alert')).toHaveCount(0);
  await page.screenshot({ path: `e2e/screenshots/ui8-channel-alerts-${info.project.name}.png`, fullPage: true });

  await page.reload();
  await expect(page.getByLabel('URL do webhook')).toHaveValue(hook);
  await expect(page.getByLabel('Alertas ativos')).toBeChecked();
  await expect(page.getByText(/Segredo atual termina em/)).toBeVisible();
  await expect(page.getByText('exibido somente agora')).toHaveCount(0);

  page.once('dialog', confirm => void confirm.accept());
  await page.getByRole('button', { name: 'Gerar novo segredo' }).click();
  await expect(page.getByText('Segredo do webhook — exibido somente agora')).toBeVisible();
  await expect(page.locator('.token-box code')).toHaveText(/^whsec_/);
  await page.screenshot({ path: `e2e/screenshots/ui8-channel-alerts-secret-${info.project.name}.png`, fullPage: true });
});
