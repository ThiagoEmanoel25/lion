import type {FastifyPluginAsync} from 'fastify';
import {z} from 'zod';
import {DomainError} from '@nexo/domain';
import {decryptWebhookSecret} from '../webhooks/generic.js';
import {RATE_SCRIPT} from '../playbooks/integration-test.js';
import {AssistantAbortError,AssistantProviderError,DEFAULT_MODEL,FakeAssistantProvider,OpenAiAssistantProvider,fakeProviderAllowed,runAssistant,type AssistantProvider} from './loop.js';

export const MessageInput=z.object({content:z.string().trim().min(1).max(4000)}).strict();
export const TitleInput=z.object({title:z.string().trim().min(1).max(60)}).strict();
const IdParams=z.object({id:z.string().min(1).max(40)});
const RATE_PER_MINUTE=Number(process.env.ASSISTANT_RATE_MAX??15);
export const CONTEXT_WINDOW=12,HEARTBEAT_MS=15_000,INTERRUPTED_SUFFIX=' (interrompida)';
type StoredMessage={role:string;content:string};

export const titleFrom=(content:string)=>content.replace(/\s+/g,' ').trim().slice(0,60);

/** Contexto enviado à IA: summary das mensagens antigas (atualizado quando passa de 12) + últimas 12. */
export async function prepareContext(messages:StoredMessage[],summary:string|null,provider:AssistantProvider,signal:AbortSignal){
  const history=messages.slice(-CONTEXT_WINDOW).map(m=>({role:m.role==='assistant'?'assistant' as const:'user' as const,content:m.content}));
  if(messages.length<=CONTEXT_WINDOW)return {history,summary,summaryChanged:false,tokens:0};
  const older=messages.slice(0,-CONTEXT_WINDOW).map(m=>`${m.role==='assistant'?'Assistente':'Usuário'}: ${m.content.slice(0,500)}`).join('\n');
  const result=await provider.summarize(`${summary?`Resumo anterior: ${summary}\n`:''}${older}`,signal);
  return {history,summary:result.text||summary,summaryChanged:Boolean(result.text)&&result.text!==summary,tokens:result.tokens};
}

const notFound=()=>new DomainError('NOT_FOUND','Conversa não encontrada.',404);

