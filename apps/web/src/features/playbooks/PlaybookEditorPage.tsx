import {useCallback,useEffect,useMemo,useRef,useState,type DragEvent,type ReactNode} from 'react';
import {Link,useNavigate,useParams} from 'react-router-dom';
import {Background,Controls,Handle,MarkerType,MiniMap,Position,ReactFlow,addEdge,useEdges,applyEdgeChanges,applyNodeChanges,type Connection,type Edge,type EdgeChange,type Node,type NodeChange,type NodeProps,type ReactFlowInstance} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {PanelLeftClose,BellRing,SlidersHorizontal,Blocks,Bold,Bot,Building2,ChevronDown,ChevronLeft,ChevronUp,CircleCheck,Clock,Code,Columns3,Copy,GitBranch,Globe2,Headset,Hourglass,Image,Info,Italic,List,LoaderCircle,ArrowRight,Settings2,Pencil,MessageSquare,Mic,Play,Plus,Search,Share2,ShieldCheck,Shuffle,Smile,Sparkles,Square,Sticker,Strikethrough,Tag,Target,Trash2,UploadCloud,Webhook,X,Zap,type LucideIcon} from 'lucide-react';
import type {ImportReport,AutomationDefinition,AutomationEdge,AutomationIssue,AutomationNodeKind,AutomationValidation,KanbanBoard,Playbook,PlaybookVersion} from '../../shared/types/api';
import {useRenamePlaybook,uploadPlaybookAsset,useDistributorCounts,usePlaybook,usePlaybooks,usePublishPlaybook,useSavePlaybookVersion,useUnarchivePlaybook,useSimulatePlaybook,useTestIntegration,useValidatePlaybook} from './api/queries';
import {useAgents} from '../agents/api/queries';
import {useBusinessHours,useChannelFlowSettings,useDepartments,useGlobalVariables,useMetaPixels,useTestMetaPixel,useWorkspace,useWorkspaceAiKey} from '../settings/api/queries';
import {DAY_NAMES,DELAY_UNIT_LABELS,DISPLAY_DAY_ORDER,defaultScheduleDays,delayCfgError,delayConfigOf,delaySummary,isoToLocal,localToIso,type DelayCfg,type DelayUnit} from './delay-config';
import {MANIPULATOR_OPERATION_LABELS,CONTACT_FIELD_PREFIX,FLOW_PREFIX,manipulatorError,manipulatorSummary,splitTarget,type ManipulatorOperation} from './manipulator-config';
import {useContactMeta} from '../contacts/api/queries';
import {useKanbanBoards} from '../kanban/api/queries';
import type {AiAgent,ContactMeta} from '../../shared/types/api';
import {clearDraft,readDraft,writeDraft,type LocalDraft} from './flow-draft';
import {CONDITION_GROUPS,coerceRuleValue,CUSTOM_FIELD_PREFIX,WEEKDAY_LABELS,itemForRule,ruleError,ruleSummary,searchConditionItems,valueKind,type ConditionOperator,type ConditionRule} from './condition-catalog';
import {SimulatorPanel} from './SimulatorPanel';
import {ConfirmDialog} from './FlowDialogs';
import {edgeChangesDirty,nodeChangesDirty} from './flow-changes';
import {flowErrorMessage,unchangedVersion} from './flow-errors';
import {useToast} from '../../shared/ui/Toast';
import {traceClass,traceOf,type SimTrace,type SimView} from './simulator';
import '../../shared/ui/page-kit.css';
import './flow-editor.css';

type FlowNodeData={kind:AutomationNodeKind;name:string;config:Record<string,unknown>;distributorCounts?:Record<string,number>;issueCount?:number};
type FlowNode=Node<FlowNodeData,'automation'>;
type FlowEdgeData={condition?:AutomationEdge['condition'];isDefault?:boolean;priority?:number;port?:AutomationEdge['port']};
type FlowEdge=Edge<FlowEdgeData>;
type TriggerAssociation={channelId:string;channelName:string;slot:'WELCOME'|'DEFAULT_RESPONSE'|'CONVERSATION_RESOLVED'|'HANDOFF_CLOSED'};

const catalog:Array<{kind:AutomationNodeKind;icon:LucideIcon;label:string;description:string;rule:string}>=[
  {kind:'trigger',icon:Zap,label:'Gatilho',description:'Inicia o fluxo',rule:'Aceita apenas o evento (mensagem recebida, etiqueta adicionada ou conversa criada) e, para etiqueta, o id dela. Só um gatilho pode ser o nó inicial.'},
  {kind:'message',icon:MessageSquare,label:'Mensagem',description:'Envia texto, arquivos, mídia, contato e sticker no WhatsApp',rule:'1 a 30 conteúdos: texto, arquivo, mídia, contato, sticker e pausa, enviados em ordem.'},
  {kind:'image',icon:Image,label:'Imagem',description:'Envia imagem com legenda',rule:'Faça upload (até 10 MB) ou use URL HTTPS; legenda opcional de até 1024.'},
  {kind:'audio',icon:Mic,label:'Áudio',description:'Envia áudio ou mensagem de voz',rule:'Faça upload (até 10 MB) ou use URL HTTPS; enviar como voz é opcional.'},
  {kind:'sticker',icon:Sticker,label:'Figurinha',description:'Envia uma figurinha',rule:'Faça upload de WebP compatível (até 10 MB) ou use URL HTTPS.'},
  {kind:'buttons',icon:List,label:'Menu interativo',description:'Oferece até três escolhas',rule:'Texto de 1 a 1024, rodapé até 60 e de 1 a 3 botões com identificador e texto (até 20) únicos.'},
  {kind:'wait_response',icon:Hourglass,label:'Aguarda Resposta',description:'Pausa até o contato responder',rule:'Saída de resposta obrigatória; saída de timeout opcional (não existe ao esperar indefinidamente). Espera máxima de 31 dias; junta mensagens por até 300 s.'},
  {kind:'ai',icon:Bot,label:'Bloco de IA',description:'Chama a IA com prompt próprio',rule:'Exige prompt de sistema. Saída de sucesso grava a resposta na variável; saída de erro grava o motivo.'},
  {kind:'agent',icon:Sparkles,label:'Agente de IA',description:'Responde com um agente cadastrado',rule:'Exige um agente de IA selecionado e ativo.'},
  {kind:'condition',icon:GitBranch,label:'Condicional',description:'Cria caminhos de decisão',rule:'Único bloco com mais de uma saída: precisa de ao menos duas, exatamente uma rota padrão e condição em cada saída não padrão, com prioridades distintas.'},
  {kind:'delay',icon:Clock,label:'Intervalo inteligente',description:'Aguarda antes de continuar',rule:'Duração (1 segundo a 31 dias), data específica ou horários de funcionamento no fuso do workspace.'},
  {kind:'webhook',icon:Webhook,label:'Integração',description:'Faz uma requisição HTTP',rule:'URL válida e obrigatoriamente HTTPS.'},
  {kind:'assign',icon:Building2,label:'Departamento',description:'Define fila ou responsável',rule:'Exige uma fila ou um responsável.'},
  {kind:'tag',icon:Tag,label:'Etiquetas',description:'Adiciona ou remove etiquetas',rule:'Exige ao menos uma etiqueta selecionada ou informada.'},
  {kind:'pixel',icon:Target,label:'Pixel',description:'Envia eventos para o Facebook',rule:'Exige um pixel configurado e o tipo do evento; Compra exige valor. Saídas de sucesso (obrigatória) e erro (opcional).'},
  {kind:'kanban',icon:Columns3,label:'Kanban',description:'Cria ou move o card do contato',rule:'Exige um quadro e uma coluna existentes. Pode criar ou mover, somente criar ou somente mover.'},
  {kind:'flow_jump',icon:Share2,label:'Conexão de Fluxo',description:'Continua em outro fluxo',rule:'Exige um fluxo publicado do mesmo workspace. É um bloco final e não possui saída.'},
  {kind:'distributor',icon:Shuffle,label:'Distribuidor',description:'Divide contatos entre saídas',rule:'Exige de 2 a 10 saídas, cada uma com nome, peso e uma conexão própria.'},
  {kind:'manipulator',icon:SlidersHorizontal,label:'Manipulador',description:'Define ou calcula campos e variáveis',rule:'Exige destino (campo do contato ou variável do fluxo) e operação. Saídas de sucesso (obrigatória) e erro (opcional); divisão por zero e valor não numérico seguem o erro.'},
  {kind:'notification',icon:BellRing,label:'Notificação interna',description:'Avisa a equipe pelo WhatsApp',rule:'Envia para um número E.164 sem criar conversa no inbox. A falha não interrompe o fluxo.'},
  {kind:'handoff',icon:Headset,label:'Controlador de Chat',description:'Move o chat para Aguardando, Atendimento ou Resolvido',rule:'Bloco final da jornada, exceto em Aguardando com a opção de continuar o fluxo.'},
  {kind:'outcome',icon:CircleCheck,label:'Resultado',description:'Encerra com sucesso',rule:'Tipo obrigatório entre lead qualificado, agendamento, venda, resolvido, transferência e desqualificado. Bloco final da jornada.'}
];
const PALETTE_PREF_KEY='zuno:flow-palette';
// Cor do bloco = grupo da paleta (Início, Mensagens, Lógica, IA, Ações, Final).
const GROUP_SLUG:Record<string,string>={'Início':'start','Mensagens':'message','Lógica':'logic','IA':'ai','Ações':'action','Final':'end'};
const GROUP_COLOR:Record<string,string>={start:'#16a34a',message:'#2563eb',logic:'#7c3aed',ai:'#db2777',action:'#ea580c',end:'#0f766e'};
function kindGroup(kind:AutomationNodeKind):string{const found=PALETTE_GROUPS.find(([,kinds])=>kinds.includes(kind));return found?GROUP_SLUG[found[0]]??'logic':'logic'}
const PALETTE_GROUPS:Array<[string,AutomationNodeKind[]]>=[['Início',['trigger']],['Mensagens',['message','image','audio','sticker','buttons','notification']],['Lógica',['condition','wait_response','delay','distributor','manipulator']],['IA',['ai','agent']],['Ações',['webhook','pixel','tag','assign','kanban']],['Final',['handoff','outcome','flow_jump']]];
const kindMeta=Object.fromEntries(catalog.map(item=>[item.kind,item])) as Record<AutomationNodeKind,(typeof catalog)[number]>;
// Mirrors packages/contracts/src/ports.ts (NODE_PORTS).
const NODE_PORTS:Partial<Record<AutomationNodeKind,Array<'success'|'failure'|'reply'|'timeout'>>>={webhook:['success','failure'],ai:['success','failure'],pixel:['success','failure'],manipulator:['success','failure'],wait_response:['reply','timeout']};
// Mirrors PIXEL_EVENTS in packages/contracts/src/index.ts.
const PIXEL_EVENT_OPTIONS:Array<[string,string]>=[['Purchase','Compra'],['LeadSubmitted','Lead'],['QualifiedLead','Lead qualificado'],['InitiateCheckout','Iniciar checkout'],['AddToCart','Adicionar ao carrinho'],['ViewContent','Ver conteúdo']];
const PORT_LABELS={success:'sucesso',failure:'erro',reply:'respondeu',timeout:'não respondeu'} as const;
// Mirrors packages/contracts (WAIT_*); duplicated so the web bundle does not pull zod in.
const WAIT_MAX_SECONDS=2_678_400;
const WAIT_MAX_BUFFER_SECONDS=300;
const WAIT_UNIT_SECONDS={minutes:60,hours:3600,days:86400} as const;
const WAIT_UNIT_LABELS={minutes:'minutos',hours:'horas',days:'dias'} as const;
type WaitUnit=keyof typeof WAIT_UNIT_SECONDS;
const waitUnitOf=(config:Record<string,unknown>):WaitUnit=>config.timeoutUnit==='minutes'||config.timeoutUnit==='days'?config.timeoutUnit:'hours';
const waitIndefinite=(config:Record<string,unknown>)=>config.waitIndefinitely===true;
const terminalKinds=new Set<AutomationNodeKind>(['outcome','handoff','flow_jump']);
// Mirrors packages/contracts (CHAT_CONTROLLER_STATES); duplicated so the web bundle does not pull zod in.
const CHAT_STATES=[['AWAITING','Aguardando','O chat entra na fila de espera para a equipe humana, sem responsável.'],['ATTENDING','Atendimento','O chat vai para a equipe humana, com fila e responsável opcionais.'],['RESOLVED','Resolvido','O chat é fechado e o fluxo de Conversa finalizada começa uma única vez.']] as const;
const chatStateOf=(config:Record<string,unknown>)=>CHAT_STATES.find(item=>item[0]===config.state)??CHAT_STATES[1];
function connectionRule(kind:AutomationNodeKind){return kind==='wait_response'?'Saídas: respondeu (obrigatória) e não respondeu (opcional).':kind==='distributor'?'Cada saída precisa de uma conexão.':NODE_PORTS[kind]?'Saídas: sucesso (obrigatória) e erro (opcional).':kind==='handoff'?'Sem saída, a menos que continuar o fluxo esteja ativo.':terminalKinds.has(kind)?'Não pode ter conexões de saída.':kind==='condition'?'':'Precisa de exatamente uma conexão de saída.'}
// Mirrors packages/contracts (MESSAGE_*); duplicated so the web bundle does not pull zod in.
const MESSAGE_MAX_ITEMS=30;
const MESSAGE_MAX_TYPING_SECONDS=60;
const MESSAGE_MIN_TYPING_SECONDS=3;
// Mirrors normalizeTypingSeconds: 0 disables; saved 1 and 2 open as 3.
const normalizeTyping=(seconds:number)=>seconds>0?Math.max(MESSAGE_MIN_TYPING_SECONDS,seconds):0;
const MEDIA_MAX_TYPING_SECONDS=60;
const MESSAGE_MAX_PAUSE_SECONDS=300;
type MessageItem={type:'text';text:string;typingSeconds:number;deleteOnTagId?:string}|{type:'file';url:string;fileName:string;caption?:string}|{type:'media';mediaType:'image'|'video'|'audio';url:string;caption?:string;ptt?:boolean;typingSeconds:number;forwarded:boolean}|{type:'pause';minSeconds:number;maxSeconds:number}|{type:'contact';name:string;phone:string}|{type:'sticker';url:string};
const MEDIA_LABELS={image:'Imagem',video:'Vídeo',audio:'Áudio'} as const;
function messageItemsOf(config:Record<string,unknown>):MessageItem[]{
  if(Array.isArray(config.items))return (config.items as MessageItem[]).map(item=>item&&typeof item==='object'&&'typingSeconds' in item&&typeof item.typingSeconds==='number'?{...item,typingSeconds:normalizeTyping(item.typingSeconds)}:item);
  return [{type:'text',text:typeof config.text==='string'?config.text:'',typingSeconds:0}];
}
function messageItemLabel(item:MessageItem){
  return item.type==='text'?item.text:item.type==='file'?item.fileName||'Arquivo':item.type==='media'?(item.caption||MEDIA_LABELS[item.mediaType]):item.type==='contact'?`Contato: ${item.name||'sem nome'}`:item.type==='sticker'?'Sticker':`Pausa de ${item.minSeconds} a ${item.maxSeconds} s`;
}
// Mirrors packages/contracts (MENU_*); duplicated so the web bundle does not pull zod in.
const MENU_CHOICE_FIELD='menu.choice';
const AI_ROUTE_FIELD='ai.route';
const DISTRIBUTOR_ROUTE_FIELD='distributor.output';
type DistributorOutput={id:string;name:string;weight:number};
function distributorOutputsOf(config:Record<string,unknown>):DistributorOutput[]{return (Array.isArray(config.outputs)?config.outputs:[]).flatMap(item=>{const value=item&&typeof item==='object'&&!Array.isArray(item)?item as Record<string,unknown>:{};return typeof value.id==='string'?[{id:value.id,name:typeof value.name==='string'?value.name:'',weight:Number(value.weight??1)}]:[]})}
type AiConditional={id:string;label:string;instruction:string};
function aiConditionalsOf(config:Record<string,unknown>):AiConditional[]{return (Array.isArray(config.smartConditionals)?config.smartConditionals:[]).flatMap(item=>{const value=item&&typeof item==='object'&&!Array.isArray(item)?item as Record<string,unknown>:{};return typeof value.id==='string'&&typeof value.label==='string'&&typeof value.instruction==='string'?[{id:value.id,label:value.label,instruction:value.instruction}]:[]})}
const MENU_LIMIT={buttons:3,list:10} as const;
const MENU_MAX_TIMEOUT_SECONDS=2_678_400;
type MenuMode=keyof typeof MENU_LIMIT;
type MenuOption={id:string;label:string;description?:string};
function menuOptionsOf(config:Record<string,unknown>):MenuOption[]{return (Array.isArray(config.buttons)?config.buttons:[]).flatMap(item=>{const option=item&&typeof item==='object'?item as Record<string,unknown>:{};return typeof option.id==='string'?[{id:option.id,label:typeof option.label==='string'?option.label:'',...(typeof option.description==='string'&&option.description?{description:option.description}:{})}]:[]})}
// Which handle of the source node an edge leaves from; persisted edges only carry their condition.
function sourceHandleFor(kind:AutomationNodeKind|undefined,edge:AutomationEdge){
  if(kind==='ai'&&edge.condition?.field===AI_ROUTE_FIELD&&typeof edge.condition.value==='string')return `ai:${edge.condition.value}`;
  if(kind==='distributor'&&edge.condition?.field===DISTRIBUTOR_ROUTE_FIELD&&typeof edge.condition.value==='string')return `dist:${edge.condition.value}`;
  if(kind&&NODE_PORTS[kind])return edge.port??NODE_PORTS[kind]![0];
  if(kind==='condition'&&edge.isDefault)return 'fallback';
  if(kind==='buttons'){if(edge.isDefault)return 'timeout';if(edge.condition?.field===MENU_CHOICE_FIELD)return `opt:${String(edge.condition.value)}`}
  return undefined;
}
const emptyDefinition:AutomationDefinition={start:'',nodes:[],edges:[],settings:{maxSteps:30,timeoutSeconds:300}};

function nodeSummary(kind:AutomationNodeKind,config:Record<string,unknown>){
  if(kind==='message'){const items=messageItemsOf(config);const first=items.find(item=>item.type==='text'&&item.text.trim())??items[0];return `${first?messageItemLabel(first):''}${items.length>1?` · +${items.length-1} ${items.length-1===1?'conteúdo':'conteúdos'}`:''}`}
  if(kind==='buttons')return String(config.text??'');
  if(kind==='image')return String(config.caption||config.url||'Escolha uma imagem');
  if(kind==='audio')return config.ptt?'Mensagem de voz':String(config.url||'Escolha um áudio');
  if(kind==='sticker')return String(config.url||'Escolha uma figurinha');
  if(kind==='trigger')return String(config.event??'message.received').replace('message.received','Mensagem recebida').replace('tag.added','Etiqueta adicionada').replace('conversation.created','Conversa criada')+(config.oncePerContact===true?' · uma vez por contato':'');
  if(kind==='delay')return delaySummary(config);
  if(kind==='webhook')return `${String(config.method??'POST')} · ${String(config.url||'URL não definida')}`;
  // queue guarda o nome do departamento no momento da escolha, então o canvas mostra o nome sem buscar o cadastro.
  if(kind==='assign')return `Atribuir para ${String(config.queue||config.assigneeId||'destino não definido')}`;
  if(kind==='handoff')return `Mover chat para ${chatStateOf(config)[1]}`;
  if(kind==='tag'){const total=(Array.isArray(config.tagIds)?config.tagIds.length:0)+(Array.isArray(config.tags)?config.tags.length:0)+(config.tagId||config.tag?1:0);return `${config.mode==='remove'?'Remover':'Adicionar'} ${total||0} etiqueta(s)`}
  if(kind==='pixel'){const label=PIXEL_EVENT_OPTIONS.find(item=>item[0]===config.eventName)?.[1]??'Evento não definido';const value=String(config.value??'').trim();const currency=String(config.currency??'BRL');return value?`${label} · ${/^[\d.,]+$/.test(value)?(currency==='BRL'?`R$ ${value}`:`${value} ${currency}`):value}`:label}
  if(kind==='kanban')return config.boardId&&config.columnId?'Criar ou mover card na coluna selecionada':'Selecione quadro e coluna';
  if(kind==='wait_response'){const n=Number(config.bufferSeconds??0);return `${waitIndefinite(config)?'Indefinidamente':`Até ${Number(config.timeoutValue??1)} ${WAIT_UNIT_LABELS[waitUnitOf(config)]}`}${n>0?` · junta ${n} s`:''}`}
  if(kind==='flow_jump')return String(config.targetName||config.targetPlaybookId||'Escolha o fluxo de destino');
  if(kind==='distributor'){const outputs=distributorOutputsOf(config);return `${outputs.length} saídas · ${config.preventRepeat===false?'redistribui contatos':'mantém a distribuição'}`}
  if(kind==='manipulator')return manipulatorSummary(config);
  if(kind==='notification')return `${String(config.name||'Aviso interno')} · ${String(config.phone||'número não definido')}`;
  if(kind==='ai')return `${String(config.model||'gpt-5.4-mini')} · resposta em ${String(config.responseVariable||'ai.response')}`;
  if(kind==='agent')return config.agentId?'Agente configurado':'Selecione um agente';
  if(kind==='condition'&&Array.isArray(config.rules))return `${config.rules.length} condição(ões) · ${config.logic==='any'?'QUALQUER':'TODAS'}`;
  if(kind==='outcome')return String(config.type??'RESOLVED');
  return 'Configure as rotas nas conexões';
}
function nodePreviewLabel(kind:AutomationNodeKind){
  const labels:Record<AutomationNodeKind,string>={trigger:'Evento:',message:'Mensagem:',image:'Imagem:',audio:'Áudio:',sticker:'Figurinha:',buttons:'Texto do menu:',agent:'Agente:',condition:'Regras:',delay:'Aguardar por:',webhook:'Requisição:',assign:'Encaminhar para:',tag:'Ação:',handoff:'Ação:',outcome:'Resultado:',ai:'Modelo:',wait_response:'Aguardar:',kanban:'Destino:',pixel:'Evento:',flow_jump:'Ir para:',distributor:'Distribuição:',notification:'Destino:',manipulator:'Operação:'};
  return labels[kind];
}
// Imported tag nodes carry both ids and names; ids picked in the editor resolve through the workspace tags.
function tagNamesOf(config:Record<string,unknown>,workspaceTags:Array<{id:string;name:string}>=[]){const ids=Array.isArray(config.tagIds)?config.tagIds.filter((item):item is string=>typeof item==='string'):[];const names=[...(Array.isArray(config.tags)?config.tags.filter((item):item is string=>typeof item==='string'):[]),...ids.map(tagId=>workspaceTags.find(tag=>tag.id===tagId)?.name).filter((name):name is string=>Boolean(name)),...[config.tag].filter((item):item is string=>typeof item==='string'&&Boolean(item))];return [...new Set(names.map(name=>name.trim()).filter(Boolean))]}
/** Nome do fluxo no topo do editor; clicar no lápis vira campo (Enter salva, Esc cancela). */
function FlowTitle({id,name}:{id:string;name:string}){
  const rename=useRenamePlaybook();const [editing,setEditing]=useState(false);const [value,setValue]=useState(name);const [error,setError]=useState<string|null>(null);
  async function submit(){const next=value.trim();if(next===name){setEditing(false);return}if(next.length<3){setError('Use pelo menos 3 caracteres.');return}try{await rename.mutateAsync({id,name:next});setEditing(false);setError(null)}catch(err){setError(err instanceof Error?err.message:'Não foi possível renomear.')}}
  if(!editing)return <div className="flow-title-view"><h1>{name}</h1><button type="button" className="flow-title-edit" aria-label="Renomear fluxo" title="Renomear fluxo" onClick={()=>{setValue(name);setError(null);setEditing(true)}}><Pencil size={14} aria-hidden="true"/></button></div>;
  return <form className="flow-title-form" onSubmit={event=>{event.preventDefault();void submit()}}><input aria-label="Nome do fluxo" value={value} maxLength={120} autoFocus disabled={rename.isPending} onChange={event=>setValue(event.target.value)} onKeyDown={event=>{if(event.key==='Escape'){setEditing(false);setError(null)}}} aria-invalid={Boolean(error)} aria-describedby={error?'flow-title-error':undefined}/><button type="submit" disabled={rename.isPending}>Salvar nome</button>{error&&<small id="flow-title-error" role="alert">{error}</small>}</form>;
}

