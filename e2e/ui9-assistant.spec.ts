import {test,expect,type Page} from '@playwright/test';
import {login} from './ui1-helpers';

// Requer a API com ASSISTANT_FAKE_PROVIDER=1 (provedor falso determinístico que chama as ferramentas reais).
// O provedor falso emite os deltas instantaneamente; para enxergar o streaming e testar "Parar", o navegador
// recebe o MESMO stream SSE do servidor, só que repassado evento a evento com atraso.
async function throttleAssistantStream(page:Page,delayMs:number){
  await page.addInitScript(delay=>{
    const original=window.fetch.bind(window);
    window.fetch=async(input,init)=>{
      const response=await original(input,init);
      const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
      if(!/\/v1\/assistant\/conversations\/[^/]+\/messages$/.test(url)||!response.body)return response;
      const reader=response.body.getReader();const decoder=new TextDecoder();const encoder=new TextEncoder();let buffer='';
      const body=new ReadableStream<Uint8Array>({
        start(controller){init?.signal?.addEventListener('abort',()=>{try{controller.error(new DOMException('Aborted','AbortError'))}catch{/* já fechado */}void reader.cancel()})},
        async pull(controller){
          for(;;){
            const index=buffer.indexOf('\n\n');
            if(index>=0){const event=buffer.slice(0,index+2);buffer=buffer.slice(index+2);await new Promise(r=>setTimeout(r,delay));if(init?.signal?.aborted)return;controller.enqueue(encoder.encode(event));return}
            const {value,done}=await reader.read();
            if(done){if(buffer)controller.enqueue(encoder.encode(buffer));controller.close();return}
            buffer+=decoder.decode(value,{stream:true});
          }
        },
      });
      return new Response(body,{status:response.status,headers:response.headers});
    };
  },delayMs);
}

