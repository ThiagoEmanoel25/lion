import {Prisma,type PrismaClient} from '@prisma/client';
import {DomainError,can} from '@nexo/domain';
import {createDraftPlaybook,saveDraftVersion} from '../playbooks/routes.js';

// Server-side context: the AI never chooses workspaceId/userId.
export type ToolContext={prisma:PrismaClient;workspaceId:string;userId:string;role:string;invalidAttempts:number};
export type ToolOutcome={result:unknown;link?:{label:string;href:string}};
type Tool={name:string;label:string;permission:string;description:string;parameters:Record<string,unknown>;run:(ctx:ToolContext,args:Record<string,unknown>)=>Promise<ToolOutcome>};

export const DEFAULT_DAYS=7,MAX_DAYS=90,MAX_INVALID_ATTEMPTS=2;
const DAY_MS=86_400_000;
export function periodDays(value:unknown){const n=typeof value==='number'&&Number.isFinite(value)?Math.round(value):DEFAULT_DAYS;return Math.min(MAX_DAYS,Math.max(1,n))}
export function periodStart(days:number,now=Date.now()){return new Date(now-days*DAY_MS)}
export function maskPhone(phone:string|null|undefined){const digits=(phone??'').replace(/\D/g,'');return digits.length<=4?'****':`${'*'.repeat(Math.min(digits.length-4,9))}${digits.slice(-4)}`}
const text=(value:unknown,max:number)=>typeof value==='string'?value.trim().slice(0,max):'';
const num=(value:unknown)=>typeof value==='bigint'?Number(value):typeof value==='number'?value:Number(value??0)||0;

type Node={id:string;kind:string;name:string;config?:Record<string,unknown>;position?:{x:number;y:number}};
type Edge={id:string;source:string;target:string;port?:string;isDefault?:boolean;condition?:{value?:unknown}};
type Definition={start?:string;nodes?:Node[];edges?:Edge[]};
// Short, readable summary for the model (and so it does not need the whole JSON to describe a flow).
export function summarizeDefinition(definition:unknown){
  const d=(definition??{}) as Definition;const nodes=Array.isArray(d.nodes)?d.nodes:[];const edges=Array.isArray(d.edges)?d.edges:[];
  return {start:d.start,blocks:nodes.slice(0,100).map(n=>({id:n.id,kind:n.kind,name:text(n.name,80)})),links:edges.slice(0,200).map(e=>`${e.source} -> ${e.target}${e.port?` [${e.port}]`:''}${e.isDefault?' [padrão]':''}${e.condition?.value!==undefined?` [${String(e.condition.value).slice(0,40)}]`:''}`)};
}
// The model often forgets positions/settings: fill them so validation focuses on real problems.
export function normalizeDefinition(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))return value;
  const d={...(value as Record<string,unknown>)};
  if(Array.isArray(d.nodes))d.nodes=d.nodes.map((n,i)=>n&&typeof n==='object'&&!(n as Node).position?{...(n as Node),position:{x:80+(i%6)*260,y:160+Math.floor(i/6)*220}}:n);
  if(!Array.isArray(d.edges))d.edges=[];
  return d;
}

function invalid(ctx:ToolContext,issues:unknown){
  ctx.invalidAttempts+=1;
  const list=(Array.isArray(issues)?issues:[]).filter(i=>(i as {level?:string}).level!=='warning').slice(0,20);
  return {result:{saved:false,issues:list,instruction:ctx.invalidAttempts>=MAX_INVALID_ATTEMPTS?'Limite de tentativas atingido: NÃO tente salvar de novo; explique os problemas ao usuário.':'Corrija os problemas e chame a ferramenta de novo com a definição completa.'}};
}
async function draftWrite(ctx:ToolContext,write:()=>Promise<{id:string;name?:string;version?:number}>,label:string):Promise<ToolOutcome>{
  if(ctx.invalidAttempts>=MAX_INVALID_ATTEMPTS)return {result:{saved:false,error:'Limite de tentativas atingido. Explique os problemas ao usuário.'}};
  try{const saved=await write();const href=`/playbooks/${saved.id}/editor`;return {result:{saved:true,status:'rascunho (não publicado)',playbookId:saved.id,...(saved.version?{version:saved.version}:{}),editorLink:href},link:{label,href}}}
  catch(error){
    if(error instanceof DomainError&&error.code==='INVALID_AUTOMATION')return invalid(ctx,error.details);
    if(error instanceof DomainError)return {result:{saved:false,error:error.message,code:error.code,...(error.details&&typeof error.details==='object'?{details:error.details}:{})}};
    throw error;
  }
}

