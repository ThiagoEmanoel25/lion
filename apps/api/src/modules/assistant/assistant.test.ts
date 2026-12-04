import {describe,expect,it,vi} from 'vitest';
import type {PrismaClient} from '@prisma/client';
import {channelHealth,conversationStats,flowStats,maskPhone,periodDays,runTool,toolsFor,type ToolContext} from './tools.js';
import {FAKE_FLOW_DEFINITION,FakeAssistantProvider,MAX_STEPS,OpenAiAssistantProvider,fakeProviderAllowed,runAssistant} from './loop.js';
import {MessageInput} from './routes.js';

const WS='ws_own';
type Sql={values:unknown[]};
function makePrisma(overrides:Record<string,unknown>={}){
  const tx={playbook:{create:vi.fn(async (args:{data:{name:string}})=>({id:'pb_new',name:args.data.name})),findFirst:vi.fn(async (_a:unknown)=>({id:'pb1',status:'DRAFT',versions:[{version:3,checksum:'old'}]}))},playbookVersion:{create:vi.fn(async (args:{data:{version:number}})=>({version:args.data.version}))},auditLog:{create:vi.fn(async ()=>({}))}};
  const prisma={
    $queryRaw:vi.fn(async (_sql:Sql)=>[] as unknown[]),
    $transaction:vi.fn(async (fn:(t:typeof tx)=>unknown)=>fn(tx)),
    workspace:{findUnique:vi.fn(async ()=>({timezone:'America/Sao_Paulo'}))},
    contact:{count:vi.fn(async (_a:unknown)=>4)},conversation:{count:vi.fn(async ()=>6)},
    channel:{findMany:vi.fn(async (_a:unknown)=>[{id:'ch1',displayName:'Vendas',phoneNumber:'+5511987654321',provider:'baileys',status:'DISCONNECTED',lastInboundAt:null,alertDownSince:new Date(),alertDownSentAt:null,updatedAt:new Date()}])},
    channelAlertSettings:{findUnique:vi.fn(async ()=>({enabled:true,lastResult:{event:'down',at:new Date().toISOString()}}))},
    playbook:{findMany:vi.fn(async ()=>[]),findFirst:vi.fn(async (_a:unknown)=>null),update:vi.fn()},
    playbookVersion:{findMany:vi.fn(async ()=>[])},
    ...overrides
  };
  return {prisma,tx};
}
const ctxOf=(prisma:unknown,role='ADMIN'):ToolContext=>({prisma:prisma as PrismaClient,workspaceId:WS,userId:'u1',role,invalidAttempts:0});

describe('assistente: helpers',()=>{
  it('período padrão 7, mínimo 1, máximo 90',()=>{expect(periodDays(undefined)).toBe(7);expect(periodDays(500)).toBe(90);expect(periodDays(0)).toBe(1);expect(periodDays('30')).toBe(7)});
  it('mascara telefone deixando só os 4 últimos dígitos',()=>{expect(maskPhone('+55 11 98765-4321')).toBe('*********4321');expect(maskPhone('123')).toBe('****');expect(maskPhone(null)).toBe('****')});
  it('modo de provedor falso é recusado em produção',()=>{expect(fakeProviderAllowed({ASSISTANT_FAKE_PROVIDER:'1',NODE_ENV:'production'})).toBe(false);expect(fakeProviderAllowed({ASSISTANT_FAKE_PROVIDER:'1',NODE_ENV:'test'})).toBe(true);expect(fakeProviderAllowed({NODE_ENV:'test'})).toBe(false)});
  it('mensagem de 1 a 4000 caracteres, sem campos extras',()=>{
    expect(MessageInput.safeParse({content:'oi'}).success).toBe(true);
    expect(MessageInput.safeParse({content:'  '}).success).toBe(false);
    expect(MessageInput.safeParse({content:'x'.repeat(4001)}).success).toBe(false);
    expect(MessageInput.safeParse({content:'oi',role:'system'}).success).toBe(false);
  });
});

