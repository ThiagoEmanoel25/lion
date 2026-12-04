import {afterEach,describe,expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import errors from '../../core/errors.js';
import {FakeAssistantProvider,parseOpenAiStream,type AssistantProvider,type ChatMessage} from './loop.js';
import {CONTEXT_WINDOW,assistantRoutes,prepareContext,titleFrom} from './routes.js';

type Conv={id:string;workspaceId:string;userId:string;title:string|null;summary:string|null;createdAt:Date;updatedAt:Date};
type Msg={id:string;conversationId:string;role:string;content:string;toolsUsed:unknown;links:unknown;tokens:number;createdAt:Date};
const match=(row:Record<string,unknown>,where:Record<string,unknown>)=>Object.entries(where).every(([k,v])=>row[k]===v);

function memoryPrisma(){
  const convs:Conv[]=[];const msgs:Msg[]=[];let seq=0;const tick=()=>new Date(Date.now()+seq);
  const prisma={
    assistantConversation:{
      findMany:vi.fn(async (a:{where:Record<string,unknown>})=>convs.filter(c=>match(c,a.where)).map(({id,title,updatedAt})=>({id,title,updatedAt}))),
      create:vi.fn(async (a:{data:{workspaceId:string;userId:string}})=>{const c={id:`c${++seq}`,title:null,summary:null,createdAt:tick(),updatedAt:tick(),...a.data};convs.push(c);return {id:c.id,title:c.title,updatedAt:c.updatedAt}}),
      findFirst:vi.fn(async (a:{where:Record<string,unknown>})=>{const c=convs.find(x=>match(x,a.where));return c?{...c,messages:msgs.filter(m=>m.conversationId===c.id)}:null}),
      updateMany:vi.fn(async (a:{where:Record<string,unknown>;data:Partial<Conv>})=>{const l=convs.filter(c=>match(c,a.where));l.forEach(c=>Object.assign(c,a.data));return {count:l.length}}),
      deleteMany:vi.fn(async (a:{where:Record<string,unknown>})=>{const l=convs.filter(c=>match(c,a.where));l.forEach(c=>convs.splice(convs.indexOf(c),1));return {count:l.length}}),
      update:vi.fn(async (a:{where:{id:string};data:Partial<Conv>})=>Object.assign(convs.find(c=>c.id===a.where.id)!,a.data))
    },
    assistantMessage:{
      create:vi.fn(async (a:{data:Partial<Msg>&{conversationId:string;role:string;content:string}})=>{const m={id:`m${++seq}`,toolsUsed:[],links:[],tokens:0,createdAt:tick(),...a.data};msgs.push(m);return {id:m.id}}),
      findMany:vi.fn(async (a:{where:{conversationId:string};take:number})=>msgs.filter(m=>m.conversationId===a.where.conversationId).reverse().slice(0,a.take))
    },
    workspace:{findUnique:vi.fn(async ()=>({timezone:'America/Sao_Paulo',openaiApiKeyEncrypted:null}))},
    usageRecord:{create:vi.fn()},
    channel:{findMany:vi.fn(async ()=>[{displayName:'Vendas',phoneNumber:'+5511987654321',provider:'baileys',status:'CONNECTED',lastInboundAt:null,alertDownSince:null,alertDownSentAt:null,updatedAt:new Date()}])},
    channelAlertSettings:{findUnique:vi.fn(async ()=>null)}
  };
  return {prisma,convs,msgs};
}

async function buildTestApp(provider?:AssistantProvider){
  const mem=memoryPrisma();
  const app=Fastify({logger:false,forceCloseConnections:true});
  await app.register(errors);
  app.decorate('prisma',mem.prisma as never);
  app.decorate('redis',{eval:vi.fn(async ()=>1)} as never);
  app.decorate('authenticate',async (request:{headers:Record<string,unknown>;auth:unknown})=>{const [workspaceId,userId]=String(request.headers['x-test-auth']??'ws1:u1').split(':');request.auth={workspaceId,userId,role:'ADMIN'}});
  await app.register(assistantRoutes,provider?{provider}:{});
  return {app,...mem};
}
const parseSse=(body:string)=>body.split('\n\n').filter(b=>b.startsWith('event:')).map(b=>{const [e,d]=b.split('\n');return {event:e!.slice(7),data:JSON.parse(d!.slice(6)) as Record<string,unknown>}});

afterEach(()=>{vi.unstubAllEnvs()});

describe('assistente: parser de stream OpenAI',()=>{
  it('junta texto e tool_calls fragmentados (inclusive linha quebrada entre pedaços)',async()=>{
    const lines=[
      {choices:[{delta:{content:'Olá, '}}]},
      {choices:[{delta:{content:'mundo'}}]},
      {choices:[{delta:{tool_calls:[{index:0,id:'c1',function:{name:'channel_',arguments:'{"da'}}]}}]},
      {choices:[{delta:{tool_calls:[{index:1,id:'c2',function:{name:'list_flows',arguments:'{}'}}]}}]},
      {choices:[{delta:{tool_calls:[{index:0,function:{name:'health',arguments:'ys":7}'}}]}}]},
      {choices:[],usage:{prompt_tokens:10,completion_tokens:4}}
    ].map(c=>`data: ${JSON.stringify(c)}\r\n\r\n`).join('')+': keepalive\n\ndata: [DONE]\n\n';
    const enc=new TextEncoder();const pieces=[lines.slice(0,17),lines.slice(17,90),lines.slice(90)].map(p=>enc.encode(p));
    const deltas:string[]=[];
    const reply=await parseOpenAiStream((async function*(){yield* pieces})(),t=>deltas.push(t));
    expect(deltas).toEqual(['Olá, ','mundo']);
    expect(reply).toEqual({message:{content:'Olá, mundo',tool_calls:[{id:'c1',type:'function',function:{name:'channel_health',arguments:'{"days":7}'}},{id:'c2',type:'function',function:{name:'list_flows',arguments:'{}'}}]},tokens:14});
  });
});

describe('assistente: memória e títulos',()=>{
  it('título = primeira pergunta, espaços normalizados, até 60 caracteres',()=>{
    expect(titleFrom('  Como   foram\nas conversas? ')).toBe('Como foram as conversas?');
    expect(titleFrom('x'.repeat(80))).toHaveLength(60);
  });
  it('até 12 mensagens não resume; acima disso resume as antigas e envia só as últimas 12',async()=>{
    const provider=new FakeAssistantProvider();const spy=vi.spyOn(provider,'summarize');
    const make=(n:number)=>Array.from({length:n},(_,i)=>({role:i%2?'assistant':'user',content:`msg ${i}`}));
    const small=await prepareContext(make(12),null,provider,new AbortController().signal);
    expect(small).toMatchObject({summary:null,summaryChanged:false});expect(small.history).toHaveLength(12);expect(spy).not.toHaveBeenCalled();
    const big=await prepareContext(make(15),'antigo',provider,new AbortController().signal);
    expect(big.history).toHaveLength(CONTEXT_WINDOW);expect(big.history[0]!.content).toBe('msg 3');
    expect(spy.mock.calls[0]![0]).toContain('Resumo anterior: antigo');expect(spy.mock.calls[0]![0]).toContain('Usuário: msg 0');expect(spy.mock.calls[0]![0]).not.toContain('msg 3');
    expect(big.summaryChanged).toBe(true);expect(big.summary).toMatch(/^Resumo de/);
  });
});

describe('assistente: rotas de conversa (isolamento por workspace+usuário)',()=>{
  it('lista/lê/renomeia/apaga só a própria conversa; outra → 404',async()=>{
    const {app,convs}=await buildTestApp();
    const mine=(await app.inject({method:'POST',url:'/v1/assistant/conversations'})).json() as {id:string;title:null};
    expect(mine.title).toBeNull();
    const other=(await app.inject({method:'POST',url:'/v1/assistant/conversations',headers:{'x-test-auth':'ws1:u2'}})).json() as {id:string};
    await app.inject({method:'POST',url:'/v1/assistant/conversations',headers:{'x-test-auth':'ws2:u1'}});
    expect(convs).toHaveLength(3);
    const list=(await app.inject({url:'/v1/assistant/conversations'})).json() as Array<{id:string}>;
    expect(list.map(c=>c.id)).toEqual([mine.id]);
    expect((await app.inject({url:`/v1/assistant/conversations/${other.id}`})).statusCode).toBe(404);
    expect((await app.inject({url:`/v1/assistant/conversations/${mine.id}`,headers:{'x-test-auth':'ws2:u1'}})).statusCode).toBe(404);
    expect((await app.inject({method:'PATCH',url:`/v1/assistant/conversations/${other.id}`,payload:{title:'x'}})).statusCode).toBe(404);
    expect((await app.inject({method:'DELETE',url:`/v1/assistant/conversations/${other.id}`})).statusCode).toBe(404);
    expect((await app.inject({method:'POST',url:`/v1/assistant/conversations/${other.id}/messages`,payload:{content:'oi'}})).statusCode).toBe(404);
    expect((await app.inject({method:'PATCH',url:`/v1/assistant/conversations/${mine.id}`,payload:{title:'Novo'}})).json()).toEqual({id:mine.id,title:'Novo'});
    expect((await app.inject({method:'DELETE',url:`/v1/assistant/conversations/${mine.id}`})).statusCode).toBe(204);
    expect(convs.map(c=>c.id)).toContain(other.id);expect(convs).toHaveLength(2);
    await app.close();
  });
});

describe('assistente: streaming SSE',()=>{
  it('provedor falso: start, tool running/done, deltas e done; salva mensagens e título',async()=>{
    vi.stubEnv('ASSISTANT_FAKE_PROVIDER','1');vi.stubEnv('NODE_ENV','test');
    const {app,msgs,convs}=await buildTestApp();
    const {id}=(await app.inject({method:'POST',url:'/v1/assistant/conversations'})).json() as {id:string};
    const res=await app.inject({method:'POST',url:`/v1/assistant/conversations/${id}/messages`,payload:{content:'Algum número caiu?'}});
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);expect(res.headers['x-accel-buffering']).toBe('no');expect(res.headers['cache-control']).toMatch(/no-transform/);
    const events=parseSse(res.body);
    const kinds=events.map(e=>e.event);
    expect(kinds[0]).toBe('start');expect(kinds.slice(1,3)).toEqual(['tool','tool']);expect(kinds.at(-1)).toBe('done');
    expect(events[1]!.data).toEqual({name:'channel_health',label:'Consultou a saúde dos números',status:'running'});
    expect(events[2]!.data).toMatchObject({status:'done'});
    const deltas=events.filter(e=>e.event==='delta').map(e=>e.data.text as string);
    expect(deltas.length).toBeGreaterThan(3);
    const done=events.at(-1)!.data;expect(deltas.join('')).toBe(done.content);
    expect(done.toolsUsed).toEqual([{name:'channel_health',label:'Consultou a saúde dos números'}]);
    expect(msgs.map(m=>m.role)).toEqual(['user','assistant']);expect(msgs[1]!.id).toBe(done.messageId);expect(msgs[0]!.id).toBe(events[0]!.data.messageId);
    expect(convs[0]!.title).toBe('Algum número caiu?');
    await app.close();
  });
  it('sem chave da OpenAI: evento error NEEDS_KEY e nada salvo',async()=>{
    vi.stubEnv('ASSISTANT_FAKE_PROVIDER','0');
    const {app,msgs}=await buildTestApp();
    const {id}=(await app.inject({method:'POST',url:'/v1/assistant/conversations'})).json() as {id:string};
    const res=await app.inject({method:'POST',url:`/v1/assistant/conversations/${id}/messages`,payload:{content:'oi'}});
    expect(parseSse(res.body)).toEqual([{event:'error',data:{code:'NEEDS_KEY',message:expect.stringMatching(/chave da OpenAI/)}}]);
    expect(msgs).toHaveLength(0);
    await app.close();
  });
  it('resumo: com mais de 12 mensagens salva summary e envia summary + últimas 12',async()=>{
    const seen:ChatMessage[][]=[];
    const provider:AssistantProvider={summarize:async text=>({text:`R(${text.split('\n').length})`,tokens:0}),complete:async (messages,_t,_s,onDelta)=>{seen.push(messages);onDelta?.('ok');return {message:{content:'ok'},tokens:0}}};
    const {app,convs}=await buildTestApp(provider);
    const {id}=(await app.inject({method:'POST',url:'/v1/assistant/conversations'})).json() as {id:string};
    for(let i=0;i<7;i++)await app.inject({method:'POST',url:`/v1/assistant/conversations/${id}/messages`,payload:{content:`pergunta ${i}`}});
    expect(convs[0]!.summary).toBe('R(1)');
    const last=seen.at(-1)!;
    expect(last.filter(m=>m.role!=='system')).toHaveLength(12);
    expect(last[1]).toMatchObject({role:'system',content:expect.stringContaining('R(1)')});
    expect(convs[0]!.title).toBe('pergunta 0');
    await app.close();
  });
  it('cancelamento: cliente aborta, provedor recebe abort e o parcial é salvo com "(interrompida)"',async()=>{
    let providerAborted=false;
    const provider:AssistantProvider={summarize:async()=>({text:'',tokens:0}),complete:(_m,_t,signal,onDelta)=>new Promise((_resolve,reject)=>{onDelta?.('Resposta parcial');signal.addEventListener('abort',()=>{providerAborted=true;reject(new Error('aborted'))})})};
    const {app,msgs}=await buildTestApp(provider);
    await app.listen({port:0,host:'127.0.0.1'});
    const base=`http://127.0.0.1:${(app.server.address() as {port:number}).port}`;
    const {id}=await (await fetch(`${base}/v1/assistant/conversations`,{method:'POST'})).json() as {id:string};
    const controller=new AbortController();
    const res=await fetch(`${base}/v1/assistant/conversations/${id}/messages`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({content:'oi'}),signal:controller.signal});
    const reader=res.body!.getReader();let text='';
    while(!text.includes('event: delta')){const {value}=await reader.read();text+=new TextDecoder().decode(value)}
    controller.abort();
    await vi.waitFor(()=>expect(msgs.find(m=>m.role==='assistant')?.content).toBe('Resposta parcial (interrompida)'));
    expect(providerAborted).toBe(true);
    await app.close();
  });
  it('timeout total vira evento error TIMEOUT (sem 500)',async()=>{
    const provider:AssistantProvider={summarize:async()=>({text:'',tokens:0}),complete:(_m,_t,signal)=>new Promise((_r,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted'))))};
    vi.spyOn(AbortSignal,'timeout').mockImplementation(()=>{const c=new AbortController();setTimeout(()=>c.abort(),20);return c.signal});
    const {app,msgs}=await buildTestApp(provider);
    const {id}=(await app.inject({method:'POST',url:'/v1/assistant/conversations'})).json() as {id:string};
    const res=await app.inject({method:'POST',url:`/v1/assistant/conversations/${id}/messages`,payload:{content:'oi'}});
    expect(res.statusCode).toBe(200);
    expect(parseSse(res.body).map(e=>e.event)).toEqual(['start','error']);
    expect(parseSse(res.body)[1]!.data.code).toBe('TIMEOUT');
    expect(msgs.at(-1)!.content).toBe('(interrompida)');
    vi.restoreAllMocks();
    await app.close();
  });
});