const daysParam={days:{type:'integer',minimum:1,maximum:MAX_DAYS,description:`Período em dias (padrão ${DEFAULT_DAYS}, máximo ${MAX_DAYS}).`}};
const definitionParam={type:'object',description:'Definição COMPLETA do fluxo: {start, nodes:[{id,kind,name,config,position?}], edges:[{id,source,target,port?,condition?,isDefault?}]}.'};

export const TOOLS:Tool[]=[
  {name:'list_flows',label:'Listou os fluxos',permission:'playbook.read',description:'Lista até 50 fluxos do workspace (id, nome, status, última versão).',parameters:{type:'object',properties:{search:{type:'string',description:'Filtro opcional pelo nome.'}},additionalProperties:false},
    async run(ctx,args){
      const search=text(args.search,80);
      const rows=await ctx.prisma.playbook.findMany({where:{workspaceId:ctx.workspaceId,...(search?{name:{contains:search,mode:'insensitive'}}:{})},select:{id:true,name:true,status:true,updatedAt:true,activeVersion:{select:{version:true}},versions:{orderBy:{version:'desc'},take:1,select:{version:true}}},orderBy:{updatedAt:'desc'},take:50});
      return {result:{flows:rows.map(r=>({id:r.id,name:r.name,status:r.status,latestVersion:r.versions[0]?.version??0,publishedVersion:r.activeVersion?.version??null,updatedAt:r.updatedAt}))}};
    }},
  {name:'get_flow',label:'Leu um fluxo',permission:'playbook.read',description:'Lê um fluxo: resumo dos blocos/ligações, versão mais recente (use como expectedVersion ao editar) e a definição completa.',parameters:{type:'object',properties:{playbookId:{type:'string'}},required:['playbookId'],additionalProperties:false},
    async run(ctx,args){
      const row=await ctx.prisma.playbook.findFirst({where:{id:text(args.playbookId,40),workspaceId:ctx.workspaceId},select:{id:true,name:true,status:true,activeVersion:{select:{version:true}},versions:{orderBy:{version:'desc'},take:1,select:{version:true,definition:true}}}});
      if(!row)return {result:{error:'Fluxo não encontrado neste workspace.'}};
      const latest=row.versions[0];const full=JSON.stringify(latest?.definition??null);
      return {result:{id:row.id,name:row.name,status:row.status,latestVersion:latest?.version??0,publishedVersion:row.activeVersion?.version??null,summary:summarizeDefinition(latest?.definition),definition:full.length<=40_000?latest?.definition:'(grande demais; use o resumo)'}};
    }},
  {name:'create_flow_draft',label:'Criou um rascunho de fluxo',permission:'playbook.write',description:'Cria um fluxo NOVO como rascunho (nunca publica). A definição é validada; se inválida, devolve os problemas.',parameters:{type:'object',properties:{name:{type:'string',minLength:3,maxLength:120},description:{type:'string',maxLength:500},definition:definitionParam},required:['name','definition'],additionalProperties:false},
    async run(ctx,args){
      const name=text(args.name,120);if(name.length<3)return {result:{saved:false,error:'Nome precisa ter ao menos 3 caracteres.'}};
      const description=text(args.description,500)||undefined;
      return draftWrite(ctx,()=>createDraftPlaybook(ctx.prisma,ctx,{name,...(description?{description}:{})},normalizeDefinition(args.definition)),`Abrir “${name}” no editor`);
    }},
  {name:'update_flow_draft',label:'Editou um fluxo (nova versão de rascunho)',permission:'playbook.write',description:'Salva uma NOVA VERSÃO DE RASCUNHO de um fluxo existente (não publica). Leia o fluxo antes com get_flow e envie a definição completa e expectedVersion = latestVersion.',parameters:{type:'object',properties:{playbookId:{type:'string'},expectedVersion:{type:'integer',minimum:0},definition:definitionParam},required:['playbookId','expectedVersion','definition'],additionalProperties:false},
    async run(ctx,args){
      const id=text(args.playbookId,40);const expected=typeof args.expectedVersion==='number'?Math.trunc(args.expectedVersion):-1;
      if(expected<0)return {result:{saved:false,error:'Informe expectedVersion (latestVersion de get_flow).'}};
      return draftWrite(ctx,async()=>{const v=await saveDraftVersion(ctx.prisma,ctx,id,expected,normalizeDefinition(args.definition));return {id,version:v.version}},'Abrir o fluxo editado no editor');
    }},
  {name:'conversation_stats',label:'Consultou estatísticas de conversas',permission:'analytics.read',description:'Conversas e mensagens: volume por dia, novos contatos, recebidas/enviadas, falhas de envio, tempo médio da 1ª resposta e por número.',parameters:{type:'object',properties:daysParam,additionalProperties:false},
    async run(ctx,args){return {result:await conversationStats(ctx,periodDays(args.days))}}},
  {name:'flow_stats',label:'Consultou o desempenho dos fluxos',permission:'analytics.read',description:'Execuções de fluxos por status, conclusão, falhas e em quais blocos os contatos param (execuções aguardando/falhas).',parameters:{type:'object',properties:daysParam,additionalProperties:false},
    async run(ctx,args){return {result:await flowStats(ctx,periodDays(args.days))}}},
  {name:'channel_health',label:'Consultou a saúde dos números',permission:'analytics.read',description:'Status atual dos números/canais de WhatsApp, quedas recentes e o último alerta de conexão.',parameters:{type:'object',properties:daysParam,additionalProperties:false},
    async run(ctx,args){return {result:await channelHealth(ctx,periodDays(args.days))}}}
];