export const assistantRoutes:FastifyPluginAsync<{provider?:AssistantProvider}>=async (app,opts)=>{
  if(process.env.ASSISTANT_FAKE_PROVIDER==='1'&&!fakeProviderAllowed())app.log.warn('ASSISTANT_FAKE_PROVIDER ignorado em produção');
  const own=(request:{auth:{workspaceId:string;userId:string}},id:string)=>({id,workspaceId:request.auth.workspaceId,userId:request.auth.userId});

  app.get('/v1/assistant/conversations',{preHandler:[app.authenticate]},async request=>
    app.prisma.assistantConversation.findMany({where:{workspaceId:request.auth.workspaceId,userId:request.auth.userId},select:{id:true,title:true,updatedAt:true},orderBy:{updatedAt:'desc'},take:30}));

  app.post('/v1/assistant/conversations',{preHandler:[app.authenticate]},async (request,reply)=>{
    const row=await app.prisma.assistantConversation.create({data:{workspaceId:request.auth.workspaceId,userId:request.auth.userId},select:{id:true,title:true,updatedAt:true}});
    return reply.code(201).send(row);
  });

  app.get('/v1/assistant/conversations/:id',{preHandler:[app.authenticate]},async request=>{
    const {id}=IdParams.parse(request.params);
    const row=await app.prisma.assistantConversation.findFirst({where:own(request,id),select:{id:true,title:true,messages:{orderBy:{createdAt:'asc'},take:200,select:{id:true,role:true,content:true,toolsUsed:true,links:true,createdAt:true}}}});
    if(!row)throw notFound();
    return row;
  });

  app.patch('/v1/assistant/conversations/:id',{preHandler:[app.authenticate]},async request=>{
    const {id}=IdParams.parse(request.params);const {title}=TitleInput.parse(request.body);
    const {count}=await app.prisma.assistantConversation.updateMany({where:own(request,id),data:{title}});
    if(!count)throw notFound();
    return {id,title};
  });

  app.delete('/v1/assistant/conversations/:id',{preHandler:[app.authenticate]},async (request,reply)=>{
    const {id}=IdParams.parse(request.params);
    const {count}=await app.prisma.assistantConversation.deleteMany({where:own(request,id)});
    if(!count)throw notFound();
    return reply.code(204).send();
  });

  app.post('/v1/assistant/conversations/:id/messages',{preHandler:[app.authenticate]},async (request,reply)=>{
    const {id}=IdParams.parse(request.params);const {content}=MessageInput.parse(request.body);
    const {workspaceId,userId,role}=request.auth;
    const conversation=await app.prisma.assistantConversation.findFirst({where:own(request,id),select:{id:true,title:true,summary:true}});
    if(!conversation)throw notFound();

    // A partir daqui a resposta é SSE: todo erro vira evento `error` (nunca 500 com stream aberto).
    reply.hijack();
    const raw=reply.raw;
    raw.writeHead(200,{...reply.getHeaders() as Record<string,string>,'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform','connection':'keep-alive','x-accel-buffering':'no','x-request-id':request.id});
    raw.flushHeaders?.();
    const send=(event:string,data:unknown)=>{if(!raw.writableEnded&&!raw.destroyed)raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)};
    const heartbeat=setInterval(()=>{if(!raw.writableEnded&&!raw.destroyed)raw.write(': ping\n\n')},HEARTBEAT_MS);
    const controller=new AbortController();
    // 'close' da resposta indica que o cliente abortou (o 'close' do request no Node ≥16 dispara ao fim do corpo).
    raw.on('close',()=>{if(!raw.writableFinished)controller.abort()});
    let partial='';
    try{
      if(Number(await app.redis.eval(RATE_SCRIPT,1,`rate:assistant:${userId}:${Math.floor(Date.now()/60_000)}`,70))>RATE_PER_MINUTE)return send('error',{code:'RATE_LIMITED',message:'Muitas perguntas seguidas. Aguarde um minuto.'});
      let provider:AssistantProvider;let real=false;
      if(opts.provider)provider=opts.provider;
      else if(fakeProviderAllowed())provider=new FakeAssistantProvider();
      else{
        const workspace=await app.prisma.workspace.findUnique({where:{id:workspaceId},select:{openaiApiKeyEncrypted:true}});
        let key:string|null=null;
        if(workspace?.openaiApiKeyEncrypted){try{key=decryptWebhookSecret(workspace.openaiApiKeyEncrypted)}catch{key=null}}
        if(!key)return send('error',{code:'NEEDS_KEY',message:'Para usar o assistente, cadastre a chave da OpenAI em Configurações → Inteligência artificial.'});
        provider=new OpenAiAssistantProvider(key,process.env.ASSISTANT_MODEL||DEFAULT_MODEL);real=true;
      }
      const userMessage=await app.prisma.assistantMessage.create({data:{conversationId:id,role:'user',content},select:{id:true}});
      await app.prisma.assistantConversation.update({where:{id},data:conversation.title?{updatedAt:new Date()}:{title:titleFrom(content)}});
      send('start',{messageId:userMessage.id});

      const recent=(await app.prisma.assistantMessage.findMany({where:{conversationId:id},orderBy:{createdAt:'desc'},take:CONTEXT_WINDOW+30,select:{role:true,content:true}})).reverse();
      try{
        const context=await prepareContext(recent,conversation.summary,provider,controller.signal);
        if(context.summaryChanged)await app.prisma.assistantConversation.update({where:{id},data:{summary:context.summary}});
        const result=await runAssistant({history:context.history,summary:context.summary,provider,signal:controller.signal,ctx:{prisma:app.prisma,workspaceId,userId,role,invalidAttempts:0},
          onEvent:event=>{if(event.type==='delta'){partial+=event.text;send('delta',{text:event.text})}else send('tool',{name:event.name,label:event.label,status:event.status})}});
        if(!partial.trim())send('delta',{text:result.reply});
        const tokens=result.tokens+context.tokens;
        const saved=await app.prisma.assistantMessage.create({data:{conversationId:id,role:'assistant',content:result.reply,toolsUsed:result.toolsUsed,links:result.links,tokens},select:{id:true}});
        await app.prisma.assistantConversation.update({where:{id},data:{updatedAt:new Date()}});
        if(real&&tokens>0)await app.prisma.usageRecord.create({data:{workspaceId,kind:'ai_tokens',quantity:tokens,unit:'token',costCents:0,provider:'openai',referenceId:`assistant:${userId}`}});
        request.log.info({tools:result.toolsUsed.map(t=>t.name),tokens},'assistant.chat');
        send('done',{messageId:saved.id,content:result.reply,toolsUsed:result.toolsUsed,links:result.links});
      }catch(error){
        const reason=error instanceof AssistantAbortError?error.reason:controller.signal.aborted?'cancel':null;
        if(reason){
          await app.prisma.assistantMessage.create({data:{conversationId:id,role:'assistant',content:`${partial.trim()}${INTERRUPTED_SUFFIX}`.trim()}});
          request.log.info({reason},'assistant.interrupted');
          if(reason==='timeout')send('error',{code:'TIMEOUT',message:'A resposta demorou demais e foi interrompida. Tente um pedido mais simples.'});
          return;
        }
        throw error;
      }
    }catch(error){
      if(error instanceof AssistantProviderError){request.log.warn({status:error.status},'assistant.provider_error');send('error',{code:'AI_PROVIDER_ERROR',message:error.status===401?'A chave da OpenAI foi recusada. Revise em Configurações → Inteligência artificial.':'O provedor de IA não respondeu. Tente novamente em instantes.'})}
      else{request.log.error({err:error instanceof Error?{name:error.name,code:(error as {code?:unknown}).code}:undefined},'assistant.error');send('error',{code:'INTERNAL',message:'Não foi possível responder agora. Tente novamente.'})}
    }finally{
      clearInterval(heartbeat);
      if(!raw.writableEnded)raw.end();
    }
  });
};