function flowAction(action:'edit'|'duplicate'|'remove',id:string){window.dispatchEvent(new CustomEvent('nexo-flow-action',{detail:{action,id}}))}
// Leona-style body: one box per rule (its right handle is "matched") and the fallback line with its own handle.
// An unconnected branch ends the flow at runtime, so the copy says so.
function ConditionNodeBody({id,config}:{id:string;config:Record<string,unknown>}){const edges=useEdges<FlowEdge>().filter(edge=>edge.source===id);const meta=useContactMeta();const hasDefault=edges.some(edge=>edge.data?.isDefault);const hasMatch=edges.some(edge=>!edge.data?.isDefault);const names=new Map([...(meta.data?.tags??[]),...(meta.data?.members??[])].map(item=>[item.id,item.name]));const rules=Array.isArray(config.rules)?config.rules as ConditionRule[]:[];return <div className="condition-node-body">
  <div className="condition-node-rules">{rules.length?rules.map((rule,index)=><span key={index}>{index>0&&<i>{config.logic==='any'?'ou':'e'}</i>}{ruleSummary(rule,itemId=>names.get(itemId))}</span>):<span className="empty">{nodeSummary('condition',config)}</span>}<Handle type="source" position={Position.Right}/></div>{!hasMatch&&<small className="condition-node-note">Se atender, o fluxo é encerrado</small>}
  <div className="condition-node-else">{hasDefault?'Caso não atenda a condição o fluxo continua por aqui':'Caso não atenda a condição o fluxo é encerrado'}<Handle id="fallback" type="source" position={Position.Right}/></div>
</div>}
function WaitNodeBody({config}:{config:Record<string,unknown>}){return <div className="wait-node-body">
  <div className="wait-node-box">Aguardar pela resposta do cliente.<Handle id="reply" type="source" position={Position.Right}/></div>
  {!waitIndefinite(config)&&<><p>Ou<span>caso não responda</span></p><div className="wait-node-box">Após {Number(config.timeoutValue??1)} {WAIT_UNIT_LABELS[waitUnitOf(config)]}<Handle id="timeout" type="source" position={Position.Right}/></div></>}
</div>}
function AutomationNodeCard({id,data,selected}:NodeProps<FlowNode>){const contactMeta=useContactMeta();const tagNames=data.kind==='tag'?tagNamesOf(data.config,contactMeta.data?.tags):[];const meta=kindMeta[data.kind];const Icon=meta.icon;const terminal=terminalKinds.has(data.kind)&&!(data.kind==='handoff'&&data.config.returnToAi===true);const buttonItems=data.kind==='buttons'&&Array.isArray(data.config.buttons)?data.config.buttons as Array<{id?:string;label?:string}>:[];const aiRoutes=data.kind==='ai'?[...(data.config.identifyReceipt===true?[{id:'receipt_valid',label:'Comprovante válido'}]:[]),...aiConditionalsOf(data.config)]:[];const distributorOutputs=data.kind==='distributor'?distributorOutputsOf(data.config):[];return <div className={`automation-node automation-node-${data.kind} node-group-${kindGroup(data.kind)} ${selected?'selected':''}`}>
  {data.kind!=='trigger'&&<Handle type="target" position={Position.Left} />}
  <div className="automation-node-head"><span className="automation-node-icon"><Icon size={16} aria-hidden="true"/></span><span><small>{meta.label}</small><b>{data.name}</b></span>{data.issueCount?<span className="node-issue-badge" title={`${data.issueCount} pendência(s) neste bloco`} aria-label={`${data.issueCount} pendência(s)`}>{data.issueCount}</span>:null}<span className="node-quick-actions nodrag"><button title="Editar bloco" aria-label={`Editar ${data.name}`} onClick={event=>{event.stopPropagation();flowAction('edit',id)}}><Pencil size={14} aria-hidden="true"/></button><button title="Duplicar bloco" aria-label={`Duplicar ${data.name}`} onClick={event=>{event.stopPropagation();flowAction('duplicate',id)}}><Copy size={14} aria-hidden="true"/></button><button className="node-delete-action" title="Excluir bloco" aria-label={`Excluir ${data.name}`} onClick={event=>{event.stopPropagation();flowAction('remove',id)}}><Trash2 size={14} aria-hidden="true"/></button></span></div>
  {data.kind==='condition'?<ConditionNodeBody id={id} config={data.config}/>:data.kind==='wait_response'?<WaitNodeBody config={data.config}/>:data.kind==='tag'
    ?<div className="tag-node-body">{tagNames.length>0&&<div className="tag-node-chips">{tagNames.slice(0,4).map(name=><span key={name}>{name}</span>)}{tagNames.length>4&&<span>+{tagNames.length-4}</span>}</div>}<p>{tagNames.length?(data.config.mode==='remove'?'Remover etiquetas do cliente':'Adicionar etiquetas ao cliente'):'Nenhuma etiqueta selecionada'}</p></div>
    :<div className="node-config-preview"><span>{nodePreviewLabel(data.kind)}</span><strong>{nodeSummary(data.kind,data.config)||'Não configurado'}</strong></div>}
  {data.kind==='buttons'&&<div className="node-button-list node-menu-routes">{buttonItems.map((button,index)=><div key={button.id||index}><span>{button.label||`Opção ${index+1}`}</span>{button.id&&<Handle id={`opt:${button.id}`} type="source" position={Position.Right}/>}</div>)}{Number(data.config.timeoutSeconds??0)>0&&<div className="menu-timeout-route"><span>Inatividade</span><Handle id="timeout" type="source" position={Position.Right}/></div>}</div>}
  {data.kind==='ai'&&aiRoutes.length>0&&<div className="node-button-list ai-node-routes">{aiRoutes.map(route=><div key={route.id}><span>{route.label}</span><Handle id={`ai:${route.id}`} type="source" position={Position.Right}/></div>)}</div>}
  {data.kind==='distributor'&&<div className="node-button-list distributor-node-routes">{distributorOutputs.map(output=><div key={output.id}><span><b>{output.name||'Saída'}</b><small>{data.distributorCounts?.[output.id]??0} contatos · peso {output.weight}</small></span><Handle id={`dist:${output.id}`} type="source" position={Position.Right}/></div>)}</div>}
  {!terminal&&data.kind!=='buttons'&&data.kind!=='distributor'&&data.kind!=='condition'&&!NODE_PORTS[data.kind]&&<Handle type="source" position={Position.Right} />}
  {NODE_PORTS[data.kind]&&data.kind!=='wait_response'&&<div className="node-ports">{NODE_PORTS[data.kind]!.filter(port=>!(data.kind==='wait_response'&&port==='timeout'&&waitIndefinite(data.config))).map(port=><div key={port} className={`node-port ${port}`}><span>{data.kind==='wait_response'?(port==='reply'?'Aguardar pela resposta do cliente.':`Ou caso não responda — Após ${Number(data.config.timeoutValue??1)} ${WAIT_UNIT_LABELS[waitUnitOf(data.config)]}`):PORT_LABELS[port]}</span><Handle id={port} type="source" position={Position.Right}/></div>)}</div>}
</div>}
const nodeTypes={automation:AutomationNodeCard};

function normalizeDefinition(value:AutomationDefinition|undefined):AutomationDefinition{
  if(!value||!Array.isArray(value.nodes))return emptyDefinition;
  return {start:value.start||value.nodes[0]?.id||'',nodes:value.nodes.map((node,index)=>({...node,kind:node.kind||'message',name:node.name||`Etapa ${index+1}`,config:normalizeNodeConfig(node.kind,node.config),position:node.position??{x:100+index*220,y:180}})),edges:Array.isArray(value.edges)?value.edges:[],settings:{maxSteps:value.settings?.maxSteps??30,timeoutSeconds:value.settings?.timeoutSeconds??300}}
}
function toFlow(definition:AutomationDefinition){
  const nodes:FlowNode[]=definition.nodes.map(node=>({id:node.id,type:'automation',position:node.position,data:{kind:node.kind,name:node.name,config:node.config}}));
  const kinds=new Map(definition.nodes.map(node=>[node.id,node.kind]));
  const edges:FlowEdge[]=definition.edges.map(edge=>({id:edge.id,source:edge.source,sourceHandle:sourceHandleFor(kinds.get(edge.source),edge),target:edge.target,label:edge.label,data:{condition:edge.condition,isDefault:edge.isDefault??false,priority:edge.priority??0,port:edge.port},type:'smoothstep',markerEnd:{type:MarkerType.ArrowClosed},animated:edge.label==='baixa confiança'}));
  return {nodes,edges}
}
function toDefinition(nodes:FlowNode[],edges:FlowEdge[],start:string,settings:AutomationDefinition['settings']):AutomationDefinition{return {start:nodes.some(node=>node.id===start)?start:(nodes.find(node=>node.data.kind==='trigger')?.id??nodes[0]?.id??''),nodes:nodes.map(node=>({id:node.id,kind:node.data.kind,name:node.data.name,config:node.data.config,position:node.position})),edges:edges.map(edge=>({id:edge.id,source:edge.source,target:edge.target,...(edge.label?{label:String(edge.label)}:{}),...(edge.data?.condition?{condition:edge.data.condition}:{}),...(edge.data?.port?{port:edge.data.port}:{}),isDefault:edge.data?.isDefault??false,priority:edge.data?.priority??0})),settings}}