export const toolsFor=(role:string)=>TOOLS.filter(t=>can(role as never,t.permission));
export const toolLabel=(name:string)=>TOOLS.find(t=>t.name===name)?.label??name;

export async function runTool(ctx:ToolContext,name:string,rawArgs:string):Promise<ToolOutcome>{
  const tool=TOOLS.find(t=>t.name===name);
  if(!tool)return {result:{error:`Ferramenta desconhecida: ${name.slice(0,40)}. Publicar, apagar ou arquivar fluxos não é permitido pelo assistente.`}};
  if(!can(ctx.role as never,tool.permission))return {result:{error:'Você não tem permissão para esta ação.'}};
  let args:Record<string,unknown>={};
  try{const parsed=JSON.parse(rawArgs||'{}') as unknown;if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))args=parsed as Record<string,unknown>}catch{return {result:{error:'Argumentos inválidos (JSON).'}}}
  return tool.run(ctx,args);
}

async function workspaceTimezone(ctx:ToolContext){const w=await ctx.prisma.workspace.findUnique({where:{id:ctx.workspaceId},select:{timezone:true}});return w?.timezone||'America/Sao_Paulo'}

export async function conversationStats(ctx:ToolContext,requestedDays:number){
  const days=periodDays(requestedDays);const since=periodStart(days);const ws=ctx.workspaceId;const tz=await workspaceTimezone(ctx);
  const [daily,byChannel,firstResponse,newContacts,newConversations]=await Promise.all([
    ctx.prisma.$queryRaw<Array<{day:string;inbound:number;outbound:number;failed:number}>>(Prisma.sql`SELECT to_char(date_trunc('day',"createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz}),'YYYY-MM-DD') AS day, count(*) FILTER (WHERE direction='INBOUND')::int AS inbound, count(*) FILTER (WHERE direction='OUTBOUND')::int AS outbound, count(*) FILTER (WHERE status='FAILED')::int AS failed FROM "Message" WHERE "workspaceId"=${ws} AND "createdAt">=${since} AND type NOT IN ('NOTE','SYSTEM') GROUP BY 1 ORDER BY 1 LIMIT ${MAX_DAYS+1}`),
    ctx.prisma.$queryRaw<Array<{channelId:string;inbound:number;outbound:number;failed:number}>>(Prisma.sql`SELECT c."channelId", count(*) FILTER (WHERE m.direction='INBOUND')::int AS inbound, count(*) FILTER (WHERE m.direction='OUTBOUND')::int AS outbound, count(*) FILTER (WHERE m.status='FAILED')::int AS failed FROM "Message" m JOIN "Conversation" c ON c.id=m."conversationId" AND c."workspaceId"=${ws} WHERE m."workspaceId"=${ws} AND m."createdAt">=${since} AND m.type NOT IN ('NOTE','SYSTEM') GROUP BY 1 ORDER BY 2 DESC LIMIT 50`),
    ctx.prisma.$queryRaw<Array<{avg:number|null;n:number}>>(Prisma.sql`SELECT avg(extract(epoch FROM ("firstResponseAt"-"createdAt")))::float AS avg, count(*)::int AS n FROM "Conversation" WHERE "workspaceId"=${ws} AND "createdAt">=${since} AND "firstResponseAt" IS NOT NULL`),
    ctx.prisma.contact.count({where:{workspaceId:ws,createdAt:{gte:since}}}),
    ctx.prisma.conversation.count({where:{workspaceId:ws,createdAt:{gte:since}}})
  ]);
  const channels=byChannel.length?await ctx.prisma.channel.findMany({where:{workspaceId:ws,id:{in:byChannel.map(r=>r.channelId)}},select:{id:true,displayName:true,phoneNumber:true}}):[];
  const names=new Map(channels.map(c=>[c.id,`${c.displayName} (${maskPhone(c.phoneNumber)})`]));
  const perDay=daily.map(r=>({day:r.day,received:num(r.inbound),sent:num(r.outbound),failed:num(r.failed)}));
  const sum=(key:'received'|'sent'|'failed')=>perDay.reduce((s,r)=>s+r[key],0);
  const fr=firstResponse[0];
  return {periodDays:days,since:since.toISOString(),timezone:tz,totals:{messagesReceived:sum('received'),messagesSent:sum('sent'),sendFailures:sum('failed'),newContacts,newConversations},avgFirstResponseSeconds:fr?.avg==null?null:Math.round(num(fr.avg)),conversationsWithFirstResponse:num(fr?.n),perDay,byNumber:byChannel.map(r=>({number:names.get(r.channelId)??'número removido',received:num(r.inbound),sent:num(r.outbound),failed:num(r.failed)}))};
}