test('assistente: streaming, ferramentas, parar, memória, renomear/excluir, Esc; claro e escuro',async({page},info)=>{
  test.setTimeout(180_000);
  const shot=(name:string)=>page.screenshot({path:`e2e/screenshots/ui9-assistant-${info.project.name}${name}.png`});
  await throttleAssistantStream(page,350);
  await login(page);
  await page.evaluate(()=>localStorage.setItem('zuno.theme','light'));
  await page.goto('/');
  const fab=page.getByRole('button',{name:'Abrir assistente de IA'});
  await fab.click();
  const panel=page.getByRole('dialog',{name:'Assistente'});
  const input=panel.getByLabel('Mensagem para o assistente');
  await expect(input).toBeFocused();

  // Streaming: registra os tamanhos do texto enquanto a resposta chega.
  await page.evaluate(()=>{const w=window as unknown as {lens:number[]};w.lens=[];new MutationObserver(()=>{const el=document.querySelector('.assistant-msg.assistant.streaming .assistant-md');if(el)w.lens.push(el.textContent?.length??0)}).observe(document.body,{subtree:true,childList:true,characterData:true})});
  await panel.getByRole('button',{name:'Como foram as conversas nos últimos 7 dias?'}).click();
  const replies=panel.locator('.assistant-msg.assistant');
  await expect(replies.last().locator('.assistant-tools li.running')).toBeVisible();
  await expect(panel.getByRole('button',{name:'Parar geração'})).toBeVisible();
  await expect(replies.last()).toContainText(/Nos últimos 7 dias: \d+ mensagens recebidas, \d+ enviadas/,{timeout:30_000});
  const lens=await page.evaluate(()=>[...new Set((window as unknown as {lens:number[]}).lens.filter(Boolean))]);
  expect(lens.length).toBeGreaterThan(3);
  await expect(replies.last().getByRole('list',{name:'Ferramentas usadas'}).locator('li.done')).toHaveCount(1);
  await expect(panel.getByRole('status')).toContainText('Nos últimos 7 dias');
  await expect(replies.last().getByRole('button',{name:'Copiar resposta'})).toBeVisible();

  // Parar geração no meio: o que chegou fica com "(interrompida)".
  await input.fill('Me explique tudo o que você sabe fazer por aqui');
  await input.press('Enter');
  await expect(replies.last().locator('.assistant-md')).not.toBeEmpty({timeout:15_000});
  await panel.getByRole('button',{name:'Parar geração'}).click();
  await expect(replies.last()).toContainText('(interrompida)');
  await expect(panel.getByRole('button',{name:'Enviar para o assistente'})).toBeVisible();
  await expect(replies.last()).not.toContainText('O que você precisa?');
  await shot('');

  // Renomeia a conversa atual (nome único por projeto) pela lista de conversas.
  const name=`E2E ${info.project.name} ${Date.now()}`;
  await panel.getByRole('button',{name:'Ver conversas'}).click();
  await panel.locator('li.active').getByRole('button',{name:/^Renomear/}).click();
  await panel.getByLabel('Novo nome da conversa').fill(name);
  await panel.getByRole('button',{name:'Salvar'}).click();
  await expect(panel.getByRole('button',{name:new RegExp(name)}).first()).toBeVisible();

  // Nova conversa: painel limpo; cria um rascunho com link para o editor.
  await panel.getByRole('button',{name:'Nova conversa'}).click();
  await expect(panel.getByRole('list',{name:'Sugestões'})).toBeVisible();
  await input.fill('Crie um fluxo de boas-vindas com menu de 3 opções');
  await panel.getByRole('button',{name:'Enviar para o assistente'}).click();
  const link=replies.last().getByRole('link',{name:/Abrir “Boas-vindas \(assistente\).*” no editor/});
  await expect(link).toBeVisible({timeout:30_000});
  await link.click();
  await expect(page).toHaveURL(/\/playbooks\/[a-z0-9]+\/editor/);
  await expect(page.getByText('Menu de boas-vindas').first()).toBeVisible({timeout:15_000});
  const id=new URL(page.url()).pathname.split('/')[2]!;
  const status=await page.evaluate(async playbookId=>{
    const session=Object.values(localStorage).map(v=>{try{return JSON.parse(v) as {accessToken?:string}}catch{return null}}).find(v=>v?.accessToken);
    const response=await fetch(`/api/v1/playbooks/${playbookId}`,{headers:{authorization:`Bearer ${session?.accessToken??''}`}});
    const body=await response.json() as {status:string;activeVersionId:string|null};return {status:body.status,active:body.activeVersionId};
  },id);
  expect(status).toEqual({status:'DRAFT',active:null});

  // Memória: recarrega (escuro) e reabre a conversa antiga pelo servidor.
  await page.evaluate(()=>localStorage.setItem('zuno.theme','dark'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await fab.click();
  await panel.getByRole('button',{name:'Ver conversas'}).click();
  await panel.getByRole('button',{name:new RegExp(name)}).first().click();
  await expect(replies.first()).toContainText(/Nos últimos 7 dias/);
  await expect(panel.locator('.assistant-msg.user').first()).toContainText('Como foram as conversas');
  await shot('-dark');

  // Excluir pede confirmação no painel; Esc cancela a confirmação sem fechar o painel.
  await panel.getByRole('button',{name:'Ver conversas'}).click();
  await panel.getByRole('button',{name:`Excluir ${name}`}).click();
  const confirm=panel.getByRole('group',{name:'Confirmar exclusão'});
  await expect(confirm).toBeVisible();
  await shot('-dark-confirm');
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(panel).toBeVisible();
  await panel.getByRole('button',{name:`Excluir ${name}`}).click();
  await confirm.getByRole('button',{name:'Excluir'}).click();
  await expect(confirm).toBeHidden();
  await expect(panel.getByRole('button',{name:new RegExp(name)})).toHaveCount(0);

  // Esc fecha e devolve o foco ao botão flutuante.
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(fab).toBeFocused();
  await page.evaluate(()=>localStorage.setItem('zuno.theme','light'));

  // No chat ao vivo o botão sobe para não cobrir o Enviar.
  await page.goto('/inbox');
  const inboxFab=page.getByRole('button',{name:'Abrir assistente de IA'});
  await expect(inboxFab).toHaveClass(/on-inbox/);
  await page.getByRole('button',{name:/Marina Costa/}).first().click();
  const sendButton=page.getByRole('button',{name:'Enviar mensagem'});
  await expect(sendButton).toBeVisible();
  const [a,b]=[await inboxFab.boundingBox(),await sendButton.boundingBox()];
  expect(a&&b&&(a.y+a.height<=b.y||b.y+b.height<=a.y||a.x+a.width<=b.x||b.x+b.width<=a.x)).toBe(true);
  await shot('-inbox');
  await inboxFab.click();
  await panel.getByRole('button',{name:'Ver conversas'}).click();
  await expect(panel.getByRole('list',{name:'Conversas'})).toBeVisible();
  await shot('-list');
});