export function PlaybookEditorPage(){
  const {id=''}=useParams();const playbook=usePlaybook(id);const playbooks=usePlaybooks();const distributorCounts=useDistributorCounts(id);const agents=useAgents();const aiKey=useWorkspaceAiKey();const channelFlows=useChannelFlowSettings();const contactMeta=useContactMeta();const kanbanBoards=useKanbanBoards();const save=useSavePlaybookVersion();const validate=useValidatePlaybook();const simulate=useSimulatePlaybook();const publish=usePublishPlaybook();const unarchive=useUnarchivePlaybook();const toast=useToast();const navigate=useNavigate();const [leaving,setLeaving]=useState(false);
  const [nodes,setNodes]=useState<FlowNode[]>([]);const [edges,setEdges]=useState<FlowEdge[]>([]);const [start,setStart]=useState('');const [settings,setSettings]=useState(emptyDefinition.settings);
  const [selectedNodeId,setSelectedNodeId]=useState<string|null>(null);const [selectedEdgeId,setSelectedEdgeId]=useState<string|null>(null);const [version,setVersion]=useState(0);const [loadedKey,setLoadedKey]=useState('');
  const [dirty,setDirty]=useState(false);const [localDraft,setLocalDraft]=useState<LocalDraft|null>(null);const [result,setResult]=useState<AutomationValidation|null>(null);const [notice,setNotice]=useState<{tone:'success'|'error'|'info';text:string}|null>(null);const [simulationVariables,setSimulationVariables]=useState('{}');const [restoredVersion,setRestoredVersion]=useState<number|null>(null);const [toolsOpen,setToolsOpen]=useState(()=>{const saved=localStorage.getItem(PALETTE_PREF_KEY);return window.innerWidth>1100&&saved!=='closed'});useEffect(()=>{if(window.innerWidth>1100)localStorage.setItem(PALETTE_PREF_KEY,toolsOpen?'open':'closed')},[toolsOpen]);const [toolsQuery,setToolsQuery]=useState('');const [inspectorOpen,setInspectorOpen]=useState(false);const [simOpen,setSimOpen]=useState(false);const [trace,setTrace]=useState<SimTrace|null>(null);const flowRef=useRef<ReactFlowInstance<FlowNode,FlowEdge>|null>(null);
  const latest=playbook.data?.versions?.[0];
  // Quem vem do Leona está acostumado a salvamento automático; sem este aviso perde o trabalho ao fechar a aba.
  useEffect(()=>{if(!dirty)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''};window.addEventListener('beforeunload',warn);return ()=>window.removeEventListener('beforeunload',warn)},[dirty]);
  useEffect(()=>{if(!playbook.data||loadedKey.startsWith(`${playbook.data.id}:`))return;const definition=normalizeDefinition(latest?.definition);const flow=toFlow(definition);setNodes(flow.nodes);setEdges(flow.edges);setStart(definition.start);setSettings(definition.settings);setVersion(latest?.version??0);setLoadedKey(`${playbook.data.id}:${latest?.id??'empty'}`);const saved=readDraft(playbook.data.id);setLocalDraft(saved&&saved.version===(latest?.version??0)?saved:null)},[playbook.data,latest,loadedKey]);
  const definition=useMemo(()=>toDefinition(nodes,edges,start,settings),[nodes,edges,start,settings]);
  const draftRef=useRef({version,definition});draftRef.current={version,definition};
  useEffect(()=>{if(!dirty)return;const timer=setInterval(()=>writeDraft(id,{...draftRef.current,at:Date.now()}),30_000);return ()=>clearInterval(timer)},[dirty,id]);
  const shownNodes=useMemo(()=>{const counts=new Map<string,number>();for(const issue of result?.issues??[])if(issue.level==='error'&&issue.nodeId)counts.set(issue.nodeId,(counts.get(issue.nodeId)??0)+1);if(!counts.size&&!trace)return nodes;/* simulator highlight is derived here, never written to nodes, so it cannot mark the flow dirty */return nodes.map(node=>{const className=traceClass(trace,node.id,counts.has(node.id)?'has-issue':undefined);return counts.has(node.id)||className?{...node,className,...(counts.has(node.id)?{data:{...node.data,issueCount:counts.get(node.id)}}:{})}:node})},[nodes,result,trace]);
  const onSimView=useCallback((view:SimView|null)=>setTrace(traceOf(view)),[]);const focusNode=useCallback((nodeId:string)=>{flowRef.current?.fitView({nodes:[{id:nodeId}],duration:300,maxZoom:1,padding:.6})},[]);
  const countsByNode=useMemo(()=>new Map((distributorCounts.data?.items??[]).map(item=>[item.nodeId,Object.fromEntries(item.outputs.map(output=>[output.outputId,output.count]))])),[distributorCounts.data]);
  const triggerAssociations=useMemo<TriggerAssociation[]>(()=>channelFlows.data?.channels.flatMap(channel=>channel.flowConfigs.filter(config=>config.playbookId===id).map(config=>({channelId:channel.id,channelName:channel.displayName,slot:config.slot})))??[],[channelFlows.data,id]);
  useEffect(()=>{setNodes(current=>current.map(node=>node.data.kind==='distributor'?{...node,data:{...node.data,distributorCounts:countsByNode.get(node.id)??{}}}:node))},[countsByNode]);
  const selectedNode=nodes.find(node=>node.id===selectedNodeId)??null;const selectedEdge=edges.find(edge=>edge.id===selectedEdgeId)??null;
  const readOnly=playbook.data?.status==='ARCHIVED';
  const busy=save.isPending||validate.isPending||simulate.isPending||publish.isPending;
  const mutateNodes=useCallback((changes:NodeChange<FlowNode>[])=>{if(readOnly){setNodes(current=>applyNodeChanges(changes.filter(change=>change.type==='dimensions'||change.type==='select'),current));return}setNodes(current=>applyNodeChanges(changes,current));if(nodeChangesDirty(changes)){setDirty(true);setResult(null)}},[readOnly]);
  const mutateEdges=useCallback((changes:EdgeChange<FlowEdge>[])=>{if(readOnly)return;setEdges(current=>applyEdgeChanges(changes,current));if(edgeChangesDirty(changes)){setDirty(true);setResult(null)}},[readOnly]);
  const connect=useCallback((connection:Connection)=>{
    const handle=connection.sourceHandle??'';const source=nodes.find(node=>node.id===connection.source);
    let data:FlowEdgeData={isDefault:false,priority:0};let label:string|undefined;
    if(handle.startsWith('opt:')){const optionId=handle.slice(4);const options=source?menuOptionsOf(source.data.config):[];const index=options.findIndex(option=>option.id===optionId);data={condition:{field:MENU_CHOICE_FIELD,operator:'equals',value:optionId},isDefault:false,priority:Math.max(index,0)};label=options[index]?.label}
    else if(handle.startsWith('ai:')&&source?.data.kind==='ai'){const routeId=handle.slice(3);const routes=[...(source.data.config.identifyReceipt===true?[{id:'receipt_valid',label:'Comprovante válido'}]:[]),...aiConditionalsOf(source.data.config)];const index=routes.findIndex(route=>route.id===routeId);data={condition:{field:AI_ROUTE_FIELD,operator:'equals',value:routeId},isDefault:false,priority:Math.max(index,0)};label=routes[index]?.label}
    else if(handle.startsWith('dist:')&&source?.data.kind==='distributor'){const outputId=handle.slice(5);const outputs=distributorOutputsOf(source.data.config);const index=outputs.findIndex(output=>output.id===outputId);data={condition:{field:DISTRIBUTOR_ROUTE_FIELD,operator:'equals',value:outputId},isDefault:false,priority:Math.max(index,0)};label=outputs[index]?.name}
    else if(handle==='timeout'&&source?.data.kind==='buttons'){data={isDefault:true,priority:1000};label='Inatividade'}
    else if(source&&NODE_PORTS[source.data.kind]&&(handle==='success'||handle==='failure'||handle==='reply'||handle==='timeout')){data={port:handle,isDefault:false,priority:NODE_PORTS[source.data.kind]!.indexOf(handle)};label=PORT_LABELS[handle]}
    else if(source?.data.kind==='condition'){const fallback=handle==='fallback';data={isDefault:fallback,priority:fallback?1000:0};label=fallback?'Caso contrário':'Condição atendida'}
    // A menu exit leads to a single place: reconnecting it replaces the previous edge.
    const replaces=(edge:FlowEdge)=>(source?.data.kind==='buttons'||source?.data.kind==='distributor'||Boolean(source&&NODE_PORTS[source.data.kind])||source?.data.kind==='ai')&&edge.source===connection.source&&edge.sourceHandle===connection.sourceHandle;
    setEdges(current=>addEdge({...connection,id:crypto.randomUUID(),label,data,type:'smoothstep',markerEnd:{type:MarkerType.ArrowClosed}},current.filter(edge=>!replaces(edge))));setDirty(true);setResult(null)
  },[nodes]);
  function dragStart(event:DragEvent,kind:AutomationNodeKind){event.dataTransfer.setData('application/nexo-node',kind);event.dataTransfer.effectAllowed='move'}
  function drop(event:DragEvent){event.preventDefault();if(readOnly)return;const kind=event.dataTransfer.getData('application/nexo-node') as AutomationNodeKind;if(!kindMeta[kind]||!flowRef.current)return;const position=flowRef.current.screenToFlowPosition({x:event.clientX,y:event.clientY});const id=crypto.randomUUID();const meta=kindMeta[kind];setNodes(current=>[...current,{id,type:'automation',position,data:{kind,name:meta.label,config:defaultConfig(kind)}}]);if(kind==='trigger'&&!start)setStart(id);setDirty(true);setSelectedNodeId(id);setSelectedEdgeId(null);setResult(null)}
  // Alternativa ao arrastar (teclado e toque): clicar/Enter/Espaço no bloco da paleta o coloca numa posição livre e visível.
  function addBlock(kind:AutomationNodeKind){
    if(readOnly||!flowRef.current)return;
    const meta=kindMeta[kind];const newId=crypto.randomUUID();
    const rect=document.querySelector('.flow-canvas')?.getBoundingClientRect();
    const paletteWidth=toolsOpen&&window.innerWidth>720?330:0;
    const center=rect?{x:rect.left+paletteWidth+(rect.width-paletteWidth)/2,y:rect.top+rect.height/2}:{x:window.innerWidth/2,y:window.innerHeight/2};
    let position=flowRef.current.screenToFlowPosition(center);
    const taken=(point:{x:number;y:number})=>nodes.some(node=>Math.abs(node.position.x-point.x)<270&&Math.abs(node.position.y-point.y)<190);
    for(let step=0;step<40&&taken(position);step++)position={x:position.x+60,y:position.y+80};
    const from=selectedNode&&kind!=='trigger'&&!selectedNode.data.kind.match(/^(buttons|distributor|condition)$/)&&!terminalKinds.has(selectedNode.data.kind)&&!NODE_PORTS[selectedNode.data.kind]&&!edges.some(edge=>edge.source===selectedNode.id)?selectedNode:null;
    if(from)position={x:from.position.x+280,y:from.position.y};
    setNodes(current=>[...current.map(node=>node.selected?{...node,selected:false}:node),{id:newId,type:'automation',position,selected:true,data:{kind,name:meta.label,config:defaultConfig(kind)}}]);
    if(from)setEdges(current=>[...current,{id:crypto.randomUUID(),source:from.id,target:newId,type:'smoothstep',markerEnd:{type:MarkerType.ArrowClosed},data:{isDefault:false,priority:0}}]);
    if(kind==='trigger'&&!start)setStart(newId);
    setDirty(true);setSelectedNodeId(newId);setSelectedEdgeId(null);setResult(null);
    toast.success(`${meta.label} adicionado ao fluxo.`);
    if(window.innerWidth<=720)setToolsOpen(false);
    requestAnimationFrame(()=>flowRef.current?.fitView({nodes:[{id:newId}],duration:250,maxZoom:1,padding:1.2}));
  }
  function updateSelected(patch:Partial<FlowNodeData>){if(!selectedNodeId)return;setNodes(current=>current.map(node=>node.id===selectedNodeId?{...node,data:{...node.data,...patch}}:node));setDirty(true);setResult(null)}
  function updateConfig(key:string,value:unknown){if(!selectedNode)return;updateSelected({config:{...selectedNode.data.config,[key]:value}})}
  function updateConfigs(patch:Record<string,unknown>){if(!selectedNode)return;if(selectedNode.data.kind==='wait_response'&&patch.waitIndefinitely===true){const nodeId=selectedNode.id;setEdges(current=>current.filter(edge=>!(edge.source===nodeId&&edge.sourceHandle==='timeout')))}if(selectedNode.data.kind==='distributor'&&Array.isArray(patch.outputs)){const nodeId=selectedNode.id;const outputs=distributorOutputsOf({...selectedNode.data.config,...patch});const labels=new Map(outputs.map(output=>[output.id,output.name]));setEdges(current=>current.flatMap(edge=>edge.source!==nodeId||!edge.sourceHandle?.startsWith('dist:')?[edge]:labels.has(edge.sourceHandle.slice(5))?[{...edge,label:labels.get(edge.sourceHandle.slice(5))||edge.label}]:[]))}updateSelected({config:{...selectedNode.data.config,...patch}})}
  // Waiting forever has no timeout exit, so its connection goes away with it.
  function saveWait(config:Record<string,unknown>){if(!selectedNode)return;const nodeId=selectedNode.id;if(config.waitIndefinitely===true)setEdges(current=>current.filter(edge=>!(edge.source===nodeId&&edge.sourceHandle==='timeout')));updateSelected({config});setInspectorOpen(false)}
  function saveCondition(name:string,config:Record<string,unknown>){updateSelected({name,config});setInspectorOpen(false)}
  function saveMenu(name:string,config:Record<string,unknown>){
    if(!selectedNode)return;const nodeId=selectedNode.id;const options=menuOptionsOf(config);const labels=new Map(options.map(option=>[option.id,option.label]));const hasTimeout=Number(config.timeoutSeconds??0)>0;
    updateSelected({name,config});
    setEdges(current=>current.flatMap(edge=>{
      if(edge.source!==nodeId)return [edge];
      if(edge.sourceHandle==='timeout')return hasTimeout?[edge]:[];
      if(!edge.sourceHandle?.startsWith('opt:'))return [edge];
      const optionId=edge.sourceHandle.slice(4);
      return labels.has(optionId)?[{...edge,label:labels.get(optionId)||edge.label}]:[];
    }));
    setInspectorOpen(false);
  }
  function saveAi(name:string,config:Record<string,unknown>){
    if(!selectedNode)return;const nodeId=selectedNode.id;const routes=new Map([...(config.identifyReceipt===true?[['receipt_valid','Comprovante válido'] as const]:[]),...aiConditionalsOf(config).map(item=>[item.id,item.label] as const)]);
    updateSelected({name,config});
    setEdges(current=>current.flatMap(edge=>{
      if(edge.source!==nodeId||!edge.sourceHandle?.startsWith('ai:'))return [edge];
      const routeId=edge.sourceHandle.slice(3);return routes.has(routeId)?[{...edge,label:routes.get(routeId)||edge.label}]:[];
    }));
    setInspectorOpen(false);
  }
  function updateSelectedEdge(patch:Partial<FlowEdgeData>&{label?:string}){if(!selectedEdgeId)return;setEdges(current=>current.map(edge=>edge.id===selectedEdgeId?{...edge,...(patch.label!==undefined?{label:patch.label}:{}),data:{...edge.data,condition:patch.isDefault===true?undefined:(patch.condition??edge.data?.condition),isDefault:patch.isDefault??edge.data?.isDefault,priority:patch.priority??edge.data?.priority}}:edge));setDirty(true);setResult(null)}
  const removeNode=useCallback((nodeId:string)=>{setNodes(current=>current.filter(node=>node.id!==nodeId));setEdges(current=>current.filter(edge=>edge.source!==nodeId&&edge.target!==nodeId));setStart(current=>current===nodeId?'':current);setSelectedNodeId(current=>current===nodeId?null:current);setDirty(true);setResult(null)},[]);
  const duplicateNode=useCallback((nodeId:string)=>{setNodes(current=>{const source=current.find(node=>node.id===nodeId);if(!source)return current;const id=crypto.randomUUID();const copy:FlowNode={...source,id,selected:false,position:{x:source.position.x+45,y:source.position.y+75},data:{...source.data,name:`${source.data.name} (cópia)`,config:structuredClone(source.data.config)}};setSelectedNodeId(id);setSelectedEdgeId(null);return [...current,copy]});setDirty(true);setResult(null)},[]);
  useEffect(()=>{const handler=(event:Event)=>{const detail=(event as CustomEvent<{action:'edit'|'duplicate'|'remove';id:string}>).detail;if(detail.action==='edit'){setSelectedNodeId(detail.id);setSelectedEdgeId(null);setInspectorOpen(true)}else if(detail.action==='duplicate')duplicateNode(detail.id);else removeNode(detail.id)};window.addEventListener('nexo-flow-action',handler);return()=>window.removeEventListener('nexo-flow-action',handler)},[duplicateNode,removeNode]);
  useEffect(()=>{if(!inspectorOpen||!selectedNode)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape')setInspectorOpen(false)};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close)},[inspectorOpen,selectedNode]);
  function removeSelection(){if(selectedNodeId){setNodes(current=>current.filter(node=>node.id!==selectedNodeId));setEdges(current=>current.filter(edge=>edge.source!==selectedNodeId&&edge.target!==selectedNodeId));if(start===selectedNodeId)setStart('');setSelectedNodeId(null)}else if(selectedEdgeId){setEdges(current=>current.filter(edge=>edge.id!==selectedEdgeId));setSelectedEdgeId(null)}setDirty(true);setResult(null)}
  function parseSimulationVariables(){try{const parsed:unknown=JSON.parse(simulationVariables||'{}');if(!parsed||Array.isArray(parsed)||typeof parsed!=='object')throw new Error();return parsed as Record<string,unknown>}catch{setNotice({tone:'error',text:'As variáveis da simulação precisam ser um objeto JSON válido.'});return null}}
  async function runValidation(){const variables=parseSimulationVariables();if(!variables)return null;setInspectorOpen(true);setSelectedNodeId(null);setSelectedEdgeId(null);try{const checked=await validate.mutateAsync({id,definition});if(!checked.valid){setResult(checked);const blocked=checked.issues.filter(issue=>issue.level==='error');setNotice({tone:'error',text:blocked.length?`Publicação bloqueada: ${blocked.length} pendência(s) em ${new Set(blocked.map(issue=>issue.nodeId??issue.edgeId??'flow')).size} bloco(s). Corrija os itens listados ao lado — clique em cada um para ir até o bloco.`:`${checked.issues.length} ponto(s) precisam de atenção.`});return checked}const simulated=await simulate.mutateAsync({id,definition,variables});const response:AutomationValidation={...simulated.validation,simulation:simulated.simulation};setResult(response);setNotice({tone:'success',text:'Fluxo válido. A simulação foi concluída.'});return response}catch(error){setNotice({tone:'error',text:errorMessage(error)});return null}}
  function report(tone:'success'|'error',text:string){setNotice(tone==='error'?{tone,text}:null);if(tone==='error')toast.error(text);else toast.success(text)}
  async function saveChanges(){try{const response=await save.mutateAsync({id,expectedVersion:version,definition});setVersion(response.version);setDirty(false);clearDraft(id);setLocalDraft(null);report('success',`Versão ${response.version} salva com sucesso.`);return response.version}catch(error){const unchanged=unchangedVersion(error);if(unchanged){/* nada mudou em relação à versão salva: não há o que gravar, o fluxo segue como está */const current=unchanged.current??version;setVersion(current);setDirty(false);clearDraft(id);setLocalDraft(null);return current}report('error',flowErrorMessage(error));return null}}
  function restoreLocal(item:PlaybookVersion){const restored=normalizeDefinition(item.definition);const flow=toFlow(restored);setNodes(flow.nodes);setEdges(flow.edges);setStart(restored.start);setSettings(restored.settings);setSelectedNodeId(null);setSelectedEdgeId(null);setResult(null);setRestoredVersion(item.version);setDirty(true);setNotice({tone:'info',text:`Versão ${item.version} carregada no editor. Salve para criar uma nova versão a partir dela.`});requestAnimationFrame(()=>flowRef.current?.fitView({padding:.25,duration:300}))}
  async function manualSave(){const before=version;const saved=await saveChanges();if(saved!==null&&saved===before)toast.success('Nenhuma alteração para salvar: o fluxo já está na versão '+saved+'.')}
  async function publishFlow(){const checked=await runValidation();if(!checked?.valid)return;const targetVersion=dirty?await saveChanges():version;if(targetVersion===null)return;try{await publish.mutateAsync({id,version:targetVersion});report('success',`Versão ${targetVersion} publicada. As próximas conversas usarão este fluxo.`)}catch(error){report('error',flowErrorMessage(error))}}
  if(playbook.isLoading)return <div className="flow-editor-state">Carregando editor…</div>;
  if(playbook.isError||!playbook.data)return <div className="flow-editor-state error"><h2>Não foi possível abrir este fluxo</h2><button onClick={()=>playbook.refetch()}>Tentar novamente</button></div>;
  const toolsResults=catalog.filter(item=>`${item.label} ${item.description}`.toLowerCase().includes(toolsQuery.trim().toLowerCase()));
  return <div className="flow-editor-shell">
    <div className="flow-editor-bar">
      <header className="flow-editor-header"><div className="flow-editor-title"><Link to="/playbooks" aria-label="Voltar" onClick={event=>{if(dirty){event.preventDefault();setLeaving(true)}}}><ChevronLeft size={18} aria-hidden="true"/></Link><FlowTitle id={id} name={playbook.data.name}/><span className={playbook.data.status==='PUBLISHED'?'live':'draft'}>{playbook.data.status==='PUBLISHED'?'Publicado':playbook.data.status==='PAUSED'?'Pausado':readOnly?'Arquivado':'Rascunho'}</span></div></header>
      <div className="flow-editor-toolbar"><button className={toolsOpen?'active':''} aria-expanded={toolsOpen} aria-controls="tools-dropdown" aria-label="Ferramentas: adicionar bloco" onClick={()=>setToolsOpen(value=>!value)}><Plus size={16} aria-hidden="true"/><span className="lbl-desktop">Ferramentas</span><span className="lbl-mobile">Adicionar bloco</span></button><button className={simOpen?'active':''} aria-expanded={simOpen} onClick={()=>setSimOpen(value=>!value)}><Play size={16} aria-hidden="true"/> Simular</button><button onClick={runValidation} disabled={busy}><CircleCheck size={16} aria-hidden="true"/> Validar</button></div>
      <div className="flow-editor-actions"><span className={dirty?'unsaved':'saved'}>{dirty?'Alterações não salvas':`v${version} salva`}</span><button onClick={()=>{setSelectedNodeId(null);setSelectedEdgeId(null);setInspectorOpen(value=>!value)}}>Ajustes</button><button onClick={manualSave} disabled={busy||!dirty||readOnly}>Salvar</button><button className="primary" onClick={publishFlow} disabled={busy||nodes.length===0||readOnly}>Publicar</button></div>
    </div>
    {readOnly&&!notice&&<div className="editor-notice info"><span>Este fluxo está arquivado e aberto somente para leitura.</span><button disabled={unarchive.isPending} onClick={()=>unarchive.mutate(id,{onSuccess:()=>setNotice({tone:'success',text:'Fluxo desarquivado como rascunho. Valide e publique novamente.'}),onError:error=>setNotice({tone:'error',text:errorMessage(error)})})}>Desarquivar</button></div>}
    {localDraft&&!notice&&!readOnly&&<div className="editor-notice info"><span>Há um rascunho local de {new Date(localDraft.at).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})} que nunca foi salvo no servidor.</span><button onClick={()=>{const restored=normalizeDefinition(localDraft.definition);const flow=toFlow(restored);setNodes(flow.nodes);setEdges(flow.edges);setStart(restored.start);setSettings(restored.settings);setSelectedNodeId(null);setSelectedEdgeId(null);setResult(null);setDirty(true);setLocalDraft(null);requestAnimationFrame(()=>flowRef.current?.fitView({padding:.25,duration:300}))}}>Restaurar</button><button onClick={()=>{clearDraft(id);setLocalDraft(null)}}>Descartar</button></div>}
    {notice&&<div className={`editor-notice ${notice.tone}`}><span>{notice.text}</span><button onClick={()=>setNotice(null)}>×</button></div>}
    {leaving&&<ConfirmDialog title="Sair sem salvar?" message="Este fluxo tem alterações não salvas. Se sair agora, elas serão perdidas." confirmLabel="Sair sem salvar" danger onConfirm={()=>{setLeaving(false);setDirty(false);navigate('/playbooks')}} onCancel={()=>setLeaving(false)}/>}
    <div className="flow-editor-body">
      <section className="flow-canvas" onDrop={drop} onDragOver={event=>{event.preventDefault();event.dataTransfer.dropEffect='move'}}>
        <ReactFlow<FlowNode,FlowEdge> nodes={shownNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={mutateNodes} onEdgesChange={mutateEdges} onConnect={connect} onNodesDelete={deleted=>{const ids=new Set(deleted.map(node=>node.id));setEdges(current=>current.filter(edge=>!ids.has(edge.source)&&!ids.has(edge.target)));if(ids.has(start))setStart('');setSelectedNodeId(null);setInspectorOpen(false)}} onInit={instance=>{flowRef.current=instance}} onNodeClick={(_,node)=>{setSelectedNodeId(node.id);setSelectedEdgeId(null);setInspectorOpen(false)}} onEdgeClick={(_,edge)=>{setSelectedEdgeId(edge.id);setSelectedNodeId(null);setInspectorOpen(true)}} onPaneClick={()=>{setSelectedNodeId(null);setSelectedEdgeId(null);setInspectorOpen(false)}} deleteKeyCode={readOnly?null:['Backspace','Delete']} nodesDraggable={!readOnly} nodesConnectable={!readOnly} fitView fitViewOptions={{padding:.25}} minZoom={.25} maxZoom={1.8}>
          <Background gap={24} size={1} color="#d5d8dd"/><MiniMap pannable zoomable nodeColor={node=>GROUP_COLOR[kindGroup((node.data as FlowNode['data']).kind)]??'#cfd2d8'} nodeStrokeWidth={0} maskColor="rgba(245,246,247,.7)"/><Controls showInteractive={false}/>
        </ReactFlow>
        {!nodes.length&&<div className="canvas-empty"><span aria-hidden="true"><Blocks size={20}/></span><b>Monte sua jornada</b><p>Arraste um gatilho ou clique em Ferramentas e escolha um bloco para começar.</p></div>}
      </section>
      {simOpen&&<SimulatorPanel playbookId={id} definition={definition} variablesText={simulationVariables} onVariablesText={setSimulationVariables} onView={onSimView} onFocusNode={focusNode} onClose={()=>setSimOpen(false)}/>}
      {toolsOpen&&<aside id="tools-dropdown" className="node-palette tools-dropdown" onKeyDown={event=>{if(event.key==='Escape')setToolsOpen(false)}}>
        <div className="palette-head"><b>Blocos</b><button type="button" className="palette-collapse" aria-label="Recolher painel de blocos" title="Recolher painel" onClick={()=>setToolsOpen(false)}><PanelLeftClose size={16} aria-hidden="true"/></button></div><label className="palette-search"><Search size={16} aria-hidden="true"/><input autoFocus type="search" value={toolsQuery} onChange={event=>setToolsQuery(event.target.value)} placeholder="Buscar blocos…" aria-label="Buscar blocos" /></label>
        {PALETTE_GROUPS.map(([group,kinds])=>{const items=toolsResults.filter(item=>kinds.includes(item.kind));return items.length?<div className="palette-group" key={group} role="group" aria-label={group}><h3>{group}</h3>{items.map(item=><button type="button" draggable title={item.rule} aria-label={`Adicionar bloco ${item.label}: ${item.description}`} onClick={()=>addBlock(item.kind)} onDragStart={event=>dragStart(event,item.kind)} key={item.kind}><span className={`palette-icon ${item.kind} node-group-${kindGroup(item.kind)}`}><item.icon size={16} aria-hidden="true"/></span><span><b>{item.label}</b><small>{item.description}</small></span></button>)}</div>:null})}
        {toolsResults.length===0&&<p className="palette-empty">Nenhum bloco para “{toolsQuery}”. Tente “mensagem”, “condição” ou “etiqueta”.</p>}
      </aside>}
      {inspectorOpen&&selectedNode&&<div className="node-modal-backdrop" onMouseDown={()=>setInspectorOpen(false)} aria-hidden="true"/>}
      {inspectorOpen&&<aside role={selectedNode?'dialog':undefined} aria-modal={selectedNode?true:undefined} aria-label={selectedNode?`Editar ${selectedNode.data.name}`:undefined} className={`flow-inspector floating-panel ${selectedNode?'node-edit-modal':''} ${selectedNode?.data.kind==='ai'?'ai-edit-modal':''} ${selectedNode?.data.kind==='webhook'?'integration-edit-modal':''}`}><button className="panel-close" aria-label="Fechar configurações" onClick={()=>setInspectorOpen(false)}><X size={18} aria-hidden="true"/></button>
        {selectedNode
          ? selectedNode.data.kind==='message'
            ? <MessageEditor key={selectedNode.id} node={selectedNode} tags={contactMeta.data?.tags??[]} onSave={(name,config)=>{updateSelected({name,config});setInspectorOpen(false)}} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='ai'
            ? <AiEditor key={selectedNode.id} node={selectedNode} aiKeyConfigured={aiKey.data?.configured} onSave={saveAi} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='pixel'
            ? <PixelEditor key={selectedNode.id} playbookId={id} node={selectedNode} onSave={(name,config)=>{updateSelected({name,config});setInspectorOpen(false)}} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='webhook'
            ? <WebhookEditor key={selectedNode.id} playbookId={id} node={selectedNode} variablesJson={simulationVariables} onEditTestData={(name,config)=>{updateSelected({name,config});setSelectedNodeId(null);setSelectedEdgeId(null)}} onSave={(name,config)=>{updateSelected({name,config});setInspectorOpen(false)}} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='wait_response'
            ? <WaitEditor key={selectedNode.id} node={selectedNode} onSave={saveWait} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='manipulator'
            ? <ManipulatorEditor key={selectedNode.id} node={selectedNode} onSave={(name,config)=>{updateSelected({name,config});setInspectorOpen(false)}} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='handoff'
            ? <ChatControllerEditor key={selectedNode.id} node={selectedNode} members={contactMeta.data?.members??[]} onSave={config=>{updateSelected({config});setInspectorOpen(false)}} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='delay'
            ? <DelayEditor key={selectedNode.id} node={selectedNode} onSave={config=>{updateSelected({config});setInspectorOpen(false)}} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='buttons'
            ? <MenuEditor key={selectedNode.id} node={selectedNode} onSave={saveMenu} onCancel={()=>setInspectorOpen(false)}/>
            : selectedNode.data.kind==='condition'
              ? <ConditionEditor key={selectedNode.id} node={selectedNode} tags={contactMeta.data?.tags??[]} members={contactMeta.data?.members??[]} boards={kanbanBoards.data??[]} onSave={saveCondition} onCancel={()=>setInspectorOpen(false)}/>
            : <DraftInspector key={selectedNode.id} node={selectedNode} playbooks={(playbooks.data??[]).filter(item=>item.id!==id&&item.status!=='ARCHIVED')} agents={agents.data??[]} agentsLoading={agents.isLoading} aiKeyConfigured={aiKey.data?.configured} tags={contactMeta.data?.tags??[]} members={contactMeta.data?.members??[]} boards={kanbanBoards.data??[]} triggerAssociations={triggerAssociations} isStart={selectedNode.id===start} onSave={(name,config)=>{updateSelected({name,config});setInspectorOpen(false)}} onCancel={()=>setInspectorOpen(false)} onStart={()=>{setStart(selectedNode.id);setDirty(true)}} onRemove={removeSelection}/>
          : selectedEdge
            ? <EdgeInspector edge={selectedEdge} onChange={updateSelectedEdge} onRemove={removeSelection}/>
            : <FlowInspector definition={definition} result={result} importReport={playbook.data.importSource?.report} version={version} restoredVersion={restoredVersion} versions={playbook.data.versions??[]}  onRestore={restoreLocal} onSettings={next=>{setSettings(next);setDirty(true);setResult(null)}} onSelectIssue={(nodeId,edgeId)=>{if(nodeId){setSelectedNodeId(nodeId);setSelectedEdgeId(null);setInspectorOpen(true);flowRef.current?.fitView({nodes:[{id:nodeId}],duration:250,padding:1})}else if(edgeId){setSelectedEdgeId(edgeId);setSelectedNodeId(null)}}}/>
        }
      </aside>}
    </div>
  </div>
}