export async function flowStats(ctx:ToolContext,requestedDays:number){
  const days=periodDays(requestedDays);const since=periodStart(days);const ws=ctx.workspaceId;
  const [byFlow,stuck]=await Promise.all([
    ctx.prisma.$queryRaw<Array<{playbookId:string;status:string;n:number}>>(Prisma.sql`SELECT pv."playbookId", e.status::text AS status, count(*)::int AS n FROM "Execution" e JOIN "PlaybookVersion" pv ON pv.id=e."playbookVersionId" WHERE e."workspaceId"=${ws} AND e."startedAt">=${since} GROUP BY 1,2 ORDER BY 3 DESC LIMIT 500`),
    ctx.prisma.$queryRaw<Array<{versionId:string;status:string;node:string;n:number}>>(Prisma.sql`SELECT e."playbookVersionId" AS "versionId", e.status::text AS status, e."currentNode" AS node, count(*)::int AS n FROM "Execution" e WHERE e."workspaceId"=${ws} AND e."startedAt">=${since} AND e.status IN ('WAITING','FAILED') AND e."currentNode" IS NOT NULL GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 20`)
  ]);
  const ids=[...new Set(byFlow.map(r=>r.playbookId))];
  const playbooks=ids.length?await ctx.prisma.playbook.findMany({where:{workspaceId:ws,id:{in:ids}},select:{id:true,name:true}}):[];
  const versions=stuck.length?await ctx.prisma.playbookVersion.findMany({where:{id:{in:[...new Set(stuck.map(r=>r.versionId))]},playbook:{workspaceId:ws}},select:{id:true,definition:true,playbook:{select:{name:true}}}}):[];
  const pbName=new Map(playbooks.map(p=>[p.id,p.name]));const versionById=new Map(versions.map(v=>[v.id,v]));
  const flows=new Map<string,{flow:string;total:number;byStatus:Record<string,number>}>();
  for(const r of byFlow){const item=flows.get(r.playbookId)??{flow:pbName.get(r.playbookId)??'fluxo removido',total:0,byStatus:{}};item.total+=num(r.n);item.byStatus[r.status]=(item.byStatus[r.status]??0)+num(r.n);flows.set(r.playbookId,item)}
  const list=[...flows.values()].slice(0,30).map(f=>({...f,completionRate:f.total?Math.round(((f.byStatus.SUCCEEDED??0)/f.total)*100):0}));
  const totals=list.reduce((t,f)=>{for(const [k,v] of Object.entries(f.byStatus))t[k]=(t[k]??0)+v;return t},{} as Record<string,number>);
  return {periodDays:days,since:since.toISOString(),totals,flows:list,stoppingPoints:stuck.flatMap(r=>{const v=versionById.get(r.versionId);if(!v)return [];const node=((v.definition as Definition|null)?.nodes??[]).find(n=>n.id===r.node);return [{flow:v.playbook.name,block:node?`${text(node.name,80)} (${node.kind})`:r.node,status:r.status,executions:num(r.n)}]})};
}