describe('assistente: estatísticas (somente leitura, só o workspace do usuário)',()=>{
  it('conversas: filtra todas as queries pelo workspace e período, mascara números',async()=>{
    const {prisma}=makePrisma();
    prisma.$queryRaw.mockImplementationOnce(async ()=>[{day:'2026-12-01',inbound:5,outbound:3,failed:1}]).mockImplementationOnce(async ()=>[{channelId:'ch1',inbound:5,outbound:3,failed:1}]).mockImplementationOnce(async ()=>[{avg:90.4,n:2}]);
    const result=await conversationStats(ctxOf(prisma),200);
    expect(result.periodDays).toBe(90);
    for(const [sql] of prisma.$queryRaw.mock.calls){expect(sql.values).toContain(WS);expect(sql.values.some(v=>v instanceof Date)).toBe(true)}
    expect(prisma.contact.count.mock.calls[0]![0]).toMatchObject({where:{workspaceId:WS}});
    expect(prisma.channel.findMany.mock.calls[0]![0]).toMatchObject({where:{workspaceId:WS}});
    expect(result.totals).toEqual({messagesReceived:5,messagesSent:3,sendFailures:1,newContacts:4,newConversations:6});
    expect(result.avgFirstResponseSeconds).toBe(90);
    expect(result.byNumber[0]!.number).toBe('Vendas (*********4321)');
    expect(JSON.stringify(result)).not.toContain('987654321');
  });
  it('fluxos: execuções e pontos de parada só do workspace',async()=>{
    const {prisma}=makePrisma({playbook:{findMany:vi.fn(async ()=>[{id:'pb1',name:'Boas-vindas'}])},playbookVersion:{findMany:vi.fn(async ()=>[{id:'v1',definition:{nodes:[{id:'n2',kind:'buttons',name:'Menu'}]},playbook:{name:'Boas-vindas'}}])}});
    prisma.$queryRaw.mockImplementationOnce(async ()=>[{playbookId:'pb1',status:'SUCCEEDED',n:3},{playbookId:'pb1',status:'WAITING',n:1}]).mockImplementationOnce(async ()=>[{versionId:'v1',status:'WAITING',node:'n2',n:1}]);
    const result=await flowStats(ctxOf(prisma),7);
    for(const [sql] of prisma.$queryRaw.mock.calls)expect(sql.values).toContain(WS);
    expect((prisma.playbook.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({where:{workspaceId:WS}});
    expect((prisma.playbookVersion.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({where:{playbook:{workspaceId:WS}}});
    expect(result.flows[0]).toMatchObject({flow:'Boas-vindas',total:4,completionRate:75});
    expect(result.stoppingPoints).toEqual([{flow:'Boas-vindas',block:'Menu (buttons)',status:'WAITING',executions:1}]);
  });
  it('saúde dos números: status, queda no período e telefone mascarado',async()=>{
    const {prisma}=makePrisma();
    const result=await channelHealth(ctxOf(prisma),7);
    expect(prisma.channel.findMany.mock.calls[0]![0]).toMatchObject({where:{workspaceId:WS,archivedAt:null}});
    expect(result.numbers[0]).toMatchObject({phone:'*********4321',status:'DISCONNECTED',droppedInPeriod:true});
    expect(result.summary).toEqual({DISCONNECTED:1});
  });
});

describe('assistente: fluxos só em rascunho',()=>{
  it('cria rascunho válido com workspace/usuário do servidor e devolve link do editor',async()=>{
    const {prisma,tx}=makePrisma();
    const out=await runTool(ctxOf(prisma),'create_flow_draft',JSON.stringify({name:'Boas-vindas',workspaceId:'ws_outro',definition:FAKE_FLOW_DEFINITION}));
    expect(out.result).toMatchObject({saved:true,playbookId:'pb_new',editorLink:'/playbooks/pb_new/editor'});
    expect(out.link?.href).toBe('/playbooks/pb_new/editor');
    const data=tx.playbook.create.mock.calls[0]![0].data as unknown as {workspaceId:string;status?:string;activeVersionId?:string;versions:{create:{createdById:string}}};
    expect(data.workspaceId).toBe(WS);expect(data.versions.create.createdById).toBe('u1');
    expect(data.status).toBeUndefined();expect(data.activeVersionId).toBeUndefined();
    expect(tx.auditLog.create).toHaveBeenCalled();
  });
  it('definição inválida não é salva; devolve problemas e para após 2 tentativas',async()=>{
    const {prisma,tx}=makePrisma();const ctx=ctxOf(prisma);
    const bad=JSON.stringify({name:'Fluxo ruim',definition:{start:'x',nodes:[{id:'x',kind:'message',name:'Msg',config:{}}],edges:[]}});
    const first=await runTool(ctx,'create_flow_draft',bad);
    expect(first.result).toMatchObject({saved:false});expect((first.result as {issues:unknown[]}).issues.length).toBeGreaterThan(0);
    const second=await runTool(ctx,'create_flow_draft',bad);
    expect((second.result as {instruction:string}).instruction).toMatch(/NÃO tente/);
    const third=await runTool(ctx,'create_flow_draft',JSON.stringify({name:'Boas-vindas',definition:FAKE_FLOW_DEFINITION}));
    expect(third.result).toMatchObject({saved:false});
    expect(tx.playbook.create).not.toHaveBeenCalled();
  });
  it('edição cria nova versão com expectedVersion e nunca publica',async()=>{
    const {prisma,tx}=makePrisma();
    const out=await runTool(ctxOf(prisma),'update_flow_draft',JSON.stringify({playbookId:'pb1',expectedVersion:3,definition:FAKE_FLOW_DEFINITION}));
    expect(out.result).toMatchObject({saved:true,version:4});
    expect(tx.playbook.findFirst.mock.calls[0]![0]).toMatchObject({where:{id:'pb1',workspaceId:WS}});
    expect(prisma.playbook.update).not.toHaveBeenCalled();
    const conflict=await runTool(ctxOf(prisma),'update_flow_draft',JSON.stringify({playbookId:'pb1',expectedVersion:1,definition:FAKE_FLOW_DEFINITION}));
    expect(conflict.result).toMatchObject({saved:false,code:'VERSION_CONFLICT'});
  });
  it('recusa publicar/apagar (não existe ferramenta) e respeita permissão',async()=>{
    const {prisma}=makePrisma();
    expect((await runTool(ctxOf(prisma),'publish_flow','{}')).result).toMatchObject({error:expect.stringMatching(/Publicar/)});
    expect(toolsFor('ADMIN').map(t=>t.name)).not.toContain('publish_flow');
    expect(toolsFor('VIEWER').map(t=>t.name)).toEqual(['conversation_stats','flow_stats','channel_health']);
    expect((await runTool(ctxOf(prisma,'VIEWER'),'create_flow_draft',JSON.stringify({name:'Xyz',definition:FAKE_FLOW_DEFINITION}))).result).toEqual({error:'Você não tem permissão para esta ação.'});
  });
  it('get_flow só lê do próprio workspace',async()=>{
    const {prisma}=makePrisma();
    expect((await runTool(ctxOf(prisma),'get_flow',JSON.stringify({playbookId:'pb_outro'}))).result).toEqual({error:'Fluxo não encontrado neste workspace.'});
    expect(prisma.playbook.findFirst.mock.calls[0]![0]).toMatchObject({where:{id:'pb_outro',workspaceId:WS}});
  });
});

describe('assistente: loop com OpenAI falso (fetch mockado)',()=>{
  // Converte uma resposta "completa" em SSE de chat/completions (stream:true).
  const ok=(body:{choices:Array<{message:{content?:string|null;tool_calls?:Array<{id:string;type?:string;function:{name:string;arguments:string}}>}}>;usage?:unknown})=>{
    const m=body.choices[0]!.message;
    const chunks=[...(m.content?[{choices:[{delta:{content:m.content}}]}]:[]),...(m.tool_calls??[]).map((c,index)=>({choices:[{delta:{tool_calls:[{index,id:c.id,function:c.function}]}}]})),...(body.usage?[{choices:[],usage:body.usage}]:[])];
    return new Response(chunks.map(c=>`data: ${JSON.stringify(c)}\n\n`).join('')+'data: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
  };
  it('executa a ferramenta pedida, devolve resposta final, rótulos e soma tokens',async()=>{
    const {prisma}=makePrisma();
    const fetchImpl=vi.fn(async (_url:string,_init:RequestInit)=>fetchImpl.mock.calls.length===1
      ?ok({choices:[{message:{content:null,tool_calls:[{id:'c1',type:'function',function:{name:'channel_health',arguments:'{"days":7}'}}]}}],usage:{prompt_tokens:10,completion_tokens:5}})
      :ok({choices:[{message:{content:'Um número caiu.'}}],usage:{prompt_tokens:20,completion_tokens:3}}));
    const provider=new OpenAiAssistantProvider('sk-test','gpt-5.4-mini','https://fake.local/v1',fetchImpl as unknown as typeof fetch);
    const result=await runAssistant({history:[{role:'user',content:'Algum número caiu?'}],provider,ctx:ctxOf(prisma)});
    expect(result).toMatchObject({reply:'Um número caiu.',toolsUsed:[{name:'channel_health',label:'Consultou a saúde dos números'}],tokens:38});
    const [url,init]=fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://fake.local/v1/chat/completions');
    expect((init.headers as Record<string,string>).authorization).toBe('Bearer sk-test');
    const body=JSON.parse(String(init.body)) as {model:string;messages:Array<{role:string;content:string}>;tools:unknown[]};
    expect(body.model).toBe('gpt-5.4-mini');expect(body.messages[0]!.content).toMatch(/Nunca publique/);expect(body.tools.length).toBe(7);
    const second=JSON.parse(String(fetchImpl.mock.calls[1]![1].body)) as {messages:Array<{role:string;content:string}>};
    expect(second.messages.at(-1)).toMatchObject({role:'tool'});expect(second.messages.at(-1)!.content).toContain('*********4321');
  });
  it(`para em ${MAX_STEPS} passos (último sem ferramentas)`,async()=>{
    const {prisma}=makePrisma();
    const fetchImpl=vi.fn(async ()=>ok({choices:[{message:{content:'parcial',tool_calls:[{id:'c',type:'function',function:{name:'list_flows',arguments:'{}'}}]}}]}));
    const provider=new OpenAiAssistantProvider('k','m','https://fake.local/v1',fetchImpl as unknown as typeof fetch);
    const result=await runAssistant({history:[{role:'user',content:'loop'}],provider,ctx:ctxOf(prisma)});
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_STEPS);
    expect(JSON.parse(String((fetchImpl.mock.calls.at(-1) as unknown as [string,RequestInit])[1].body)).tools).toBeUndefined();
    expect(result.reply).toBe('parcial');
  });
  it('erro HTTP do provedor vira AssistantProviderError sem vazar a chave',async()=>{
    const {prisma}=makePrisma();
    const provider=new OpenAiAssistantProvider('sk-secret','m','https://fake.local/v1',(async ()=>new Response('{}',{status:401})) as unknown as typeof fetch);
    await expect(runAssistant({history:[{role:'user',content:'oi'}],provider,ctx:ctxOf(prisma)})).rejects.toThrow(/HTTP 401/);
    await expect(runAssistant({history:[{role:'user',content:'oi'}],provider,ctx:ctxOf(prisma)})).rejects.not.toThrow(/sk-secret/);
  });
  it('provedor falso determinístico chama as ferramentas reais',async()=>{
    const {prisma,tx}=makePrisma();
    const created=await runAssistant({history:[{role:'user',content:'Crie um fluxo de boas-vindas'}],provider:new FakeAssistantProvider(),ctx:ctxOf(prisma)});
    expect(created.links[0]!.href).toBe('/playbooks/pb_new/editor');expect(tx.playbook.create).toHaveBeenCalled();
    const stats=await runAssistant({history:[{role:'user',content:'Como foram as conversas?'}],provider:new FakeAssistantProvider(),ctx:ctxOf(prisma)});
    expect(stats.toolsUsed[0]!.name).toBe('conversation_stats');expect(stats.reply).toMatch(/mensagens recebidas/);
  });
});