function defaultConfig(kind:AutomationNodeKind):Record<string,unknown>{
  switch(kind){
    case 'trigger':return {event:'message.received'};
    case 'message':return {items:[{type:'text',text:'',typingSeconds:0}]};
    case 'image':return {url:'',caption:''};
    case 'audio':return {url:'',ptt:true};
    case 'sticker':return {url:''};
    case 'buttons':return {mode:'list',text:'',buttonText:'',buttons:[],timeoutSeconds:0};
    case 'agent':return {agentId:'',prompt:''};
    case 'condition':return {logic:'all',rules:[]};
    case 'delay':return {mode:'duration',duration:5,unit:'minutes'};
    case 'webhook':return {url:'',method:'POST',headers:{},body:'',responseVariable:'integration.response'};
    case 'assign':return {queue:'Atendimento',assigneeId:''};
    case 'tag':return {mode:'add',tagIds:[],tags:[]};
    case 'pixel':return {pixelId:'',eventName:'Purchase',pageId:'',value:'',currency:'BRL'};
    case 'kanban':return {boardId:'',columnId:'',mode:'create_or_move'};
    case 'flow_jump':return {};
    case 'distributor':return {outputs:[{id:'output_1',name:'Saída 1',weight:1},{id:'output_2',name:'Saída 2',weight:1}],preventRepeat:true};
    case 'manipulator':return {target:'',operation:'set',value:'',failureVariable:'manipulator.error'};
    case 'notification':return {phone:'',message:'',name:''};
    case 'handoff':return {state:'ATTENDING',queue:'Atendimento',reason:'Transferência solicitada pela automação.'};
    case 'outcome':return {type:'RESOLVED'};
    case 'wait_response':return {timeoutValue:1,timeoutUnit:'hours',waitIndefinitely:false,bufferSeconds:0};
    case 'ai':return {provider:'openai',authMode:'workspace',model:'gpt-5.4-mini',systemPrompt:'',userMessage:'{{last_message}}',understandAudio:false,understandImage:false,understandPdf:false,identifyReceipt:false,smartConditionals:[],responseVariable:'ai.response',failReasonVariable:'ai.fail.reason',autoSendResponse:false,contextInteractions:1};
  }
}
function normalizeNodeConfig(kind:AutomationNodeKind,value:Record<string,unknown>|undefined):Record<string,unknown>{
  const config={...(value??{})};
  if(kind==='agent'&&typeof config.prompt!=='string'&&typeof config.instructions==='string'){config.prompt=config.instructions;delete config.instructions}
  if(kind==='message'&&!Array.isArray(config.items)){config.items=[{type:'text',text:typeof config.text==='string'?config.text:'',typingSeconds:0}];delete config.text}
  if(kind==='message'&&Array.isArray(config.items))config.items=config.items.map(item=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as {type?:unknown}).type==='media'?{typingSeconds:0,forwarded:false,...item}:item);
  if(kind==='distributor'&&!Array.isArray(config.outputs))config.outputs=defaultConfig('distributor').outputs;
  if(kind==='buttons'&&!Array.isArray(config.buttons))config.buttons=[];
  if(kind==='condition'&&Array.isArray(config.rules)&&typeof config.logic!=='string')config.logic='all';
  if(kind==='webhook'&&typeof config.method!=='string')config.method='POST';
  if(kind==='tag'&&!Array.isArray(config.tagIds))config.tagIds=typeof config.tagId==='string'&&config.tagId?[config.tagId]:[];
  if(kind==='tag'&&!Array.isArray(config.tags))config.tags=typeof config.tag==='string'&&config.tag?[config.tag]:[];
  if(kind==='tag'&&typeof config.mode!=='string')config.mode='add';
  if(kind==='tag'&&config.tagId==='')delete config.tagId;
  if(kind==='tag'&&config.tag==='')delete config.tag;
  if(kind==='handoff'&&typeof config.queue!=='string'&&typeof config.team==='string'){config.queue=config.team;delete config.team}
  if(kind==='handoff'&&!CHAT_STATES.some(item=>item[0]===config.state))config.state='ATTENDING';
  if(kind==='outcome'&&typeof config.type!=='string'){config.type=typeof config.outcome==='string'&&['QUALIFIED','APPOINTMENT','SALE','RESOLVED','HANDOFF','DISQUALIFIED'].includes(config.outcome.toUpperCase())?config.outcome.toUpperCase():'RESOLVED';delete config.outcome}
  return config
}
function JsonHeadersField({value,onChange}:{value:unknown;onChange:(value:Record<string,string>)=>void}){
  const normalized=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};const serialized=JSON.stringify(normalized,null,2);const [draft,setDraft]=useState(serialized);const [error,setError]=useState(false);
  useEffect(()=>{setDraft(serialized);setError(false)},[serialized]);
  function commit(){try{const parsed:unknown=JSON.parse(draft||'{}');if(!parsed||Array.isArray(parsed)||typeof parsed!=='object'||Object.values(parsed).some(item=>typeof item!=='string'))throw new Error();onChange(parsed as Record<string,string>);setError(false)}catch{setError(true)}}
  return <label>Cabeçalhos HTTP<VariableTextarea rows={4} spellCheck={false} value={draft} onChange={setDraft} onBlur={commit}/><small className={error?'field-error':undefined}>{error?'Use um objeto JSON com valores em texto.':'Objeto JSON; variáveis também são aceitas nos valores.'}</small></label>
}
function WaitFields({config,onConfigs}:{config:Record<string,unknown>;onConfigs:(patch:Record<string,unknown>)=>void}){
  const unit=waitUnitOf(config);const indefinite=waitIndefinite(config);const value=Number(config.timeoutValue??1);const buffer=Number(config.bufferSeconds??0);
  const saveReplyTo=String(config.saveReplyTo??'');const replyCount=Number(config.replyToLeadCount??0);
  const timeError=!indefinite&&(!Number.isInteger(value)||value<1?'Informe um número inteiro a partir de 1.':value*WAIT_UNIT_SECONDS[unit]>WAIT_MAX_SECONDS?'O limite é 31 dias no total.':'');
  const bufferError=!Number.isInteger(buffer)||buffer<0||buffer>WAIT_MAX_BUFFER_SECONDS?`Use de 0 a ${WAIT_MAX_BUFFER_SECONDS} segundos.`:'';
  return <><div className="duration-fields"><label>Tempo<input type="number" min="1" step="1" value={value} disabled={indefinite} onChange={event=>onConfigs({timeoutValue:Number(event.target.value)})}/></label><label>Unidade<select value={unit} disabled={indefinite} onChange={event=>onConfigs({timeoutUnit:event.target.value})}>{(Object.keys(WAIT_UNIT_LABELS) as WaitUnit[]).map(item=><option key={item} value={item}>{WAIT_UNIT_LABELS[item].replace(/^./,letter=>letter.toUpperCase())}</option>)}</select></label></div>{timeError&&<small className="field-error">{timeError}</small>}
    <label className="check-field"><input type="checkbox" checked={indefinite} onChange={event=>onConfigs({waitIndefinitely:event.target.checked})}/> Esperar indefinidamente</label>
    <label>Juntar mensagens por (segundos)<input type="number" min="0" max={WAIT_MAX_BUFFER_SECONDS} step="1" value={buffer} onChange={event=>onConfigs({bufferSeconds:Number(event.target.value)})}/><small className={bufferError?'field-error':undefined}>{bufferError||'0 desliga: a primeira mensagem já é a resposta.'}</small></label>
    <div className="config-separator"><span>Ao receber a resposta</span></div>
    <label>Salvar no campo personalizado<input value={saveReplyTo} maxLength={60} onChange={event=>onConfigs({saveReplyTo:event.target.value||undefined})} placeholder="Ex.: resposta-lead"/><small>O valor fica no contato e pode ser usado por outros fluxos.</small></label>
    <label className="check-field"><input type="checkbox" checked={config.saveEmpty!==false} disabled={!saveReplyTo} onChange={event=>onConfigs({saveEmpty:event.target.checked})}/> Salvar mesmo quando a resposta contiver somente mídia</label>
    <label>Reagir à mensagem <span className="optional">(opcional)</span><select value={String(config.reactEmoji??'')} onChange={event=>onConfigs({reactEmoji:event.target.value||undefined})}><option value="">Não reagir</option>{['👍','❤️','😂','😮','😢','🙏','✅','🔥'].map(emoji=><option value={emoji} key={emoji}>{emoji}</option>)}</select></label>
    <label>Responder citando a mensagem<input type="number" min="0" max="10" step="1" value={replyCount} onChange={event=>onConfigs({replyToLeadCount:Math.min(10,Math.max(0,Number(event.target.value)||0))})}/><small>Quantidade das próximas mensagens a enviar como resposta: 0 a 10.</small></label></>
}
function DistributorFields({config,counts,onConfigs}:{config:Record<string,unknown>;counts:Record<string,number>;onConfigs:(patch:Record<string,unknown>)=>void}){
  const outputs=distributorOutputsOf(config);
  const update=(index:number,patch:Partial<DistributorOutput>)=>onConfigs({outputs:outputs.map((output,itemIndex)=>itemIndex===index?{...output,...patch}:output)});
  const add=()=>{if(outputs.length>=10)return;const used=new Set(outputs.map(output=>output.id));let n=outputs.length+1;while(used.has(`output_${n}`))n+=1;onConfigs({outputs:[...outputs,{id:`output_${n}`,name:`Saída ${n}`,weight:1}]})};
  return <><div className="menu-options-head"><b>Saídas ({outputs.length}/10)</b><button type="button" className="menu-add" onClick={add} disabled={outputs.length>=10}><Plus size={16}/> Saída</button></div>
    <ol className="distributor-fields">{outputs.map((output,index)=><li key={output.id}><div className="distributor-output-title"><span>{index+1}</span><b>{counts[output.id]??0} contatos</b>{outputs.length>2&&<button type="button" aria-label={`Remover saída ${index+1}`} onClick={()=>onConfigs({outputs:outputs.filter((_,itemIndex)=>itemIndex!==index)})}><X size={15}/></button>}</div><label>Nome<input value={output.name} maxLength={80} onChange={event=>update(index,{name:event.target.value})}/></label><label>Peso<input type="number" min="1" max="100" step="1" value={output.weight} onChange={event=>update(index,{weight:Math.min(100,Math.max(1,Number(event.target.value)||1))})}/></label><small>Identificador: {output.id}</small></li>)}</ol>
    <label className="check-field"><input type="checkbox" checked={config.preventRepeat!==false} onChange={event=>onConfigs({preventRepeat:event.target.checked})}/> Manter o contato sempre na mesma saída</label>
    <p className="field-help">O menor total proporcional ao peso recebe o próximo contato. Os contadores são atualizados após cada execução.</p></>
}
function TriggerAssociations({items}:{items:TriggerAssociation[]}){
  const labels:Record<TriggerAssociation['slot'],string>={WELCOME:'Boas-vindas',DEFAULT_RESPONSE:'Resposta padrão',CONVERSATION_RESOLVED:'Conversa finalizada',HANDOFF_CLOSED:'Atendimento finalizado'};
  return <div className="trigger-associations"><b>Iniciado por</b>{items.length?<ul>{items.map(item=><li key={`${item.channelId}:${item.slot}`}><span>{labels[item.slot]} em <strong>{item.channelName}</strong></span></li>)}</ul>:<p>Este fluxo ainda não está associado a um slot de conexão.</p>}<Link to="/settings?tab=default-flows">Configurar fluxos padrão →</Link></div>
}