export async function channelHealth(ctx:ToolContext,requestedDays:number){
  const days=periodDays(requestedDays);const since=periodStart(days);const ws=ctx.workspaceId;
  const [channels,alerts]=await Promise.all([
    ctx.prisma.channel.findMany({where:{workspaceId:ws,archivedAt:null},select:{displayName:true,phoneNumber:true,provider:true,status:true,lastInboundAt:true,alertDownSince:true,alertDownSentAt:true,updatedAt:true},orderBy:{createdAt:'asc'},take:50}),
    ctx.prisma.channelAlertSettings.findUnique({where:{workspaceId:ws},select:{enabled:true,lastResult:true}})
  ]);
  const last=alerts?.lastResult as {event?:string;at?:string}|null|undefined;
  return {periodDays:days,since:since.toISOString(),numbers:channels.map(c=>({name:c.displayName,phone:maskPhone(c.phoneNumber),provider:c.provider,status:c.status,downSince:c.alertDownSince,downAlertSentAt:c.alertDownSentAt,droppedInPeriod:Boolean((c.alertDownSince&&c.alertDownSince>=since)||(c.alertDownSentAt&&c.alertDownSentAt>=since)),lastInboundAt:c.lastInboundAt})),summary:channels.reduce((s,c)=>{s[c.status]=(s[c.status]??0)+1;return s},{} as Record<string,number>),alerts:{enabled:alerts?.enabled??false,lastEvent:last?.event??null,lastEventAt:last?.at??null}};
}