// O Leona salva sozinho; aqui todo editor tem Cancelar/Salvar. Este invólucro dá o par aos blocos
// que ainda usam o NodeInspector, sem reescrever os doze formulários dele: as edições vão para um
// rascunho local e só chegam ao fluxo no Salvar.
// Departamento e responsável saem do cadastro, não de texto livre (Leona faz igual). Uma fila importada
// em texto continua visível até ser substituída; departamento apagado ou inativo é sinalizado aqui.
function DepartmentPicker({config,members,onConfigs}:{config:Record<string,unknown>;members:ConditionMember[];onConfigs:(patch:Record<string,unknown>)=>void}){
  const departments=useDepartments();
  const list=departments.data??[];
  const departmentId=String(config.departmentId??'');
  const legacyQueue=String(config.queue??'').trim();
  const chosen=list.find(item=>item.id===departmentId);
  const assigneeId=String(config.assigneeId??'');
  const options=chosen?chosen.members.map(item=>({id:item.membership.user.id,name:item.membership.user.name})):members;
  return <>
    <label>Departamento<select value={departmentId} onChange={event=>{const next=event.target.value;const picked=list.find(item=>item.id===next);const keeps=next?picked?.members.some(item=>item.membership.user.id===assigneeId):true;onConfigs({departmentId:next||undefined,queue:picked?.name,...(keeps?{}:{assigneeId:undefined})})}}>
      <option value="">Nenhum</option>
      {list.map(item=><option key={item.id} value={item.id}>{item.name}{item.isActive?'':' (inativo)'}</option>)}
    </select></label>
    {departmentId&&!chosen&&!departments.isLoading&&<p className="field-error">O departamento salvo neste bloco não existe mais neste workspace. Escolha outro.</p>}
    {chosen&&!chosen.isActive&&<p className="field-help">Este departamento está desativado. O chat continua sendo atribuído a ele.</p>}
    {!departmentId&&legacyQueue&&<p className="field-help">Fila importada em texto: “{legacyQueue}”. Escolha um departamento para substituí-la.</p>}
    <label>Responsável <span className="optional">(opcional)</span><select value={assigneeId} onChange={event=>onConfigs({assigneeId:event.target.value||undefined})}>
      <option value="">Qualquer atendente</option>
      {options.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      {assigneeId&&!options.some(item=>item.id===assigneeId)&&<option value={assigneeId}>{assigneeId} (fora do departamento)</option>}
    </select></label>
  </>
}
function DraftInspector({node,onSave,onCancel,...rest}:Omit<Parameters<typeof NodeInspector>[0],'onName'|'onConfig'|'onConfigs'>&{onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const [draft,setDraft]=useState({name:node.data.name,config:{...node.data.config}});
  const changed=draft.name!==node.data.name||JSON.stringify(draft.config)!==JSON.stringify(node.data.config);
  const drafted={...node,data:{...node.data,name:draft.name,config:draft.config}};
  return <>
    <NodeInspector {...rest} node={drafted} onName={name=>setDraft(current=>({...current,name}))} onConfig={(key,value)=>setDraft(current=>({...current,config:{...current.config,[key]:value}}))} onConfigs={patch=>setDraft(current=>({...current,config:{...current.config,...patch}}))}/>
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={()=>onSave(draft.name,draft.config)} disabled={!changed}>Salvar</button></footer>
  </>
}
function NodeInspector({node,playbooks,agents,agentsLoading,aiKeyConfigured,tags,members,boards,triggerAssociations,isStart,onName,onConfig,onConfigs,onStart,onRemove}:{node:FlowNode;playbooks:Playbook[];agents:AiAgent[];agentsLoading:boolean;aiKeyConfigured:boolean|undefined;tags:ContactMeta['tags'];members:ConditionMember[];boards:KanbanBoard[];triggerAssociations:TriggerAssociation[];isStart:boolean;onName:(value:string)=>void;onConfig:(key:string,value:unknown)=>void;onConfigs:(patch:Record<string,unknown>)=>void;onStart:()=>void;onRemove:()=>void}){
  const kind=node.data.kind;const KindIcon=kindMeta[kind].icon;const config=node.data.config;
  const selectedTagIds=Array.isArray(config.tagIds)?config.tagIds.filter((value):value is string=>typeof value==='string'):[];
  const customTags=Array.isArray(config.tags)?config.tags.filter((value):value is string=>typeof value==='string'):[];
  return <><header><span className={`palette-icon ${kind}`}><KindIcon size={16} aria-hidden="true"/></span><div><b>{kindMeta[kind].label}</b></div></header><div className="inspector-form">
    <div className="config-callout"><b>Regra deste bloco</b><p>{kindMeta[kind].rule}{connectionRule(kind)?` ${connectionRule(kind)}`:''}</p></div>
    <label>Nome<input value={node.data.name} onChange={event=>onName(event.target.value)} /></label>
    {kind==='trigger'&&<TriggerAssociations items={triggerAssociations}/>}
    {kind==='trigger'&&<label>Evento<select value={String(config.event??'message.received')} onChange={event=>onConfig('event',event.target.value)}><option value="message.received">Mensagem recebida</option><option value="tag.added">Etiqueta adicionada</option><option value="conversation.created">Conversa criada</option></select></label>}
    {kind==='trigger'&&<><label className="check-field"><input type="checkbox" checked={config.oncePerContact===true} onChange={event=>onConfig('oncePerContact',event.target.checked)}/>Executar só uma vez por contato</label><p className="field-help">Se marcado, quem já passou por este fluxo não recomeça ao mandar nova mensagem; volta a valer a cada nova conversa (após encerrar).</p></>}
    {kind==='image'&&<><MediaUploadField label="Imagem" value={String(config.url??'')} accept="image/jpeg,image/png,image/webp" onChange={value=>onConfig('url',value)}/><label>Legenda opcional<WhatsAppField rows={3} value={String(config.caption??'')} onChange={value=>onConfig('caption',value)} placeholder="Use {{variavel}} para personalizar." /></label></>}
    {kind==='audio'&&<><MediaUploadField label="Áudio" value={String(config.url??'')} accept="audio/*" onChange={value=>onConfig('url',value)}/><label className="check-field"><input type="checkbox" checked={config.ptt===true} onChange={event=>onConfig('ptt',event.target.checked)}/> Enviar como mensagem de voz</label></>}
    {kind==='sticker'&&<><MediaUploadField label="Figurinha WebP" value={String(config.url??'')} accept="image/webp,.webp" onChange={value=>onConfig('url',value)}/><p className="field-help">Use WebP compatível com WhatsApp. O arquivo será enviado pelo canal Baileys.</p></>}
    {kind==='ai'&&<>{aiKeyConfigured===false&&<p className="field-help">Sem chave da OpenAI no workspace, o bloco usa a chave padrão do servidor, se houver; sem nenhuma, segue pela saída de erro. Configure em Configurações → Inteligência artificial.</p>}<label>Modelo<input value={String(config.model??'gpt-5.4-mini')} onChange={event=>onConfig('model',event.target.value)} list="ai-models"/><datalist id="ai-models"><option value="gpt-5.4-mini"/><option value="gpt-5.4"/><option value="gpt-4.1-mini"/></datalist></label><label>Prompt do sistema<VariableTextarea rows={8} value={String(config.systemPrompt??'')} onChange={value=>onConfig('systemPrompt',value)} placeholder="Explique à IA o que analisar e o formato da resposta."/></label><label>Mensagem do usuário<VariableInput label="Mensagem do usuário" value={String(config.userMessage??'{{last_message}}')} onChange={value=>onConfig('userMessage',value)}/><small>Use {'{{last_message}}'} para a última mensagem do contato.</small></label><label className="check-field"><input type="checkbox" checked={config.understandImage===true} onChange={event=>onConfig('understandImage',event.target.checked)}/> Ler imagens recebidas</label><label className="check-field"><input type="checkbox" checked={config.understandPdf===true} onChange={event=>onConfig('understandPdf',event.target.checked)}/> Ler PDFs recebidos</label><label className="check-field"><input type="checkbox" checked={config.autoSendResponse===true} onChange={event=>onConfig('autoSendResponse',event.target.checked)}/> Enviar a resposta ao contato</label><label>Salvar resposta em<input value={String(config.responseVariable??'ai.response')} onChange={event=>onConfig('responseVariable',event.target.value)}/></label><label>Salvar motivo da falha em<input value={String(config.failReasonVariable??'ai.fail.reason')} onChange={event=>onConfig('failReasonVariable',event.target.value)}/></label><label>Mensagens de contexto<input type="number" min="1" max="20" value={Number(config.contextInteractions??1)} onChange={event=>onConfig('contextInteractions',Math.min(20,Math.max(1,Number(event.target.value)||1)))}/></label></>}
    {kind==='wait_response'&&<WaitFields config={config} onConfigs={onConfigs}/>}
    {kind==='agent'&&<><label>Agente configurado<select value={String(config.agentId??'')} onChange={event=>onConfig('agentId',event.target.value)} disabled={agentsLoading}><option value="">{agentsLoading?'Carregando agentes…':'Selecione um agente'}</option>{agents.filter(agent=>agent.isActive).map(agent=><option key={agent.id} value={agent.id}>{agent.name} · {agent.model}</option>)}</select></label>{!agentsLoading&&!agents.some(agent=>agent.isActive)&&<p className="field-help">Crie e ative um agente no módulo Agentes de IA antes de publicar.</p>}<label>Instrução adicional do bloco<VariableTextarea rows={4} value={String(config.prompt??'')} onChange={value=>onConfig('prompt',value)} placeholder="Opcional: contexto específico desta etapa." /></label><p className="field-help">Objetivo, tom, confiança e handoff são controlados pelo agente selecionado.</p></>}
    {kind==='webhook'&&<><label>URL HTTPS<input type="url" value={String(config.url??'')} onChange={event=>onConfig('url',event.target.value)} placeholder="https://api.exemplo.com/webhook" /></label><label>Método HTTP<select value={String(config.method??'POST')} onChange={event=>onConfig('method',event.target.value)}><option value="GET">GET</option><option value="POST">POST</option><option value="PUT">PUT</option><option value="PATCH">PATCH (legado)</option><option value="DELETE">DELETE (legado)</option></select></label><JsonHeadersField value={config.headers} onChange={value=>onConfig('headers',value)}/>{String(config.method??'POST')!=='GET'&&<label>Corpo da requisição<textarea rows={5} value={String(config.body??'')} onChange={event=>onConfig('body',event.target.value)} placeholder={'{"telefone":"{{contact.phone}}"}'}/><small>JSON ou texto; variáveis com {'{{caminho}}'}.</small></label>}<label>Salvar resposta na variável<input value={String(config.responseVariable??'')} onChange={event=>onConfig('responseVariable',event.target.value||undefined)} placeholder="integration.response" /></label><div className="response-fields"><b>Campos da resposta</b>{(Array.isArray(config.responseFields)?config.responseFields as Array<{path:string;variable:string}>:[]).map((field,index,all)=><div key={index}><input aria-label={`Caminho do campo ${index+1}`} value={field.path} onChange={event=>onConfig('responseFields',all.map((item,i)=>i===index?{...item,path:event.target.value}:item))} placeholder="body.accepted"/><input aria-label={`Variável do campo ${index+1}`} value={field.variable} onChange={event=>onConfig('responseFields',all.map((item,i)=>i===index?{...item,variable:event.target.value}:item))} placeholder="kovil.receipt.accepted"/><button type="button" aria-label={`Remover campo ${index+1}`} onClick={()=>onConfig('responseFields',all.filter((_,i)=>i!==index))}><X size={14}/></button></div>)}<button type="button" className="add-button-option" disabled={Array.isArray(config.responseFields)&&config.responseFields.length>=20} onClick={()=>onConfig('responseFields',[...(Array.isArray(config.responseFields)?config.responseFields:[]),{path:'',variable:''}])}>+ Adicionar campo</button><p className="field-help">Caminho em status, body ou headers da resposta (ex.: body.accepted) e a variável que recebe o valor.</p></div><p className="field-help">Respostas 2xx seguem por sucesso; erro HTTP, timeout de 30 s ou falha de rede seguem por erro.</p></>}
    {kind==='assign'&&<><DepartmentPicker config={config} members={members} onConfigs={onConfigs}/><p className="field-help">Escolha ao menos um departamento ou um responsável.</p></>}
    {kind==='tag'&&<><label>Ação<select value={String(config.mode??'add')} onChange={event=>onConfig('mode',event.target.value)}><option value="add">Adicionar etiquetas</option><option value="remove">Remover etiquetas</option></select></label><div className="tag-picker"><b>Etiquetas do workspace</b>{tags.length?tags.map(tag=><label key={tag.id} className="check-field"><input type="checkbox" checked={selectedTagIds.includes(tag.id)} onChange={event=>onConfig('tagIds',event.target.checked?[...selectedTagIds,tag.id]:selectedTagIds.filter(id=>id!==tag.id))}/><i style={{background:tag.color}}/>{tag.name}</label>):<p className="field-help">Nenhuma etiqueta cadastrada ainda.</p>}</div><label>Outras etiquetas, separadas por vírgula<input value={customTags.join(', ')} onChange={event=>onConfig('tags',event.target.value.split(',').map(value=>value.trim()).filter(Boolean))} placeholder="vip, retorno" /></label><p className="field-help">Ao adicionar, nomes novos são criados. Ao remover, nomes inexistentes são ignorados.</p></>}
    {kind==='kanban'&&<KanbanFields config={config} boards={boards} onConfigs={onConfigs}/>}
    {kind==='flow_jump'&&<><label>Fluxo de destino<select value={String(config.targetPlaybookId??'')} onChange={event=>{const target=playbooks.find(item=>item.id===event.target.value);onConfigs({targetPlaybookId:event.target.value||undefined,...(target?{targetName:target.name}:{})})}}><option value="">Selecione o fluxo</option>{playbooks.map(item=><option value={item.id} key={item.id}>{item.name}{item.status==='PAUSED'?' · pausado':item.status!=='PUBLISHED'?' · não publicado':''}</option>)}</select></label>{!config.targetPlaybookId&&config.targetName&&<div className="config-callout warning"><b>Destino importado não resolvido</b><p>Na Leona: {String(config.targetName)} — escolha o fluxo correspondente.</p></div>}<p className="field-help">O fluxo atual termina e a conversa continua na versão publicada do destino.</p></>}
    {kind==='distributor'&&<DistributorFields config={config} counts={node.data.distributorCounts??{}} onConfigs={onConfigs}/>}
    {kind==='notification'&&<><label>Rótulo <span className="optional">(opcional)</span><input value={String(config.name??'')} maxLength={80} onChange={event=>onConfig('name',event.target.value)} placeholder="Ex.: Erro da IA"/></label><label>Número da equipe<input type="tel" value={String(config.phone??'')} onChange={event=>onConfig('phone',event.target.value)} placeholder="+5571999999999"/><small>Use E.164: +, DDI, DDD e número, sem espaços.</small></label><label>Mensagem<WhatsAppField value={String(config.message??'')} onChange={value=>onConfig('message',value)} rows={5} maxLength={1024} placeholder="Falha no atendimento de {{contact.name}}."/><small>Variáveis do fluxo são substituídas antes do envio.</small></label><div className="ai-how"><Info size={18}/><div><b>Sem impacto no cliente</b><p>O aviso usa o canal da conversa, não cria contato no inbox e uma falha de envio não interrompe o fluxo.</p></div></div></>}
    {kind==='outcome'&&<><label>Tipo de resultado<select value={String(config.type??'RESOLVED')} onChange={event=>onConfig('type',event.target.value)}><option value="QUALIFIED">Lead qualificado</option><option value="APPOINTMENT">Agendamento</option><option value="SALE">Venda</option><option value="RESOLVED">Atendimento resolvido</option><option value="HANDOFF">Transferência humana</option><option value="DISQUALIFIED">Lead desqualificado</option></select></label><label>Valor em centavos (opcional)<input type="number" min="0" step="1" value={typeof config.valueCents==='number'?config.valueCents:''} onChange={event=>onConfig('valueCents',event.target.value===''?undefined:Number(event.target.value))} placeholder="Ex.: 15000" /></label></>}
    <button className={isStart?'start active':'start'} onClick={onStart} disabled={isStart||kind!=='trigger'}>{isStart?'✓ Nó inicial do fluxo':kind==='trigger'?'Definir como nó inicial':'Somente um gatilho pode iniciar'}</button><button className="danger-link" onClick={onRemove}>Excluir bloco</button>
  </div></>
}
function KanbanFields({config,boards,onConfigs}:{config:Record<string,unknown>;boards:KanbanBoard[];onConfigs:(patch:Record<string,unknown>)=>void}){const board=boards.find(item=>item.id===config.boardId);return <><label>Quadro<select value={String(config.boardId??'')} onChange={event=>{const next=boards.find(item=>item.id===event.target.value);onConfigs({boardId:event.target.value,columnId:next?.columns[0]?.id??''})}}><option value="">Selecione um quadro</option>{boards.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select></label><label>Coluna<select value={String(config.columnId??'')} disabled={!board} onChange={event=>onConfigs({columnId:event.target.value})}><option value="">Selecione uma coluna</option>{board?.columns.map(column=><option value={column.id} key={column.id}>{column.name}</option>)}</select></label><label>Ação<select value={String(config.mode??'create_or_move')} onChange={event=>onConfigs({mode:event.target.value})}><option value="create_or_move">Criar ou mover card</option><option value="create_only">Somente criar se não existir</option><option value="move_only">Somente mover se já existir</option></select></label>{boards.length===0&&<p className="field-help">Crie um quadro e suas colunas no módulo Kanban antes de configurar este bloco.</p>}</>}
const MENU_EMOJIS=['😀','😊','😉','😍','🙏','👍','👋','🎉','🔥','✅','❌','⭐','💬','📅','📞','💰'];
const TIMEOUT_UNITS={minutes:60,hours:3600,days:86400} as const;
type TimeoutUnit=keyof typeof TIMEOUT_UNITS;
function WhatsAppField({id,value,onChange,rows=5,maxLength,placeholder,invalid}:{id?:string;value:string;onChange:(value:string)=>void;rows?:number;maxLength?:number;placeholder?:string;invalid?:boolean}){
  const ref=useRef<HTMLTextAreaElement>(null);const [emojiOpen,setEmojiOpen]=useState(false);
  function format(open:string,close=open){
    const el=ref.current;if(!el)return;
    const {selectionStart:from,selectionEnd:to,value:current}=el;const selected=current.slice(from,to)||'texto';
    onChange(current.slice(0,from)+open+selected+close+current.slice(to));
    requestAnimationFrame(()=>{el.focus();el.setSelectionRange(from+open.length,from+open.length+selected.length)});
  }
  function insertEmoji(emoji:string){
    const el=ref.current;const at=el?.selectionStart??value.length;
    onChange(value.slice(0,at)+emoji+value.slice(el?.selectionEnd??at));setEmojiOpen(false);
    requestAnimationFrame(()=>{el?.focus();el?.setSelectionRange(at+emoji.length,at+emoji.length)});
  }
  return <div className={`menu-message ${invalid?'invalid':''}`}>
    <textarea id={id} ref={ref} rows={rows} value={value} onChange={event=>onChange(event.target.value)} placeholder={placeholder} maxLength={maxLength}/>
    <div className="menu-format" role="toolbar" aria-label="Formatação do WhatsApp">
      <button type="button" title="Negrito" aria-label="Negrito" onClick={()=>format('*')}><Bold size={16}/></button>
      <button type="button" title="Itálico" aria-label="Itálico" onClick={()=>format('_')}><Italic size={16}/></button>
      <button type="button" title="Tachado" aria-label="Tachado" onClick={()=>format('~')}><Strikethrough size={16}/></button>
      <button type="button" title="Emoji" aria-label="Inserir emoji" aria-expanded={emojiOpen} onClick={()=>setEmojiOpen(open=>!open)}><Smile size={16}/></button>
      <button type="button" title="Monoespaçado" aria-label="Monoespaçado" onClick={()=>format('```')}><Code size={16}/></button>
      <select title="Inserir variável" aria-label="Inserir variável" value="" onChange={event=>{const path=event.target.value;if(!path)return;const el=ref.current;const at=el?.selectionStart??value.length;const token=`{{${path}}}`;onChange(value.slice(0,at)+token+value.slice(el?.selectionEnd??at));requestAnimationFrame(()=>{el?.focus();el?.setSelectionRange(at+token.length,at+token.length)})}}><option value="">{'{ }'}</option><VariableOptions/></select>
      {emojiOpen&&<div className="menu-emoji" role="listbox" aria-label="Emojis">{MENU_EMOJIS.map(emoji=><button type="button" role="option" aria-selected="false" key={emoji} onClick={()=>insertEmoji(emoji)}>{emoji}</button>)}</div>}
    </div>
  </div>
}
function VariableTextarea({value,onChange,rows=5,maxLength,placeholder,spellCheck=true,onBlur,invalid,disabled=false}:{value:string;onChange:(value:string)=>void;rows?:number;maxLength?:number;placeholder?:string;spellCheck?:boolean;onBlur?:()=>void;invalid?:boolean;disabled?:boolean}){
  const ref=useRef<HTMLTextAreaElement>(null);function insert(path:string){if(!path)return;const el=ref.current;const at=el?.selectionStart??value.length;const token=`{{${path}}}`;onChange(value.slice(0,at)+token+value.slice(el?.selectionEnd??at));requestAnimationFrame(()=>{el?.focus();el?.setSelectionRange(at+token.length,at+token.length)})}
  return <div className={`variable-textarea ${invalid?'invalid':''}`}><textarea ref={ref} rows={rows} maxLength={maxLength} spellCheck={spellCheck} disabled={disabled} value={value} onChange={event=>onChange(event.target.value)} onBlur={onBlur} placeholder={placeholder}/><select title="Inserir variável" aria-label="Inserir variável no texto" disabled={disabled} value="" onChange={event=>insert(event.target.value)}><option value="">{'{ }'}</option><VariableOptions/></select></div>
}
function WaitEditor({node,onSave,onCancel}:{node:FlowNode;onSave:(config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const [config,setConfig]=useState<Record<string,unknown>>({...node.data.config});const patch=(change:Record<string,unknown>)=>setConfig(current=>({...current,...change}));
  const unit=waitUnitOf(config);const indefinite=waitIndefinite(config);const value=Number(config.timeoutValue??1);const buffer=Number(config.bufferSeconds??0);const replyCount=Number(config.replyToLeadCount??0);const saveReplyTo=String(config.saveReplyTo??'');
  const timeError=!indefinite&&(!Number.isInteger(value)||value<1?'Informe um número inteiro a partir de 1.':value*WAIT_UNIT_SECONDS[unit]>WAIT_MAX_SECONDS?'O limite é 31 dias no total.':'');
  const bufferError=!Number.isInteger(buffer)||buffer<0||buffer>WAIT_MAX_BUFFER_SECONDS?`Use de 0 a ${WAIT_MAX_BUFFER_SECONDS} segundos.`:'';
  const fieldError=saveReplyTo&&!/^[\w.-]+$/.test(saveReplyTo)?'Use letras, números, _, - e pontos.':'';
  function save(){if(timeError||bufferError||fieldError)return;const message=String(config.message??'');onSave({...config,saveReplyTo:saveReplyTo||undefined,message:message.trim()?message:undefined})}
  return <><header><span className="palette-icon wait_response"><Hourglass size={17} aria-hidden="true"/></span><div><b>Editar Aguarda Resposta</b></div></header>
    <div className="inspector-form ai-editor wait-editor">
      <ToggleCard title="Aguardar indefinidamente (sem encerrar automaticamente por tempo)" description="O fluxo só avança quando o lead responder (ou por outra ação externa)." checked={indefinite} onChange={checked=>patch({waitIndefinitely:checked})}/>
      {!indefinite&&<div className="wait-time"><span>Tempo máximo aguardando a resposta do lead</span><div className="duration-fields"><input type="number" min="1" step="1" aria-label="Tempo" value={value} onChange={event=>patch({timeoutValue:Number(event.target.value)})}/><select aria-label="Unidade" value={unit} onChange={event=>patch({timeoutUnit:event.target.value})}>{(Object.keys(WAIT_UNIT_LABELS) as WaitUnit[]).map(item=><option key={item} value={item}>{WAIT_UNIT_LABELS[item].replace(/^./,letter=>letter.toUpperCase())}</option>)}</select></div><small className={timeError?'field-error':undefined}>{timeError||`Limite total: 31 dias (máximo ${Math.floor(WAIT_MAX_SECONDS/WAIT_UNIT_SECONDS[unit])} nesta unidade).`}</small></div>}
      <ToggleCard title="Ativar buffer de mensagens" description="Ative o buffer para definir o tempo de espera entre mensagens." checked={buffer>0} onChange={checked=>patch({bufferSeconds:checked?10:0})}>{buffer>0&&<label className="wait-inline">Juntar mensagens por (segundos)<input type="number" min="1" max={WAIT_MAX_BUFFER_SECONDS} step="1" value={buffer} onChange={event=>patch({bufferSeconds:Number(event.target.value)})}/>{bufferError&&<small className="field-error">{bufferError}</small>}</label>}</ToggleCard>
      <ToggleCard title="Responder como resposta à mensagem do lead" description="As próximas mensagens do fluxo saem citando a resposta do lead." checked={replyCount>0} onChange={checked=>patch({replyToLeadCount:checked?1:0})}>{replyCount>0&&<label className="wait-inline">Quantas mensagens citar<input type="number" min="1" max="10" step="1" value={replyCount} onChange={event=>patch({replyToLeadCount:Math.min(10,Math.max(1,Number(event.target.value)||1))})}/></label>}</ToggleCard>
      <ToggleCard title="Reagir na mensagem do lead" description="Reage na última resposta do lead ao enviar o próximo bloco." checked={Boolean(config.reactEmoji)} onChange={checked=>patch({reactEmoji:checked?'👍':undefined})}>{Boolean(config.reactEmoji)&&<div className="wait-emojis" role="radiogroup" aria-label="Reação">{['👍','❤️','😂','😮','😢','🙏','✅','🔥'].map(emoji=><button type="button" role="radio" aria-checked={config.reactEmoji===emoji} className={config.reactEmoji===emoji?'active':''} key={emoji} onClick={()=>patch({reactEmoji:emoji})}>{emoji}</button>)}</div>}</ToggleCard>
      <label>Campo para salvar a informação no usuário<input value={saveReplyTo} maxLength={60} placeholder="Nome" aria-invalid={Boolean(fieldError)} onChange={event=>patch({saveReplyTo:event.target.value})}/>{fieldError&&<small className="field-error">{fieldError}</small>}</label>
      {saveReplyTo&&<label className="check-field"><input type="checkbox" checked={config.saveEmpty!==false} onChange={event=>patch({saveEmpty:event.target.checked})}/> Salvar mesmo quando a resposta contiver somente mídia</label>}
      <label>Mensagem antes de aguardar a resposta<WhatsAppField value={String(config.message??'')} onChange={message=>patch({message})} rows={4} maxLength={4096} placeholder="Ex.: Qual é o seu nome?"/></label>
    </div>
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar</button></footer></>
}
function ChatControllerEditor({node,members,onSave,onCancel}:{node:FlowNode;members:ConditionMember[];onSave:(config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const [config,setConfig]=useState<Record<string,unknown>>({...node.data.config});const patch=(change:Record<string,unknown>)=>setConfig(current=>({...current,...change}));
  const [state,,effect]=chatStateOf(config);
  function save(){const next:Record<string,unknown>={...config,state};if(state!=='ATTENDING'){delete next.departmentId;delete next.queue;delete next.assigneeId;delete next.reason}if(state!=='AWAITING')delete next.returnToAi;onSave(next)}
  return <><header><span className="palette-icon handoff"><Headset size={17} aria-hidden="true"/></span><div><b>Editar Controlador de Chat</b></div></header>
    <div className="inspector-form ai-editor chat-controller-editor">
      <label>Mover o chat para<select value={state} onChange={event=>patch({state:event.target.value})}>{CHAT_STATES.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select><small>{effect}</small></label>
      {state==='ATTENDING'&&<><DepartmentPicker config={config} members={members} onConfigs={patch}/><label>Motivo<WhatsAppField rows={4} value={String(config.reason??'')} onChange={reason=>patch({reason})} placeholder="Explique por que a conversa será transferida."/></label></>}
      {state==='AWAITING'&&<ToggleCard title="Continuar o fluxo depois" description="Avançado: o bloco ganha uma saída e o fluxo segue após colocar o chat em Aguardando." checked={config.returnToAi===true} onChange={checked=>patch({returnToAi:checked})}/>}
    </div>
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar</button></footer></>
}
function DelayEditor({node,onSave,onCancel}:{node:FlowNode;onSave:(config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const tz=useWorkspace().data?.timezone??'America/Bahia';const hours=useBusinessHours();
  const initial=delayConfigOf(node.data.config);
  const [mode,setMode]=useState<DelayCfg['mode']>(initial.mode);const [submitted,setSubmitted]=useState(false);
  const [duration,setDuration]=useState(initial.mode==='duration'?{value:initial.duration,unit:initial.unit}:{value:5,unit:'minutes' as DelayUnit});
  const [local,setLocal]=useState<string|null>(null);
  const [days,setDays]=useState(initial.mode==='schedule'?initial.days:defaultScheduleDays());
  const localValue=local??(initial.mode==='date'?isoToLocal(initial.runAt,tz):'');
  const cfg:DelayCfg=mode==='duration'?{mode,duration:duration.value,unit:duration.unit}:mode==='date'?{mode,runAt:localValue?localToIso(localValue,tz):''}:{mode,...(initial.mode==='schedule'&&initial.timezone?{timezone:initial.timezone}:{}),days};
  const error=delayCfgError(cfg);
  const patchDay=(day:number,patch:Partial<(typeof days)[number]>)=>setDays(current=>current.map(item=>item.day===day?{...item,...patch}:item));
  const tabs:Array<[DelayCfg['mode'],string]>=[['duration','Intervalo'],['date','Data'],['schedule','Horários']];
  return <><header><span className="palette-icon delay"><Clock size={17} aria-hidden="true"/></span><div><b>Editar Intervalo inteligente</b></div></header>
    <div className="inspector-form ai-editor delay-editor">
      <div className="delay-tabs" role="tablist">{tabs.map(([key,label])=><button type="button" role="tab" aria-selected={mode===key} className={mode===key?'active':''} key={key} onClick={()=>setMode(key)}>{label}</button>)}</div>
      {mode==='duration'&&<div className="wait-time"><span>Aguardar por</span><div className="duration-fields"><input type="number" min="1" step="1" aria-label="Tempo" value={duration.value} onChange={event=>setDuration({...duration,value:Number(event.target.value)})}/><select aria-label="Unidade" value={duration.unit} onChange={event=>setDuration({...duration,unit:event.target.value as DelayUnit})}>{(Object.keys(DELAY_UNIT_LABELS) as DelayUnit[]).map(unit=><option key={unit} value={unit}>{DELAY_UNIT_LABELS[unit][1].replace(/^./,letter=>letter.toUpperCase())}</option>)}</select></div><small>O fluxo pausa e retoma automaticamente. Limite total: 31 dias.</small></div>}
      {mode==='date'&&<label>Continuar em<div className="delay-date"><input type="datetime-local" value={localValue} onChange={event=>setLocal(event.target.value)}/><span className="delay-tz">{tz}</span></div><small>Se a data já passou, o fluxo continua imediatamente. Limite de 365 dias.</small></label>}
      {mode==='schedule'&&<><button type="button" className="delay-copy" disabled={!hours.data} onClick={()=>hours.data&&setDays(current=>current.map(item=>{const open=hours.data!.days.find(day=>day.day===item.day);return open?{...item,enabled:open.enabled,start:open.open,end:open.close}:item}))}>Usar horários de funcionamento</button>
        {DISPLAY_DAY_ORDER.map(day=>{const item=days.find(entry=>entry.day===day)!;return <ToggleCard key={day} title={DAY_NAMES[day]!} description={item.enabled?`${item.start}–${item.end}`:'Não retoma neste dia'} checked={item.enabled} onChange={enabled=>patchDay(day,{enabled})}>{item.enabled&&<div className="delay-range"><input type="time" aria-label={`Início de ${DAY_NAMES[day]}`} value={item.start} onChange={event=>patchDay(day,{start:event.target.value})}/><span>às</span><input type="time" aria-label={`Fim de ${DAY_NAMES[day]}`} value={item.end} onChange={event=>patchDay(day,{end:event.target.value})}/></div>}</ToggleCard>})}
        <small className="field-help">Se o contato chegar fora da faixa, o fluxo retoma no próximo início ativo ({initial.mode==='schedule'&&initial.timezone?initial.timezone:tz}).</small></>}
      {error&&(submitted||mode==='schedule')&&<small className="field-error">{error}</small>}
    </div>
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={()=>{setSubmitted(true);if(!error)onSave(cfg)}}>Salvar</button></footer></>
}
function ToggleCard({title,description,checked,onChange,tone,children}:{title:string;description:string;checked:boolean;onChange:(checked:boolean)=>void;tone?:'success';children?:ReactNode}){
  return <div className={`ai-toggle-card ${tone??''}`}><div><b>{title}</b><p>{description}</p>{children}</div><button type="button" role="switch" aria-checked={checked} aria-label={title} className={`ai-switch ${checked?'active':''}`} onClick={()=>onChange(!checked)}><span/></button></div>
}
function AiEditor({node,aiKeyConfigured,onSave,onCancel}:{node:FlowNode;aiKeyConfigured:boolean|undefined;onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const initial={...defaultConfig('ai'),...node.data.config};
  const [name,setName]=useState(node.data.name);const [config,setConfig]=useState<Record<string,unknown>>(initial);const [submitted,setSubmitted]=useState(false);
  const conditions=aiConditionalsOf(config);const contextCount=Math.min(20,Math.max(1,Number(config.contextInteractions)||1));
  const patch=(key:string,value:unknown)=>setConfig(current=>({...current,[key]:value}));
  const conditionErrors=conditions.map((item,index)=>!item.label.trim()||!item.instruction.trim()?`Preencha nome e instrução da condicional ${index+1}.`:conditions.some((other,i)=>i!==index&&other.id===item.id)?`A condicional ${index+1} está duplicada.`:'');
  const promptError=!String(config.systemPrompt??'').trim()?'Escreva o comportamento da IA.':'';
  const contextPathPattern=/^[A-Za-z_][\w.-]{0,119}$/;
  const responseVariable=String(config.responseVariable??'').trim();
  const failReasonVariable=String(config.failReasonVariable??'').trim();
  const responseVariableError=responseVariable&&!contextPathPattern.test(responseVariable)?'Use letras, números, _, - e pontos; comece por uma letra ou _.':'';
  const failReasonVariableError=!contextPathPattern.test(failReasonVariable)?'Informe um caminho válido para registrar a falha.':'';
  function updateCondition(index:number,change:Partial<AiConditional>){patch('smartConditionals',conditions.map((item,i)=>i===index?{...item,...change}:item))}
  function addCondition(){if(conditions.length>=10)return;patch('smartConditionals',[...conditions,{id:`condition_${crypto.randomUUID().slice(0,8)}`,label:'',instruction:''}])}
  function save(){setSubmitted(true);if(promptError||responseVariableError||failReasonVariableError||conditionErrors.some(Boolean))return;onSave(name.trim()||'Bloco de IA',{...config,provider:'openai',authMode:'workspace',model:String(config.model||'gpt-5.4-mini').trim(),systemPrompt:String(config.systemPrompt).trim(),userMessage:String(config.userMessage??'{{last_message}}'),responseVariable:responseVariable||'ai.response',failReasonVariable,smartConditionals:conditions.map(item=>({...item,label:item.label.trim(),instruction:item.instruction.trim()})),contextInteractions:contextCount})}
  return <><header><span className="palette-icon ai"><Bot size={16} aria-hidden="true"/></span><div><b>Bloco de IA</b></div></header>
    <div className="inspector-form ai-editor">
      <label>Nome do bloco<input value={name} maxLength={120} onChange={event=>setName(event.target.value)}/></label>
      <div className="ai-grid-two"><label>Provedor de IA<select value="openai" disabled><option value="openai">OpenAI (GPT)</option></select></label><label>Autenticação<select value="workspace" disabled><option value="workspace">Chave segura do workspace</option></select></label></div>
      <div className={`ai-auth-card ${aiKeyConfigured?'configured':'missing'}`}><ShieldCheck size={19}/><div><b>{aiKeyConfigured?'Chave configurada e cifrada':'Chave ainda não configurada'}</b><p>{aiKeyConfigured?'O segredo é lido apenas pelo runtime e não fica salvo neste fluxo.':'Configure em Configurações → Inteligência artificial. Sem chave, o bloco seguirá pela saída de erro.'}</p></div></div>
      <label>Modelo<select value={String(config.model??'gpt-5.4-mini')} onChange={event=>patch('model',event.target.value)}><option value="gpt-5.4-mini">GPT-5.4 Mini</option><option value="gpt-5.4">GPT-5.4</option><option value="gpt-4.1-mini">GPT-4.1 Mini</option></select><small>Se o modelo não estiver disponível para a chave, a execução seguirá pela saída de erro.</small></label>
      <label>Mensagem enviada ao modelo<WhatsAppField value={String(config.userMessage??'{{last_message}}')} onChange={value=>patch('userMessage',value)} rows={5} maxLength={4000} placeholder="{{last_message}}"/><small>Use variáveis como {'{{last_message}}'} ou {'{{contact.name}}'}.</small></label>
      <label>Campo para salvar a resposta da IA<input value={String(config.responseVariable??'ai.response')} aria-invalid={Boolean(submitted&&responseVariableError)} onChange={event=>patch('responseVariable',event.target.value)} placeholder="ai.response"/>{submitted&&responseVariableError?<small className="field-error">{responseVariableError}</small>:<small>Se não preenchido, será salvo em ai.response. A resposta sempre será salva também em ai.response.</small>}</label>
      <ToggleCard title="Enviar resposta automaticamente" description="Envia a resposta gerada como mensagem para o contato." tone="success" checked={config.autoSendResponse===true} onChange={value=>patch('autoSendResponse',value)}/>
      <label>Prompt de IA / Comportamento<VariableTextarea rows={8} maxLength={12000} value={String(config.systemPrompt??'')} invalid={Boolean(submitted&&promptError)} onChange={value=>patch('systemPrompt',value)} placeholder={'Você é um assistente útil.\nSempre responda em português do Brasil.\nSeja claro e objetivo.'}/>{submitted&&promptError?<small className="field-error">{promptError}</small>:<small>Defina papel, regras, tom e limites da resposta.</small>}</label>
      <div className="ai-capabilities">
        <ToggleCard title="Entender áudio" description="Transcreve e processa mensagens de áudio." checked={config.understandAudio===true} onChange={value=>patch('understandAudio',value)}/>
        <ToggleCard title="Entender imagem" description="Permite analisar imagens recebidas." checked={config.understandImage===true} onChange={value=>patch('understandImage',value)}/>
        <ToggleCard title="Entender PDF" description="Permite analisar documentos PDF recebidos." checked={config.understandPdf===true} onChange={value=>patch('understandPdf',value)}/>
        <ToggleCard title="Identificar comprovante" description="Analisa imagem/PDF, cria a saída “Comprovante válido” no topo do bloco e preenche {{comprovante.valor}}, {{comprovante.nome_pagador}}, {{comprovante.data}} e {{comprovante.referencia}}. Um campo ilegível fica vazio, sem chute." checked={config.identifyReceipt===true} onChange={value=>patch('identifyReceipt',value)}/>
      </div>
      <section className="ai-conditionals"><div className="ai-section-head"><div><b>Condicionais inteligentes ({conditions.length}/10)</b><p>A IA classifica a resposta e segue pela primeira saída correspondente. A ordem define a prioridade.</p></div><button type="button" onClick={addCondition} disabled={conditions.length>=10}><Plus size={16}/> Adicionar condicional</button></div>
        {conditions.length===0&&<div className="ai-empty"><GitBranch size={22}/><span>Nenhuma classificação adicional. O fluxo usará a saída de sucesso.</span></div>}
        <ol>{conditions.map((item,index)=><li key={item.id}><div className="ai-condition-head"><span>{index+1}</span><b>Saída inteligente</b><button type="button" aria-label={`Remover condicional ${index+1}`} onClick={()=>patch('smartConditionals',conditions.filter((_,i)=>i!==index))}><X size={15}/></button></div><label>Nome da saída<input value={item.label} maxLength={80} aria-invalid={Boolean(submitted&&conditionErrors[index])} onChange={event=>updateCondition(index,{label:event.target.value})} placeholder="Ex.: Cliente quer comprar"/></label><label>Quando usar esta saída<textarea rows={3} maxLength={500} value={item.instruction} aria-invalid={Boolean(submitted&&conditionErrors[index])} onChange={event=>updateCondition(index,{instruction:event.target.value})} placeholder="Use quando o cliente demonstrar intenção clara de compra."/></label>{submitted&&conditionErrors[index]&&<small className="field-error">{conditionErrors[index]}</small>}</li>)}</ol>
      </section>
      <ToggleCard title={`Manter contexto da conversa (últimas ${contextCount} interações)`} description="Mantém o histórico recente para respostas mais coerentes; máximo de 20 interações." checked={contextCount>1} onChange={value=>patch('contextInteractions',value?5:1)}>{contextCount>1&&<input aria-label="Quantidade de interações" type="number" min="2" max="20" value={contextCount} onChange={event=>patch('contextInteractions',Math.min(20,Math.max(2,Number(event.target.value)||2)))}/>}</ToggleCard>
      <label>Salvar motivo da falha em<input value={String(config.failReasonVariable??'ai.fail.reason')} aria-invalid={Boolean(submitted&&failReasonVariableError)} onChange={event=>patch('failReasonVariable',event.target.value)} placeholder="ai.fail.reason"/>{submitted&&failReasonVariableError&&<small className="field-error">{failReasonVariableError}</small>}</label>
      <div className="ai-how"><Info size={18}/><div><b>Como funciona</b><p>O bloco envia a mensagem e o contexto ao modelo escolhido. A resposta é salva em uma variável e pode ser enviada automaticamente. Comprovantes e condicionais geram saídas próprias; falhas seguem pela saída de erro.</p></div></div>
      <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar bloco</button></footer>
    </div></>
}
// Mirrors packages/contracts/src/integration.ts (extractResponseField, responsePaths); duplicated so the web bundle does not pull zod in.
type IntegrationResponse={status:number;body:unknown;headers:Record<string,string>};
function extractResponseField(response:IntegrationResponse,path:string):{found:boolean;value:unknown}{const value=path.split('.').reduce<unknown>((current,part)=>current&&typeof current==='object'?(current as Record<string,unknown>)[part]:undefined,response);return {found:value!==undefined,value}}
function responsePaths(response:{status:number;body:unknown},limit=50):string[]{const paths=['status'];const walk=(value:unknown,path:string)=>{if(paths.length>=limit)return;if(value&&typeof value==='object'){for(const [key,child] of Object.entries(value))walk(child,`${path}.${key}`);return}paths.push(path)};walk(response.body,'body');return paths.slice(0,limit)}
type IntegrationTab='headers'|'body'|'mapping';
type IntegrationResponseField={path:string;variable:string};
const INTEGRATION_METHODS=['GET','POST','PUT','PATCH','DELETE'] as const;
// Um só catálogo de variáveis para todos os campos de texto dos blocos, nos grupos que o runtime
// realmente entrega (ver liveConditionContext no runtime). Comprovante entra junto com a fase de vendas.
const VARIABLE_GROUPS:Array<[string,Array<[string,string]>]>=[
  ['Contato',[['contact.name','Nome completo'],['contact.firstName','Primeiro nome'],['contact.phone','Telefone'],['contact.email','E-mail'],['contact.stage','Etapa']]],
  ['Conversa',[['last_message','Última mensagem'],['conversation.status','Status'],['conversation.queue','Fila']]],
  ['Fluxo',[['system.date','Data de hoje'],['system.time','Hora atual']]],
  // Só existem depois de um Bloco de IA com "Identificar comprovante" no caminho.
  ['Comprovante',[['comprovante.valor','Valor'],['comprovante.nome_pagador','Nome do pagador'],['comprovante.data','Data do pagamento'],['comprovante.referencia','Referência da transação']]]
];
function VariableOptions(){const variables=useGlobalVariables();return <>{VARIABLE_GROUPS.map(([group,items])=><optgroup key={group} label={group}>{items.map(([path,label])=><option key={path} value={path}>{label}</option>)}</optgroup>)}{variables.data?.length?<optgroup label="Globais">{variables.data.map(item=><option key={item.id} value={`global.${item.name}`}>{item.name}{item.sensitive?' 🔒':''}</option>)}</optgroup>:null}</>}
function VariableInput({label,value,onChange,placeholder,invalid}:{label:string;value:string;onChange:(value:string)=>void;placeholder?:string;invalid?:boolean}){
  return <div className="integration-url"><input aria-label={label} value={value} aria-invalid={invalid} onChange={event=>onChange(event.target.value)} placeholder={placeholder}/><select title="Inserir variável" aria-label={`Inserir variável em ${label}`} value="" onChange={event=>{if(event.target.value)onChange(value+`{{${event.target.value}}}`)}}><option value="">{'{ }'}</option><VariableOptions/></select></div>
}
function ManipulatorEditor({node,onSave,onCancel}:{node:FlowNode;onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const initial={...defaultConfig('manipulator'),...node.data.config};const start=splitTarget(String(initial.target??''));
  const [name,setName]=useState(node.data.name);const [scope,setScope]=useState(start.scope);const [field,setField]=useState(start.name);const [operation,setOperation]=useState(String(initial.operation||'set') as ManipulatorOperation);const [value,setValue]=useState(String(initial.value??''));const [submitted,setSubmitted]=useState(false);
  const error=manipulatorError(field,value);
  return <><header><span className="palette-icon manipulator"><SlidersHorizontal size={17} aria-hidden="true"/></span><div><b>Editar Manipulador</b></div></header>
    <div className="inspector-form">
      <label>Nome do bloco<input value={name} maxLength={120} onChange={event=>setName(event.target.value)}/></label>
      <label>Destino *<select value={scope} onChange={event=>setScope(event.target.value as 'contact'|'flow')}><optgroup label="Campos do contato"><option value="contact">Campo personalizado do contato</option></optgroup><optgroup label="Variáveis do fluxo"><option value="flow">Variável da execução</option></optgroup></select></label>
      <label>{scope==='contact'?'Nome do campo *':'Nome da variável *'}<input value={field} maxLength={60} aria-invalid={Boolean(submitted&&error)} onChange={event=>setField(event.target.value.trim())} placeholder={scope==='contact'?'Ex.: tentativas':'Ex.: contador'}/></label>
      <label>Operação<select value={operation} onChange={event=>setOperation(event.target.value as ManipulatorOperation)}>{(Object.keys(MANIPULATOR_OPERATION_LABELS) as ManipulatorOperation[]).map(key=><option key={key} value={key}>{MANIPULATOR_OPERATION_LABELS[key]}</option>)}</select></label>
      <label>Valor<VariableInput label="Valor" value={value} onChange={setValue} placeholder={operation==='set'?'Texto, número, verdadeiro/falso ou JSON':'Número'}/></label>
      {submitted&&error&&<small className="field-error">{error}</small>}
      <small className="field-help">Texto simples vira texto; números, verdadeiro/falso e JSON são interpretados (use aspas, como "5", para gravar o texto 5). Campo ausente começa em zero para Somar e Subtrair. Em caso de erro, o motivo fica em {String(initial.failureVariable||'manipulator.error')}.</small>
    </div>
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={()=>{setSubmitted(true);if(error)return;onSave(name.trim()||'Manipulador',{...initial,target:(scope==='contact'?CONTACT_FIELD_PREFIX:FLOW_PREFIX)+field,operation,value})}}>Salvar</button></footer></>
}
function PixelEditor({playbookId:_playbookId,node,onSave,onCancel}:{playbookId:string;node:FlowNode;onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const initial={...defaultConfig('pixel'),...node.data.config};const pixels=useMetaPixels();const test=useTestMetaPixel();
  const [name,setName]=useState(node.data.name);const [pixelId,setPixelId]=useState(String(initial.pixelId??''));const [eventName,setEventName]=useState(String(initial.eventName??'Purchase'));
  const [pageId,setPageId]=useState(String(initial.pageId??''));const [value,setValue]=useState(String(initial.value??''));const [currency,setCurrency]=useState(String(initial.currency??'BRL'));const [submitted,setSubmitted]=useState(false);
  const selected=pixels.data?.find(item=>item.id===pixelId);
  const pixelError=pixelId?'':'Selecione um pixel.';const valueError=eventName==='Purchase'&&!value.trim()?'Informe o valor da compra.':'';const currencyError=/^[A-Z]{3}$/.test(currency)?'':'Use 3 letras maiúsculas, como BRL.';
  function save(){setSubmitted(true);if(pixelError||valueError||currencyError)return;onSave(name.trim()||'Pixel',{...initial,pixelId,eventName,currency,...(pageId.trim()?{pageId:pageId.trim()}:{pageId:undefined}),...(value.trim()?{value:value.trim()}:{value:undefined})})}
  return <><header><span className="palette-icon pixel"><Target size={17} aria-hidden="true"/></span><div><b>Editar Pixel</b></div></header>
    <div className="inspector-form">
      <label>Nome do bloco<input value={name} maxLength={120} onChange={event=>setName(event.target.value)}/></label>
      <label>Pixel configurado *<select value={pixelId} aria-invalid={Boolean(submitted&&pixelError)} onChange={event=>{setPixelId(event.target.value);test.reset()}}><option value="">Selecione um pixel</option>{pixels.data?.map(item=><option key={item.id} value={item.id}>{item.name} ({item.pixelId})</option>)}</select>{submitted&&pixelError?<small className="field-error">{pixelError}</small>:<small>Configure seus pixels em <a className="app-link" href="/settings?tab=pixels" target="_blank" rel="noreferrer">Configurações → Pixels do Facebook</a></small>}{pixels.isError&&<small className="field-error">Não foi possível carregar os pixels.</small>}</label>
      <label>Tipo do evento<select value={eventName} onChange={event=>setEventName(event.target.value)}>{PIXEL_EVENT_OPTIONS.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      <label>Page ID <span className="optional">(opcional)</span><VariableInput label="Page ID" value={pageId} onChange={setPageId} placeholder={selected?.pageId?`Padrão do pixel: ${selected.pageId}`:'ID da página'}/><small>Se vazio, usa o Page ID padrão do pixel.</small></label>
      <label>Valor do item{eventName==='Purchase'?' *':' (opcional)'}<VariableInput label="Valor do item" value={value} onChange={setValue} placeholder="15,90" invalid={Boolean(submitted&&valueError)}/>{submitted&&valueError&&<small className="field-error">{valueError}</small>}</label>
      <label>Moeda<input value={currency} maxLength={3} aria-invalid={Boolean(submitted&&currencyError)} onChange={event=>setCurrency(event.target.value.toUpperCase())} placeholder="BRL"/>{submitted&&currencyError&&<small className="field-error">{currencyError}</small>}</label>
      <p className="field-help">Quando o contato chega ao bloco, o evento é enviado ao Facebook pela API de Conversões, ligado ao anúncio que originou a conversa. Sucesso segue pela saída de sucesso; falhas, pela saída de erro.</p>
      <p className="inline-warning"><b>Atenção:</b> só contatos que vieram de um anúncio de clique para o WhatsApp geram evento.</p>
      <div className="pixel-test"><button type="button" className="ui-btn" disabled={!selected?.testEventCode||test.isPending} onClick={()=>{if(selected)test.mutate(selected.id)}}>{test.isPending?'Enviando…':'Enviar evento de teste'}</button>
        {selected&&!selected.testEventCode&&<small className="field-help">Cadastre um código de evento de teste no pixel para habilitar o teste.</small>}
        {test.isError&&<p className="test-status bad" role="alert">{test.error instanceof Error?test.error.message:'Falha ao enviar o evento de teste.'}</p>}
        {test.data&&<p role="status" className={`test-status ${test.data.ok?'ok':'bad'}`}>{test.data.ok?`Enviado (HTTP ${test.data.status}, ${test.data.eventsReceived} evento recebido). Veja em Eventos de teste no Gerenciador de Eventos.`:`Falhou (HTTP ${test.data.status}): ${test.data.message}`}</p>}</div>
      <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar bloco</button></footer>
    </div></>
}
function WebhookEditor({playbookId,node,variablesJson,onEditTestData,onSave,onCancel}:{playbookId:string;node:FlowNode;variablesJson:string;onEditTestData:(name:string,config:Record<string,unknown>)=>void;onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const initial={...defaultConfig('webhook'),...node.data.config};const testRequest=useTestIntegration();
  const [name,setName]=useState(node.data.name);const [method,setMethod]=useState(String(initial.method??'POST'));const [url,setUrl]=useState(String(initial.url??''));
  const [headersDraft,setHeadersDraft]=useState(()=>JSON.stringify(initial.headers&&typeof initial.headers==='object'&&!Array.isArray(initial.headers)?initial.headers:{},null,2));
  const [body,setBody]=useState(String(initial.body??''));const [responseVariable,setResponseVariable]=useState(String(initial.responseVariable??'integration.response'));
  const [fields,setFields]=useState<IntegrationResponseField[]>(()=>Array.isArray(initial.responseFields)?initial.responseFields.flatMap(item=>item&&typeof item==='object'&&!Array.isArray(item)&&typeof (item as {path?:unknown}).path==='string'&&typeof (item as {variable?:unknown}).variable==='string'?[item as IntegrationResponseField]:[]):[]);
  const [tab,setTab]=useState<IntegrationTab>('headers');const [submitted,setSubmitted]=useState(false);const [localError,setLocalError]=useState('');
  const urlError=!/^https:\/\/\S+$/i.test(url.trim())?'Informe uma URL HTTPS válida.':'';
  function parsedHeaders(){try{const parsed:unknown=JSON.parse(headersDraft||'{}');if(!parsed||Array.isArray(parsed)||typeof parsed!=='object'||Object.values(parsed).some(value=>typeof value!=='string'))throw new Error();return parsed as Record<string,string>}catch{return null}}
  const headersError=parsedHeaders()?'':'Use um objeto JSON com valores em texto.';
  const fieldsError=fields.findIndex(field=>!field.path.trim()||!/^[A-Za-z_][\w.-]*$/.test(field.variable.trim()));
  const variableError=responseVariable.trim()&&!/^[A-Za-z_][\w.-]*$/.test(responseVariable.trim())?'Use letras, números, _, - e pontos, começando por letra.':'';
  function configValue(){const headers=parsedHeaders();if(!headers)return null;return {url:url.trim(),method,headers,...(!['GET','HEAD'].includes(method)&&body?{body}:{}),...(responseVariable.trim()?{responseVariable:responseVariable.trim()}:{}),responseFields:fields.map(field=>({path:field.path.trim(),variable:field.variable.trim()}))}}
  function validate(){setSubmitted(true);setLocalError('');if(urlError||headersError||fieldsError>=0||variableError){if(headersError)setTab('headers');else if(fieldsError>=0)setTab('mapping');return false}return true}
  function save(){if(!validate())return;const config=configValue();if(config)onSave(name.trim()||'Integração',config)}
  function editTestData(){if(!validate())return;const config=configValue();if(config)onEditTestData(name.trim()||'Integração',config)}
  async function test(){if(!validate())return;let variables:Record<string,unknown>={};try{const value:unknown=JSON.parse(variablesJson||'{}');if(!value||Array.isArray(value)||typeof value!=='object')throw new Error();variables=value as Record<string,unknown>}catch{setLocalError('Os dados de simulação do fluxo precisam ser um objeto JSON válido para testar variáveis.');return}const config=configValue();if(!config)return;try{await testRequest.mutateAsync({id:playbookId,config:{url:config.url,method:config.method,headers:config.headers,...('body'in config?{body:String(config.body)}:{})},variables})}catch(error){setLocalError(errorMessage(error))}}
  const result=testRequest.data;const paths=useMemo(()=>result?responsePaths(result):[],[result]);
  const updateField=(index:number,patch:Partial<IntegrationResponseField>)=>setFields(current=>current.map((field,i)=>i===index?{...field,...patch}:field));
  return <><header><span className="palette-icon webhook"><Globe2 size={17} aria-hidden="true"/></span><div><b>Editar Integração</b></div></header>
    <div className="inspector-form integration-editor">
      <label>Nome do bloco<input value={name} maxLength={120} onChange={event=>setName(event.target.value)}/></label>
      <section className="integration-basics"><div className="integration-grid"><label>Tipo de requisição<select value={method} onChange={event=>setMethod(event.target.value)}>{INTEGRATION_METHODS.map(item=><option value={item} key={item}>{item}</option>)}</select></label><label>Tempo limite<input value="30 segundos" disabled/></label></div>
        <label>URL da requisição *<div className="integration-url"><input type="url" value={url} aria-invalid={Boolean(submitted&&urlError)} onChange={event=>setUrl(event.target.value)} placeholder="https://api.exemplo.com/recurso"/><select title="Inserir variável" aria-label="Inserir variável na URL" value="" onChange={event=>{if(event.target.value)setUrl(current=>current+`{{${event.target.value}}}`)}}><option value="">{'{ }'}</option><VariableOptions/></select></div>{submitted&&urlError?<small className="field-error">{urlError}</small>:<small>Use variáveis como {'{{contact.name}}'}, {'{{contact.phone}}'} ou {'{{contact.email}}'}.</small>}</label>
      </section>
      <section className="integration-panel"><nav className="integration-tabs" aria-label="Configuração da integração">{([['headers','Header da requisição'],['body','Corpo da requisição'],['mapping','Mapear resposta']] as Array<[IntegrationTab,string]>).map(([id,label])=><button type="button" className={tab===id?'active':''} onClick={()=>setTab(id)} key={id}>{label}{id==='mapping'&&fields.length>0?<span>{fields.length}</span>:null}</button>)}</nav>
        <div className="integration-tab-body">
          {tab==='headers'&&<><div className="integration-tab-title"><div><b>Dados do header</b><p>Informe um objeto JSON. Variáveis são substituídas durante a execução.</p></div><button type="button" className="integration-test" onClick={test} disabled={testRequest.isPending}><Play size={15}/>{testRequest.isPending?'Testando…':'Testar requisição'}</button></div><label className="code-editor"><VariableTextarea rows={9} spellCheck={false} value={headersDraft} invalid={Boolean(submitted&&headersError)} onChange={setHeadersDraft}/><Code size={16}/></label>{submitted&&headersError&&<small className="field-error">{headersError}</small>}</>}
          {tab==='body'&&<><div className="integration-tab-title"><div><b>Corpo da requisição</b><p>{['GET','HEAD'].includes(method)?`${method} não envia corpo.`:'JSON ou texto com variáveis do fluxo.'}</p></div><button type="button" className="integration-test" onClick={test} disabled={testRequest.isPending}><Play size={15}/>{testRequest.isPending?'Testando…':'Testar requisição'}</button></div><label className="code-editor"><VariableTextarea rows={10} spellCheck={false} disabled={['GET','HEAD'].includes(method)} value={body} onChange={setBody} placeholder={'{"telefone":"{{contact.phone}}"}'}/><Code size={16}/></label></>}
          {tab==='mapping'&&<><div className="integration-tab-title"><div><b>Mapear resposta</b><p>Salve a resposta completa e campos específicos em variáveis do fluxo.</p></div><button type="button" className="integration-test" onClick={test} disabled={testRequest.isPending}><Play size={15}/>{testRequest.isPending?'Testando…':'Testar requisição'}</button></div>
            <div className="integration-status"><span>Status</span><i className={result?(result.status>=200&&result.status<300?'ok':'bad'):''} aria-hidden="true"/><b>{result?`HTTP ${result.status}`:'—'}</b><button type="button" className="link-button" title="Salva a integração e abre os dados de teste do fluxo" onClick={editTestData}>Editar dados de teste</button></div>
            {result?<pre className="integration-preview">{JSON.stringify(result.body,null,2)}</pre>:<p className="integration-empty">Execute um teste para ver a resposta da requisição</p>}
            <label>Salvar resposta completa em<input value={responseVariable} aria-invalid={Boolean(submitted&&variableError)} onChange={event=>setResponseVariable(event.target.value)} placeholder="integration.response"/>{submitted&&variableError&&<small className="field-error">{variableError}</small>}</label>
            <datalist id="integration-paths">{paths.map(item=><option value={item} key={item}/>)}</datalist>
            <div className="integration-mappings"><div className="integration-mapping-head"><b>Campos ({fields.length}/20)</b><button type="button" disabled={fields.length>=20} onClick={()=>setFields(current=>[...current,{path:'',variable:''}])}><Plus size={15}/> Adicionar campo</button></div>{fields.length===0&&<p className="integration-empty">Nenhum campo específico. A resposta completa ainda pode ser salva acima.</p>}{fields.map((field,index)=>{const extracted=result&&field.path.trim()?extractResponseField(result,field.path.trim()):null;return <div className="integration-mapping-field" key={index}><div className="integration-mapping-row"><input aria-label={`Nome do campo ${index+1}`} value={field.variable} aria-invalid={Boolean(submitted&&index===fieldsError)} onChange={event=>updateField(index,{variable:event.target.value})} placeholder="Nome do campo (ex.: pagamento.aprovado)"/><input aria-label={`Caminho (path) ${index+1}`} list="integration-paths" value={field.path} onChange={event=>updateField(index,{path:event.target.value})} placeholder="Caminho (path), ex.: body.accepted"/><button type="button" aria-label={`Remover campo ${index+1}`} onClick={()=>setFields(current=>current.filter((_,i)=>i!==index))}><Trash2 size={15}/></button></div>{extracted&&(extracted.found?<small className="integration-extracted">→ {JSON.stringify(extracted.value)}</small>:<small className="field-error">não encontrado</small>)}</div>})}</div></>}
        </div>
      </section>
      {(localError||testRequest.isError)&&<div className="integration-result error"><b>Falha no teste</b><p>{localError||errorMessage(testRequest.error)}</p></div>}
      {result&&<div className={`integration-result ${result.ok?'success':'error'}`}><div><b>{result.ok?'Requisição concluída':'A API respondeu com erro'}</b><span>HTTP {result.status} · {result.durationMs} ms</span></div><pre>{JSON.stringify(result.body,null,2)}</pre></div>}
      <div className="integration-note"><Info size={17}/><p>Respostas HTTP 2xx seguem pela saída <b>sucesso</b>. Redirecionamentos (3xx), erros HTTP, falhas de rede e timeout (30 s) seguem pela saída <b>erro</b>.</p></div>
      <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar integração</button></footer>
    </div></>
}
const HTTPS_URL=/^https:\/\/\S+\.\S+/;
const INTERNAL_ASSET_URL=/^nexo-asset:\/\/[a-z0-9]{20,32}$/i;
const validMediaUrl=(value:string)=>HTTPS_URL.test(value)||INTERNAL_ASSET_URL.test(value);
// Mirrors isWebp in packages/domain (RIFF....WEBP); the runtime re-checks the stored bytes before sending.
async function looksLikeWebp(file:File){const b=new Uint8Array(await file.slice(0,12).arrayBuffer());const tag=(from:number)=>String.fromCharCode(...b.subarray(from,from+4));return b.length===12&&tag(0)==='RIFF'&&tag(8)==='WEBP'}
function MediaUploadField({label,value,accept,webpOnly,onChange,onFileName}:{label:string;value:string;accept?:string;webpOnly?:boolean;onChange:(value:string)=>void;onFileName?:(name:string)=>void}){
  const [uploading,setUploading]=useState(false);const [error,setError]=useState('');const internal=INTERNAL_ASSET_URL.test(value);
  async function select(file:File|undefined){
    if(!file)return;setError('');
    if(file.size>10*1024*1024){setError('O arquivo deve ter no máximo 10 MB.');return}
    if(webpOnly&&!await looksLikeWebp(file)){setError('O sticker precisa ser um arquivo WebP.');return}
    setUploading(true);
    try{const asset=await uploadPlaybookAsset(file);onChange(asset.url);onFileName?.(asset.fileName)}catch(caught){setError(errorMessage(caught))}finally{setUploading(false)}
  }
  return <div className="media-upload-field">
    <span className="media-upload-label">{label}</span>
    <label className={`media-upload-button ${uploading?'busy':''}`}><input type="file" accept={accept} disabled={uploading} onChange={event=>{void select(event.target.files?.[0]);event.target.value=''}}/>{uploading?<LoaderCircle size={18} className="spin"/>:<UploadCloud size={18}/>}<b>{uploading?'Enviando…':internal?'Trocar arquivo':'Fazer upload'}</b><small>Máximo 10 MB</small></label>
    {internal&&<div className="media-upload-current"><CircleCheck size={16}/><span>Arquivo armazenado com segurança</span><button type="button" aria-label={`Remover ${label}`} onClick={()=>onChange('')}><X size={15}/></button></div>}
    <label className="media-url-fallback"><span>ou use uma URL HTTPS</span><input type="url" inputMode="url" value={internal?'':value} onChange={event=>onChange(event.target.value)} placeholder="https://cdn.exemplo.com/arquivo"/></label>
    {error&&<small className="field-error">{error}</small>}
  </div>
}
function MessageEditor({node,tags,onSave,onCancel}:{node:FlowNode;tags:ContactMeta['tags'];onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const keyRef=useRef(0);const nextKey=()=>(keyRef.current+=1);
  const [name,setName]=useState(node.data.name);
  const [rows,setRows]=useState(()=>messageItemsOf(node.data.config).map(item=>({key:nextKey(),item})));
  const [submitted,setSubmitted]=useState(false);
  const full=rows.length>=MESSAGE_MAX_ITEMS;
  const add=(item:MessageItem)=>setRows(current=>current.length>=MESSAGE_MAX_ITEMS?current:[...current,{key:nextKey(),item}]);
  const patch=(index:number,change:Partial<MessageItem>)=>setRows(current=>current.map((row,i)=>i===index?{...row,item:{...row.item,...change} as MessageItem}:row));
  function move(index:number,delta:number){setRows(current=>{const to=index+delta;if(to<0||to>=current.length)return current;const next=[...current];[next[index],next[to]]=[next[to]!,next[index]!];return next})}
  const itemError=(item:MessageItem):string=>{
    if(item.type==='text')return !item.text.trim()?'Escreva o texto.':item.text.length>4096?'Use até 4096 caracteres.':!Number.isInteger(item.typingSeconds)||item.typingSeconds<0||item.typingSeconds>MESSAGE_MAX_TYPING_SECONDS||(item.typingSeconds>0&&item.typingSeconds<MESSAGE_MIN_TYPING_SECONDS)?`Digitando: desligado ou de ${MESSAGE_MIN_TYPING_SECONDS} a ${MESSAGE_MAX_TYPING_SECONDS} segundos.`:'';
    if(item.type==='contact')return !item.name.trim()?'Informe o nome do contato.':item.name.length>200?'O nome aceita até 200 caracteres.':!item.phone.trim()?'Informe o telefone do contato.':item.phone.length>64?'O telefone aceita até 64 caracteres.':'';
    if(item.type==='pause')return ![item.minSeconds,item.maxSeconds].every(n=>Number.isInteger(n)&&n>=0&&n<=MESSAGE_MAX_PAUSE_SECONDS)?`Use de 0 a ${MESSAGE_MAX_PAUSE_SECONDS} segundos.`:item.minSeconds>item.maxSeconds?'O mínimo não pode passar do máximo.':'';
    if(!validMediaUrl(item.url.trim()))return 'Faça upload de um arquivo ou informe uma URL HTTPS válida.';
    if(item.type==='sticker')return '';
    if(item.type==='file'&&!item.fileName.trim())return 'Informe o nome do arquivo.';
    if(item.type==='media'&&(!Number.isInteger(item.typingSeconds)||item.typingSeconds<0||item.typingSeconds>MEDIA_MAX_TYPING_SECONDS))return `Use de 0 a ${MEDIA_MAX_TYPING_SECONDS} segundos para a presença.`;
    return (item.caption??'').length>1024?'A legenda aceita até 1024 caracteres.':'';
  };
  const hasErrors=!rows.length||rows.length>MESSAGE_MAX_ITEMS||rows.some(row=>itemError(row.item));
  const show=(message:string)=>submitted&&message?<small className="field-error">{message}</small>:null;
  function save(){
    setSubmitted(true);if(hasErrors)return;
    const items=rows.map(({item})=>{
      // Uma etiqueta apagada no workspace não pode continuar presa ao item: a mensagem nunca seria apagada.
      if(item.type==='text'){const keeps=item.deleteOnTagId&&tags.some(tag=>tag.id===item.deleteOnTagId);return {...item,text:item.text.trim(),...(keeps?{}:{deleteOnTagId:undefined})}}
      if(item.type==='pause')return item;
      if(item.type==='contact')return {type:'contact',name:item.name.trim(),phone:item.phone.trim()};
      if(item.type==='sticker')return {type:'sticker',url:item.url.trim()};
      const caption=item.caption?.trim();const url=item.url.trim();
      if(item.type==='file')return {type:'file',url,fileName:item.fileName.trim(),...(caption?{caption}:{})};
      const audio=item.mediaType==='audio';
      return {type:'media',mediaType:item.mediaType,url,...(!audio&&caption?{caption}:{}),...(audio&&item.ptt?{ptt:true}:{}),typingSeconds:item.typingSeconds,forwarded:item.forwarded};
    });
    const {text:_text,...rest}=node.data.config;
    onSave(name.trim()||kindMeta.message.label,{...rest,items});
  }
  const addLabel=(label:string,item:MessageItem)=><button type="button" className="menu-add" onClick={()=>add(item)} disabled={full} title={full?`Limite de ${MESSAGE_MAX_ITEMS} conteúdos`:undefined}><Plus size={16} aria-hidden="true"/> {label}</button>;
  return <><header><span className="palette-icon message"><MessageSquare size={16} aria-hidden="true"/></span><div><b>Mensagem</b></div></header>
  <div className="inspector-form menu-editor message-editor">
    <label>Nome do bloco<input value={name} onChange={event=>setName(event.target.value)} maxLength={120}/></label>
    <div className="menu-options-head"><b>Conteúdos ({rows.length}/{MESSAGE_MAX_ITEMS})</b></div>
    <div className="message-add">{addLabel('Texto',{type:'text',text:'',typingSeconds:0})}{addLabel('Arquivo',{type:'file',url:'',fileName:''})}{addLabel('Mídia',{type:'media',mediaType:'image',url:'',typingSeconds:0,forwarded:false})}{addLabel('Contato',{type:'contact',name:'',phone:''})}{addLabel('Sticker',{type:'sticker',url:''})}{addLabel('Pausa',{type:'pause',minSeconds:1,maxSeconds:3})}</div>
    {rows.length===0&&<div className={`menu-options-empty ${submitted?'invalid':''}`}><MessageSquare size={26} aria-hidden="true"/><p>Adicione ao menos um conteúdo.</p></div>}
    <ol className="message-items">{rows.map(({key,item},index)=><li key={key}>
      <div className="message-item-head"><b>{index+1}. {item.type==='text'?'Texto':item.type==='file'?'Arquivo':item.type==='media'?'Mídia':item.type==='contact'?'Contato':item.type==='sticker'?'Sticker':'Pausa'}</b>
        <span><button type="button" aria-label={`Mover conteúdo ${index+1} para cima`} title="Subir" disabled={index===0} onClick={()=>move(index,-1)}><ChevronUp size={16}/></button><button type="button" aria-label={`Mover conteúdo ${index+1} para baixo`} title="Descer" disabled={index===rows.length-1} onClick={()=>move(index,1)}><ChevronDown size={16}/></button><button type="button" aria-label={`Remover conteúdo ${index+1}`} title="Remover" onClick={()=>setRows(current=>current.filter((_,i)=>i!==index))}><X size={16}/></button></span></div>
      {item.type==='text'&&<><WhatsAppField value={item.text} onChange={text=>patch(index,{text})} maxLength={4096} placeholder="Use {{variavel}} para personalizar." invalid={Boolean(submitted&&itemError(item))}/>
        <label>Digitando: {item.typingSeconds>0?`${item.typingSeconds} s`:'Desligado'}<input type="range" min="0" max={MESSAGE_MAX_TYPING_SECONDS} step="1" value={item.typingSeconds} onChange={event=>{const value=Number(event.target.value);patch(index,{typingSeconds:value>0&&value<MESSAGE_MIN_TYPING_SECONDS?(value>item.typingSeconds?MESSAGE_MIN_TYPING_SECONDS:0):value})}}/></label>
        {tags.length?<><ToggleCard title="Apagar ao aplicar etiqueta" description="Quando a etiqueta escolhida for aplicada ao contato, esta mensagem é apagada para todos. Remover a etiqueta depois não a traz de volta." checked={Boolean(item.deleteOnTagId)} onChange={checked=>patch(index,{deleteOnTagId:checked?tags[0]!.id:undefined})}/>
        {item.deleteOnTagId&&<label>Etiqueta que apaga<select value={item.deleteOnTagId} onChange={event=>patch(index,{deleteOnTagId:event.target.value})}>{tags.map(tag=><option key={tag.id} value={tag.id}>{tag.name}</option>)}</select></label>}</>:<p className="field-help">Cadastre uma etiqueta no workspace para poder apagar esta mensagem ao aplicá-la.</p>}</>}
      {item.type==='contact'&&<><label>Nome<input value={item.name} maxLength={200} onChange={event=>patch(index,{name:event.target.value})} placeholder="Nome ou {{variavel}}"/></label><label>Telefone<input value={item.phone} maxLength={64} onChange={event=>patch(index,{phone:event.target.value})} placeholder="(11) 98765-4321 ou {{telefone}}"/></label></>}
      {item.type==='sticker'&&<MediaUploadField label="Sticker (WebP)" value={item.url} accept="image/webp" webpOnly onChange={url=>patch(index,{url})}/>}
      {item.type==='file'&&<><MediaUploadField label="Arquivo" value={item.url} onChange={url=>patch(index,{url})} onFileName={fileName=>patch(index,{fileName})}/><label>Nome do arquivo<input value={item.fileName} maxLength={255} onChange={event=>patch(index,{fileName:event.target.value})} placeholder="contrato.pdf"/></label><label>Legenda <span className="optional">(opcional)</span><WhatsAppField rows={3} value={item.caption??''} maxLength={1024} onChange={caption=>patch(index,{caption})} placeholder="Use {{variavel}} para personalizar."/></label></>}
      {item.type==='media'&&<><label>Tipo<select value={item.mediaType} onChange={event=>patch(index,{mediaType:event.target.value as 'image'|'video'|'audio'})}>{(Object.keys(MEDIA_LABELS) as Array<keyof typeof MEDIA_LABELS>).map(type=><option key={type} value={type}>{MEDIA_LABELS[type]}</option>)}</select></label><MediaUploadField label={MEDIA_LABELS[item.mediaType]} value={item.url} accept={item.mediaType==='image'?'image/jpeg,image/png,image/webp':item.mediaType==='video'?'video/*':'audio/*'} onChange={url=>patch(index,{url})}/>
        {item.mediaType!=='audio'&&<label>Legenda <span className="optional">(opcional)</span><WhatsAppField rows={3} value={item.caption??''} maxLength={1024} onChange={caption=>patch(index,{caption})} placeholder="Use {{variavel}} para personalizar."/></label>}
        {item.mediaType==='audio'&&<label className="check-field"><input type="checkbox" checked={item.ptt===true} onChange={event=>patch(index,{ptt:event.target.checked})}/> Enviar como mensagem de voz</label>}
        <label>{item.mediaType==='audio'?'Gravando áudio por':'Digitando por'} (segundos)<input type="number" min="0" max={MEDIA_MAX_TYPING_SECONDS} step="1" value={item.typingSeconds} onChange={event=>patch(index,{typingSeconds:Number(event.target.value)})}/></label>
        <label className="check-field"><input type="checkbox" checked={item.forwarded} onChange={event=>patch(index,{forwarded:event.target.checked})}/> Mostrar como encaminhada no WhatsApp</label></>}
      {item.type==='pause'&&<div className="duration-fields"><label>Entre (s)<input type="number" min="0" max={MESSAGE_MAX_PAUSE_SECONDS} step="1" value={item.minSeconds} onChange={event=>patch(index,{minSeconds:Number(event.target.value)})}/></label><label>e (s)<input type="number" min="0" max={MESSAGE_MAX_PAUSE_SECONDS} step="1" value={item.maxSeconds} onChange={event=>patch(index,{maxSeconds:Number(event.target.value)})}/></label></div>}
      {show(itemError(item))}
    </li>)}</ol>
    {show(!rows.length?'Adicione ao menos um conteúdo.':'')}
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar</button></footer>
  </div></>
}
function MenuEditor({node,onSave,onCancel}:{node:FlowNode;onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const initial=node.data.config;
  const initialTimeout=Number(initial.timeoutSeconds??0);
  const initialUnit:TimeoutUnit=initialTimeout>0&&initialTimeout%86400!==0?(initialTimeout%3600===0?'hours':'minutes'):'days';
  const [name,setName]=useState(node.data.name);
  const [mode,setMode]=useState<MenuMode>(initial.mode==='buttons'?'buttons':'list');
  const [text,setText]=useState(String(initial.text??''));
  const [buttonText,setButtonText]=useState(String(initial.buttonText??''));
  const [timeoutValue,setTimeoutValue]=useState(initialTimeout/TIMEOUT_UNITS[initialUnit]);
  const [timeoutUnit,setTimeoutUnit]=useState<TimeoutUnit>(initialUnit);
  const [options,setOptions]=useState<MenuOption[]>(()=>menuOptionsOf(initial));
  const [saveAs,setSaveAs]=useState(String(initial.saveAs??''));
  const [footer,setFooter]=useState(String(initial.footer??''));
  const [imageEnabled,setImageEnabled]=useState(Boolean(initial.imageUrl));
  const [imageUrl,setImageUrl]=useState(String(initial.imageUrl??''));
  const [submitted,setSubmitted]=useState(false);
  const limit=MENU_LIMIT[mode];const labelMax=mode==='buttons'?20:24;const isButtons=mode==='buttons';
  const copy=isButtons?{heading:'Opções de Botões',add:'Adicionar Botão',empty:'Nenhum botão adicionado. Clique em “Adicionar Botão” para começar.',item:'botão'}:{heading:'Opções do Menu',add:'Adicionar Opção',empty:'Nenhuma opção adicionada. Clique em “Adicionar Opção” para começar.',item:'opção'};
  const timeoutSeconds=Math.max(0,Math.round(timeoutValue||0))*TIMEOUT_UNITS[timeoutUnit];

  const labels=options.map(option=>option.label.trim());
  const errors={
    text:!text.trim()?'Escreva a mensagem do menu.':text.length>1024?'Use até 1024 caracteres.':'',
    buttonText:mode==='list'&&!buttonText.trim()?'Informe o texto do botão que abre a lista.':'',
    image:isButtons&&imageEnabled?(!validMediaUrl(imageUrl.trim())?'Faça upload ou informe uma URL HTTPS válida para a imagem.':''):'',
    timeout:timeoutSeconds>MENU_MAX_TIMEOUT_SECONDS?'O limite é 31 dias no total.':'',
    options:!options.length?'Adicione ao menos uma opção.':options.length>limit?(mode==='buttons'?'Botões aceitam até 3 opções. Remova opções ou use Lista.':'A lista aceita até 10 opções.'):'',
    option:(index:number)=>!labels[index]?'Dê um texto para a opção.':labels[index]!.length>labelMax?`Até ${labelMax} caracteres.`:labels.indexOf(labels[index]!)!==index?'Já existe uma opção com este texto.':'',
    saveAs:saveAs.trim()&&!/^[A-Za-z_][\w.]*$/.test(saveAs.trim())?'Use letras, números, _ e pontos, começando por letra.':''
  };
  const hasErrors=Boolean(errors.text||errors.buttonText||errors.image||errors.timeout||errors.options||errors.saveAs||options.some((_,index)=>errors.option(index)));
  const show=(message:string)=>submitted&&message?<small className="field-error">{message}</small>:null;

  function addOption(){
    // Ids stay stable once created: exits on the canvas are keyed by them.
    const used=new Set(options.map(option=>option.id));let n=options.length+1;while(used.has(`option_${n}`))n+=1;
    setOptions([...options,{id:`option_${n}`,label:''}]);
  }
  const updateOption=(index:number,patch:Partial<MenuOption>)=>setOptions(options.map((option,itemIndex)=>itemIndex===index?{...option,...patch}:option));
  function save(){
    setSubmitted(true);if(hasErrors)return;
    const {buttonText:_buttonText,saveAs:_saveAs,footer:_footer,imageUrl:_imageUrl,...rest}=initial;
    onSave(name.trim()||kindMeta.buttons.label,{
      ...rest,mode,text,timeoutSeconds,
      ...(mode==='list'?{buttonText:buttonText.trim()}:{}),
      ...(isButtons&&footer.trim()?{footer:footer.trim()}:{}),
      ...(isButtons&&imageEnabled&&imageUrl.trim()?{imageUrl:imageUrl.trim()}:{}),
      ...(saveAs.trim()?{saveAs:saveAs.trim()}:{}),
      buttons:options.map(option=>({id:option.id,label:option.label.trim(),...(mode==='list'&&option.description?.trim()?{description:option.description.trim()}:{})}))
    });
  }

  return <><header><span className="palette-icon buttons"><List size={16} aria-hidden="true"/></span><div><b>Menu</b></div></header>
  <div className="inspector-form menu-editor">
    <div className="menu-mode" role="radiogroup" aria-label="Formato do menu">
      <button type="button" role="radio" aria-checked={mode==='list'} className={mode==='list'?'active':''} onClick={()=>setMode('list')}><List size={15} aria-hidden="true"/> Lista</button>
      <button type="button" role="radio" aria-checked={mode==='buttons'} className={mode==='buttons'?'active':''} onClick={()=>setMode('buttons')}><Square size={15} aria-hidden="true"/> Botões</button>
    </div>
    {isButtons&&<div className={`menu-image ${imageEnabled?'open':''}`}>
      <label className="menu-image-toggle"><input type="checkbox" checked={imageEnabled} onChange={event=>setImageEnabled(event.target.checked)}/> Imagem <span>(opcional)</span></label>
      {imageEnabled&&<div className="menu-image-body">
        <MediaUploadField label="Imagem do menu" value={imageUrl} accept="image/jpeg,image/png,image/webp" onChange={setImageUrl}/>{show(errors.image)}
        {/^https:\/\/\S+\.\S+/.test(imageUrl.trim())&&<img src={imageUrl.trim()} alt="Prévia da imagem do menu" loading="lazy"/>}
      </div>}
    </div>}
    <label>Nome do bloco<input value={name} onChange={event=>setName(event.target.value)} maxLength={120}/></label>
    <label htmlFor="menu-text">Mensagem *</label>
    <WhatsAppField id="menu-text" value={text} onChange={setText} maxLength={1024} placeholder={isButtons?"Ex: É isso que você quer?":"Ex: Selecione a melhor opção:"} invalid={Boolean(submitted&&errors.text)}/>
    {show(errors.text)}
    {isButtons&&<label>Rodapé <span className="optional">(opcional)</span><VariableInput label="Rodapé" value={footer} onChange={setFooter} placeholder="Ex: Mensagem com Botão"/></label>}
    {mode==='list'&&<label>Texto do Botão *<VariableInput label="Texto do botão" value={buttonText} onChange={setButtonText} placeholder="Ex: Abrir lista de opções" invalid={Boolean(submitted&&errors.buttonText)}/>{show(errors.buttonText)}</label>}
    <fieldset className="menu-timeout">
      <legend>Tempo de expiração do menu (saída por inatividade)</legend>
      <p className="field-help">Se 0, o padrão é 2 dias. Se definir um tempo, a saída por inatividade será exibida no fluxo. Limite máximo: 31 dias no total.</p>
      <div className="duration-fields">
        <input type="number" min="0" step="1" inputMode="numeric" aria-label="Tempo de expiração" value={timeoutValue} onChange={event=>setTimeoutValue(Math.max(0,Number(event.target.value)))}/>
        <select aria-label="Unidade de tempo" value={timeoutUnit} onChange={event=>setTimeoutUnit(event.target.value as TimeoutUnit)}><option value="minutes">Minutos</option><option value="hours">Horas</option><option value="days">Dias</option></select>
      </div>
      {show(errors.timeout)}
    </fieldset>
    <div className="menu-options-head"><b>{copy.heading}</b><button type="button" className="menu-add" onClick={addOption} disabled={options.length>=limit} title={options.length>=limit?`Limite de ${limit} opções no formato ${mode==='list'?'lista':'botões'}`:undefined}><Plus size={16} aria-hidden="true"/> {copy.add}</button></div>
    {options.length===0
      ? <div className={`menu-options-empty ${submitted&&errors.options?'invalid':''}`}><List size={26} aria-hidden="true"/><p>{copy.empty}</p></div>
      : <ol className="menu-options">{options.map((option,index)=><li key={option.id}>
          <span className="menu-option-index" aria-hidden="true">{index+1}</span>
          <div>
            <VariableInput label={`Texto do ${copy.item} ${index+1}`} value={option.label} onChange={label=>updateOption(index,{label})} placeholder={isButtons?`Botão ${index+1}`:`Opção ${index+1}`} invalid={Boolean(submitted&&errors.option(index))}/>
            {mode==='list'&&<VariableInput label={`Descrição da opção ${index+1}`} value={option.description??''} onChange={description=>updateOption(index,{description})} placeholder="Descrição (opcional)"/>}
            {show(errors.option(index))}
          </div>
          <button type="button" className="menu-option-remove" aria-label={`Remover opção ${index+1}`} title="Remover opção" onClick={()=>setOptions(options.filter((_,itemIndex)=>itemIndex!==index))}><X size={16}/></button>
        </li>)}</ol>}
    {show(errors.options)}
    <label>Campo para salvar a resposta do usuário<input value={saveAs} onChange={event=>setSaveAs(event.target.value)} placeholder="Ex.: escolha_menu" maxLength={120} aria-invalid={Boolean(submitted&&errors.saveAs)}/><small>Deixe em branco para não salvar a resposta.</small>{show(errors.saveAs)}</label>
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar</button></footer>
  </div></>
}
type ConditionMember={id:string;name:string};
function ConditionValue({rule,tags,members,boards,pathInvalid,onChange}:{rule:ConditionRule;pathInvalid:boolean;tags:ContactMeta['tags'];members:ConditionMember[];boards:KanbanBoard[];onChange:(patch:Partial<ConditionRule>)=>void}){
  const item=itemForRule(rule);const kind=valueKind(item,rule.operator);
  const [draft,setDraft]=useState(String(rule.value??''));useEffect(()=>{setDraft(d=>coerceRuleValue(rule.operator,d)===rule.value?d:String(rule.value??''))},[rule.value,rule.operator]);
  const list=Array.isArray(rule.value)?rule.value as unknown[]:[];
  const toggle=(value:unknown)=>onChange({value:list.includes(value)?list.filter(entry=>entry!==value):[...list,value]});
  const pair=Array.isArray(rule.value)?rule.value as string[]:['',''];
  const setPair=(index:0|1,value:string)=>onChange({value:index===0?[value,pair[1]??'']:[pair[0]??'',value]});
  return <>
    {item.key==='custom'&&<label>Chave do campo<input value={rule.field.slice(CUSTOM_FIELD_PREFIX.length)} onChange={event=>onChange({field:CUSTOM_FIELD_PREFIX+event.target.value.trim()})} placeholder="Ex.: plano" aria-invalid={pathInvalid}/></label>}
    {item.key==='variable'&&<label>Caminho da variável<input value={rule.field} onChange={event=>onChange({field:event.target.value.trim()})} placeholder="Ex.: menu.choice" aria-invalid={pathInvalid}/></label>}
    {kind==='tags'&&(tags.length?<div className="condition-checks">{tags.map(tag=><label key={tag.id} className="check-field"><input type="checkbox" checked={list.includes(tag.id)} onChange={()=>toggle(tag.id)}/><i style={{background:tag.color}}/>{tag.name}</label>)}</div>:<p className="field-help">Nenhuma etiqueta cadastrada ainda.</p>)}
    {kind==='members'&&(members.length?<div className="condition-checks">{members.map(member=><label key={member.id} className="check-field"><input type="checkbox" checked={list.includes(member.id)} onChange={()=>toggle(member.id)}/>{member.name}</label>)}</div>:<p className="field-help">Nenhum membro no workspace.</p>)}
    {kind==='kanbanColumns'&&<><label>Quadro<select value={rule.field.split('.')[1]??''} onChange={event=>onChange({field:event.target.value?`kanban.${event.target.value}.columnId`:'kanban.',value:[]})}><option value="">Selecione…</option>{boards.map(board=><option value={board.id} key={board.id}>{board.name}</option>)}</select></label>{(()=>{const board=boards.find(item=>item.id===rule.field.split('.')[1]);return board?<div className="condition-checks">{board.columns.map(column=><label key={column.id} className="check-field"><input type="checkbox" checked={list.includes(column.id)} onChange={()=>toggle(column.id)}/><i style={{background:column.color}}/>{column.name}</label>)}</div>:null})()}</>}
    {kind==='weekdays'&&<div className="condition-weekdays" role="group" aria-label="Dias da semana">{WEEKDAY_LABELS.map((label,day)=><button type="button" key={label} aria-pressed={list.includes(day)} className={list.includes(day)?'active':''} onClick={()=>toggle(day)}>{label}</button>)}</div>}
    {kind==='timeRange'&&<><div className="duration-fields"><label>De<input type="time" value={pair[0]??''} onChange={event=>setPair(0,event.target.value)}/></label><label>Até<input type="time" value={pair[1]??''} onChange={event=>setPair(1,event.target.value)}/></label></div><p className="field-help">Se o início for depois do fim, vale a virada da noite (ex.: 22:00 até 06:00). Usa o fuso do workspace.</p></>}
    {kind==='date'&&<label>Data<input type="date" value={typeof rule.value==='string'?rule.value:''} onChange={event=>onChange({value:event.target.value})}/></label>}
    {kind==='dateRange'&&<div className="duration-fields"><label>De<input type="date" value={pair[0]??''} onChange={event=>setPair(0,event.target.value)}/></label><label>Até<input type="date" value={pair[1]??''} onChange={event=>setPair(1,event.target.value)}/></label></div>}
    {kind==='boolean'&&<label>Situação<select value={rule.value===false?'false':'true'} onChange={event=>onChange({value:event.target.value==='true'})}><option value="true">Dentro da janela de 24h</option><option value="false">Fora da janela de 24h</option></select></label>}
    {kind==='text'&&<label>Valor<input value={draft} onChange={event=>{setDraft(event.target.value);onChange({value:coerceRuleValue(rule.operator,event.target.value)})}}/></label>}
  </>
}
function ConditionEditor({node,tags,members,boards,onSave,onCancel}:{node:FlowNode;tags:ContactMeta['tags'];members:ConditionMember[];boards:KanbanBoard[];onSave:(name:string,config:Record<string,unknown>)=>void;onCancel:()=>void}){
  const initial=node.data.config;
  const [name,setName]=useState(node.data.name);
  const [logic,setLogic]=useState<'all'|'any'>(initial.logic==='any'?'any':'all');
  const [rules,setRules]=useState<ConditionRule[]>(()=>Array.isArray(initial.rules)?initial.rules as ConditionRule[]:[]);
  const [picking,setPicking]=useState(false);
  const [query,setQuery]=useState('');
  const [submitted,setSubmitted]=useState(false);
  const results=searchConditionItems(query);
  const errors=rules.map(ruleError);
  const listError=rules.length===0?'Adicione ao menos uma condição.':'';
  const updateRule=(index:number,patch:Partial<ConditionRule>)=>setRules(rules.map((rule,itemIndex)=>itemIndex===index?{...rule,...patch}:rule));
  function save(){setSubmitted(true);if(listError||errors.some(Boolean))return;onSave(name.trim()||kindMeta.condition.label,{...initial,logic,rules})}

  if(picking){const esc=(event:React.KeyboardEvent)=>{if(event.key==='Escape'){event.stopPropagation();setPicking(false)}};return <><header className="condition-picker-head" onKeyDown={esc}><button type="button" className="condition-back" aria-label="Voltar para as condições" onClick={()=>setPicking(false)}><ChevronLeft size={18}/></button><div><b>Adicionar condição ao fluxo</b><small>Defina as condições e regra lógica para que o fluxo continue pela saída superior deste bloco:</small></div></header>
  <div className="inspector-form condition-picker" onKeyDown={esc}>
    <label htmlFor="condition-search">Selecionar condição</label>
    <div className="condition-search"><Search size={16} aria-hidden="true"/><input id="condition-search" autoFocus type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Buscar condição..."/></div>
    {results.length===0&&<p className="palette-empty">Nenhuma condição encontrada para “{query}”.</p>}
    {CONDITION_GROUPS.map(group=>{const items=results.filter(item=>item.group===group);return items.length?<section key={group} className={`condition-group group-${group.toLowerCase()}`}><b>{group}</b>{items.map(item=><button type="button" key={item.key} onClick={()=>{setRules([...rules,item.create()]);setPicking(false);setQuery('')}}>{item.label}</button>)}</section>:null})}
  </div></>}

  return <><header><span className="palette-icon condition"><GitBranch size={16} aria-hidden="true"/></span><div><b>Editar Condicional</b></div></header>
  <div className="inspector-form condition-editor">
    <label>Nome do bloco<input value={name} onChange={event=>setName(event.target.value)} maxLength={120}/></label>
    <fieldset className="condition-logic"><legend>Regra Lógica</legend>
      <label className="radio-field"><input type="radio" name="condition-logic" checked={logic==='all'} onChange={()=>setLogic('all')}/> <span>Regra corresponde a <strong>todas</strong> as condições (e)</span></label>
      <label className="radio-field"><input type="radio" name="condition-logic" checked={logic==='any'} onChange={()=>setLogic('any')}/> <span>Regra corresponde a <strong>qualquer</strong> condição (ou)</span></label>
    </fieldset>
    <div className="menu-options-head"><b>Condições</b><button type="button" className="menu-add" onClick={()=>setPicking(true)} disabled={rules.length>=20} title={rules.length>=20?'Limite de 20 condições':undefined}><Plus size={16} aria-hidden="true"/> Adicionar Condição</button></div>
    {rules.length===0
      ? <div className={`menu-options-empty ${submitted&&listError?'invalid':''}`}><GitBranch size={26} aria-hidden="true"/><p>Nenhuma condição adicionada. Clique em “Adicionar Condição” para começar.</p></div>
      : <ol className="menu-options condition-rules">{rules.map((rule,index)=>{const item=itemForRule(rule);return <li key={index}>
          <span className="menu-option-index" aria-hidden="true">{index+1}</span>
          <div>
            <div className="condition-rule-head"><b>{item.label}</b><small>{item.group}</small></div>
            {item.operators.length>1&&<label>Operador<select value={rule.operator} onChange={event=>updateRule(index,{operator:event.target.value as ConditionOperator,...(valueKind(item,event.target.value as ConditionOperator)!==valueKind(item,rule.operator)?{value:item.create().value}:valueKind(item,rule.operator)==='text'?{value:coerceRuleValue(event.target.value as ConditionOperator,String(rule.value??''))}:{})})}>{item.operators.map(operator=><option key={operator.value} value={operator.value}>{operator.label}</option>)}</select></label>}
            <ConditionValue rule={rule} pathInvalid={Boolean(submitted&&/^Informe (a chave|o caminho)/.test(errors[index]??''))} tags={tags} members={members} boards={boards} onChange={patch=>updateRule(index,patch)}/>
            {submitted&&errors[index]&&<small className="field-error">{errors[index]}</small>}
          </div>
          <button type="button" className="menu-option-remove" aria-label={`Remover condição ${index+1}`} title="Remover condição" onClick={()=>setRules(rules.filter((_,itemIndex)=>itemIndex!==index))}><X size={16}/></button>
        </li>})}</ol>}
    {submitted&&listError&&<small className="field-error">{listError}</small>}
    <footer className="menu-actions"><button type="button" onClick={onCancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Salvar</button></footer>
  </div></>
}
function EdgeInspector({edge,onChange,onRemove}:{edge:FlowEdge;onChange:(patch:Partial<FlowEdgeData>&{label?:string})=>void;onRemove:()=>void}){const condition=edge.data?.condition;const operator=condition?.operator??'equals';const needsValue=!['exists','not_exists'].includes(operator);return <><header><span className="palette-icon edge"><ArrowRight size={16} aria-hidden="true"/></span><div><b>Caminho do fluxo</b></div></header><div className="inspector-form"><label>Rótulo do caminho<input value={String(edge.label??'')} onChange={event=>onChange({label:event.target.value})} placeholder="Ex.: Sim, qualificado" /></label><label className="check-field"><input type="checkbox" checked={edge.data?.isDefault??false} onChange={event=>onChange({isDefault:event.target.checked,condition:event.target.checked?undefined:condition})}/> Rota padrão</label>{!edge.data?.isDefault&&<><label>Campo da condição<input value={condition?.field??''} onChange={event=>onChange({condition:{field:event.target.value,operator,value:condition?.value}})} placeholder="Ex.: lead.qualified"/></label><label>Operador<select value={operator} onChange={event=>onChange({condition:{field:condition?.field??'',operator:event.target.value as NonNullable<AutomationEdge['condition']>['operator'],value:condition?.value}})}><option value="equals">É igual a</option><option value="not_equals">É diferente de</option><option value="contains">Contém</option><option value="not_contains">Não contém</option><option value="exists">Existe</option><option value="not_exists">Não existe</option><option value="greater_than">Maior que</option><option value="less_than">Menor que</option></select></label>{needsValue&&<label>Valor<input value={String(condition?.value??'')} onChange={event=>onChange({condition:{field:condition?.field??'',operator,value:event.target.value}})}/></label>}</>}<label>Prioridade<input type="number" min="0" max="1000" step="1" value={edge.data?.priority??0} onChange={event=>onChange({priority:Number(event.target.value)})}/></label><p className="field-help">A primeira condição verdadeira é seguida; a rota padrão cobre os demais casos.</p><button className="danger-link" onClick={onRemove}>Excluir conexão</button></div></>}
const issueHints:Record<string,string>={CONDITION_ENDS_FLOW:'Se o contato deve continuar, ligue a saída a outro bloco. Se encerrar aqui é o esperado, pode publicar assim.',MISSING_OUTPUT:'Se o contato deve continuar, ligue a saída a outro bloco. Se encerrar aqui é o esperado, pode publicar assim.',INVALID_PIXEL_CONFIG:'Cadastre o pixel em Configurações → Pixels do Facebook e selecione-o neste bloco.',PIXEL_NOT_FOUND:'Cadastre o pixel em Configurações → Pixels do Facebook e selecione-o neste bloco.',INVALID_NOTIFICATION_CONFIG:'Preencha o telefone com DDI, por exemplo +5511999999999.',FLOW_JUMP_TARGET_REQUIRED:'Abra o bloco e escolha o fluxo de destino.',FLOW_JUMP_TARGET_NOT_FOUND:'Abra o bloco e escolha o fluxo de destino.',UNREACHABLE_NODE:'Ligue algum bloco a este, ou exclua-o se não for usado.',NO_INCOMING_EDGE:'Ligue algum bloco a este, ou exclua-o se não for usado.',SUCCESS_ROUTE_REQUIRED:'Se o contato deve continuar, ligue a saída a outro bloco. Se encerrar aqui é o esperado, pode publicar assim.',REPLY_ROUTE_REQUIRED:'Se o contato deve continuar, ligue a saída a outro bloco. Se encerrar aqui é o esperado, pode publicar assim.',AI_KANBAN_BOARD_NOT_FOUND:'Abra o bloco e escolha o quadro e a coluna.',KANBAN_COLUMN_NOT_FOUND:'Abra o bloco e escolha o quadro e a coluna.',AGENT_REQUIRED:'Abra o bloco e selecione um agente.',...Object.fromEntries(['CONDITION_BRANCHES_REQUIRED','CONDITION_DEFAULT_REQUIRED','CONDITION_SUCCESS_ROUTE_REQUIRED','BRANCH_CONDITION_REQUIRED'].map(code=>[code,'Ligue as duas saídas da condicional: “Condição atendida” e “Caso contrário”.']))};
function issueHint(code:string){return issueHints[code]??(code.startsWith('INVALID_')?'Abra o bloco (lápis) e corrija os campos marcados.':'')}
function groupIssues(errors:AutomationIssue[],definition:AutomationDefinition){const groups=new Map<string,{key:string;title:string;kind:string;items:AutomationIssue[]}>();for(const issue of errors){const node=issue.nodeId?definition.nodes.find(item=>item.id===issue.nodeId):undefined;const key=node?.id??'flow';const group=groups.get(key)??{key,title:node?.name??'Fluxo inteiro',kind:node?kindMeta[node.kind].label:'',items:[]};group.items.push(issue);groups.set(key,group)}return [...groups.values()]}
function FlowInspector({definition,result,importReport,version,restoredVersion,versions,onRestore,onSettings,onSelectIssue}:{definition:AutomationDefinition;result:AutomationValidation|null;importReport?:ImportReport;version:number;restoredVersion:number|null;versions:PlaybookVersion[];onRestore:(version:PlaybookVersion)=>void;onSettings:(value:AutomationDefinition['settings'])=>void;onSelectIssue:(nodeId?:string,edgeId?:string)=>void}){const issues=result?.issues??[];const errors=issues.filter(issue=>issue.level==='error');const warnings=issues.filter(issue=>issue.level!=='error');const groups=groupIssues(errors,definition);const shownMessages=new Set(issues.map(issue=>issue.message));const pendingImport=(importReport?.items??[]).filter(item=>item.status==='pending'&&!shownMessages.has(item.message));return <><header><span className="palette-icon flow"><Settings2 size={16} aria-hidden="true"/></span><div><b>Configuração do fluxo</b></div></header><div className="flow-summary"><div><span>Versão</span><b>v{version}</b></div><div><span>Blocos</span><b>{definition.nodes.length}</b></div><div><span>Conexões</span><b>{definition.edges.length}</b></div></div><div className="inspector-form"><label>Máximo de passos<input type="number" min="1" max="100" value={definition.settings.maxSteps} onChange={event=>onSettings({...definition.settings,maxSteps:Number(event.target.value)})}/></label><label>Timeout (segundos)<input type="number" min="5" max="3600" value={definition.settings.timeoutSeconds} onChange={event=>onSettings({...definition.settings,timeoutSeconds:Number(event.target.value)})}/></label>{versions.length>0&&<div className="version-history"><b>Histórico de versões</b>{versions.map(item=><button type="button" key={item.id} className={restoredVersion===item.version?'active':''} onClick={()=>onRestore(item)}><span>v{item.version}{item.publishedAt?' · publicada':''}</span><small>{new Date(item.createdAt).toLocaleString('pt-BR')}</small></button>)}</div>}</div>{(result||pendingImport.length>0)&&<div className="validation-result">{result&&<><h3 className={errors.length?'blocked':''}>{result.valid?'✓ Fluxo válido':errors.length?'Não dá para publicar ainda':'Ajustes necessários'}</h3>{errors.length>0&&<p className="validation-count">Corrija {errors.length} pendência(s) em {groups.length} bloco(s) para poder publicar.</p>}{result.issues.length===0?<p>A simulação percorreu {result.simulation?.path.length??0} blocos e chegou ao final.</p>:[...groups,...(warnings.length?[{key:'warnings',title:'Atenção (não bloqueia a publicação)',kind:'',items:warnings}]:[])].map(group=><section key={group.key} className="issue-group"><h4>{group.title}{group.kind&&<small>{group.kind}</small>}</h4>{group.items.map((issue,index)=><button key={`${issue.code}-${index}`} className={issue.level} onClick={()=>onSelectIssue(issue.nodeId,issue.edgeId)}><span>{issue.level==='error'?'!':'△'}</span><span><small>{issue.message}</small>{issueHint(issue.code)&&<em>Como resolver: {issueHint(issue.code)}</em>}</span></button>)}</section>)}</>}{pendingImport.length>0&&<section className="issue-group import-pending"><h4>Pendências da importação — confira antes de publicar</h4>{pendingImport.map((item,index)=>{const target=definition.nodes.find(node=>node.id===item.sourceId||node.id===`leona_${item.sourceId}`);return target?<button key={index} className="warning" onClick={()=>onSelectIssue(target.id)}><span>△</span><span><small>{item.message}</small></span></button>:<div key={index} className="warning"><span>△</span><span><small>{item.message}</small></span></div>})}</section>}{result?.simulation&&<div className="simulation-path"><small>Caminho simulado</small><div>{result.simulation.path.map((node,index)=><span key={`${node}-${index}`}>{index+1}</span>)}</div><p>{result.simulation.stoppedBecause==='completed'?'Execução concluída':result.simulation.stoppedBecause==='dead_end'?'Execução parou sem uma rota válida':'Limite de passos alcançado'}</p></div>}</div>}</>}
function errorMessage(error:unknown){return flowErrorMessage(error)}
