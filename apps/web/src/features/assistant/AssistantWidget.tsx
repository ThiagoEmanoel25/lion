import {useCallback,useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {Link,useLocation} from 'react-router-dom';
import {Sparkles,X,Send,Wrench,Square,Plus,MessagesSquare,Copy,Check,Pencil,Trash2,ArrowDown,RotateCcw,ArrowLeft,Loader2,CircleAlert} from 'lucide-react';
import {api,apiFetch,ApiError} from '../../shared/api/client';
import {createSseParser,isNearBottom,chatErrorView,showCounter,MAX_CHARS} from './chat-core';
import {Markdown} from './markdown';
import './assistant.css';

type ToolChip={name:string;label:string;status:'running'|'done'|'error'};
type LinkItem={label:string;href:string};
type Msg={id:string;role:'user'|'assistant';content:string;tools:ToolChip[];links:LinkItem[];createdAt:string;streaming?:boolean;error?:{code:string;message?:string};retryOf?:string};
type ConversationSummary={id:string;title:string|null;updatedAt:string};
type ServerMessage={id:string;role:'user'|'assistant';content:string;toolsUsed?:Array<{name:string;label:string}>|null;links?:LinkItem[]|null;createdAt:string};

export const SUGGESTIONS=['Crie um fluxo de boas-vindas com menu de 3 opções','Como foram as conversas nos últimos 7 dias?','Algum número caiu esta semana?'];
const BASE='/v1/assistant/conversations';
const time=(iso:string)=>{const d=new Date(iso);return Number.isNaN(d.getTime())?'':d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})};
const fromServer=(m:ServerMessage):Msg=>({id:m.id,role:m.role,content:m.content,tools:(m.toolsUsed??[]).map(t=>({...t,status:'done' as const})),links:m.links??[],createdAt:m.createdAt});
let localSeq=0;const localId=()=>`local-${Date.now()}-${++localSeq}`;

/** POST da mensagem com leitura SSE. Lança ApiError (HTTP/stream incompleto) ou TypeError (rede); AbortError ao parar. */
async function streamMessage(conversationId:string,content:string,signal:AbortSignal,onEvent:(type:string,data:Record<string,unknown>)=>void){
  const response=await apiFetch(`${BASE}/${conversationId}/messages`,{method:'POST',body:JSON.stringify({content}),signal,headers:{accept:'text/event-stream'}});
  if(!response.ok){const body=await response.json().catch(()=>({})) as {code?:string;message?:string};throw new ApiError(response.status,body.code??'HTTP_ERROR',body.message??'Não foi possível falar com o assistente agora.')}
  if(!response.body)throw new ApiError(0,'INCOMPLETE','');
  let finished=false;
  const parser=createSseParser(({event,data})=>{let parsed:Record<string,unknown>;try{parsed=JSON.parse(data) as Record<string,unknown>}catch{return}if(event==='done'||event==='error')finished=true;onEvent(event,parsed)});
  const reader=response.body.getReader();const decoder=new TextDecoder();
  for(;;){const {value,done}=await reader.read();if(done)break;parser.push(decoder.decode(value,{stream:true}))}
  parser.push(decoder.decode());parser.end();
  if(!finished)throw new ApiError(0,'INCOMPLETE','');
}

export function AssistantWidget(){
  const {pathname}=useLocation();
  const [open,setOpen]=useState(false);
  const [view,setView]=useState<'chat'|'list'>('chat');
  const [conversations,setConversations]=useState<ConversationSummary[]|null>(null);
  const [listError,setListError]=useState('');
  const [activeId,setActiveId]=useState<string|null>(null);
  const [messages,setMessages]=useState<Msg[]>([]);
  const [loadingConversation,setLoadingConversation]=useState(false);
  const [draft,setDraft]=useState('');
  const [streaming,setStreaming]=useState(false);
  const [announce,setAnnounce]=useState('');
  const [atBottom,setAtBottom]=useState(true);
  const [copied,setCopied]=useState<string|null>(null);
  const [confirmDelete,setConfirmDelete]=useState<string|null>(null);
  const [renaming,setRenaming]=useState<{id:string;title:string}|null>(null);
  const fabRef=useRef<HTMLButtonElement>(null);const inputRef=useRef<HTMLTextAreaElement>(null);const listRef=useRef<HTMLDivElement>(null);const panelRef=useRef<HTMLElement>(null);
  // Quando o botão focado some (confirmação/renomear), o foco volta ao painel para Esc continuar funcionando.
  const refocusPanel=()=>panelRef.current?.focus();
  const abortRef=useRef<AbortController|null>(null);const atBottomRef=useRef(true);

  const loadList=useCallback(async()=>{try{setConversations(await api<ConversationSummary[]>(BASE));setListError('')}catch{setListError('Não foi possível carregar as conversas.')}},[]);
  useEffect(()=>{if(open){void loadList();inputRef.current?.focus()}},[open,loadList]);
  useEffect(()=>()=>abortRef.current?.abort(),[]);

  // Auto-scroll só se o usuário já estava no fim; senão aparece "Ir para o fim".
  useLayoutEffect(()=>{const el=listRef.current;if(el&&atBottomRef.current)el.scrollTop=el.scrollHeight},[messages,view,open]);
  const onScroll=()=>{const el=listRef.current;if(!el)return;const value=isNearBottom(el);atBottomRef.current=value;setAtBottom(value)};
  const toBottom=()=>{const el=listRef.current;if(!el)return;el.scrollTop=el.scrollHeight;atBottomRef.current=true;setAtBottom(true)};

  const close=()=>{setOpen(false);setConfirmDelete(null);setRenaming(null);requestAnimationFrame(()=>fabRef.current?.focus())};
  useLayoutEffect(()=>{const el=inputRef.current;if(!el)return;el.style.height='auto';el.style.height=`${Math.min(el.scrollHeight,160)}px`},[draft,open,view]);

  function newConversation(){abortRef.current?.abort();setActiveId(null);setMessages([]);setAnnounce('');setView('chat');atBottomRef.current=true;setAtBottom(true);requestAnimationFrame(()=>inputRef.current?.focus())}
  async function openConversation(id:string){
    abortRef.current?.abort();setView('chat');setActiveId(id);setMessages([]);setLoadingConversation(true);atBottomRef.current=true;setAtBottom(true);
    try{const data=await api<{id:string;messages:ServerMessage[]}>(`${BASE}/${id}`);setMessages(data.messages.map(fromServer))}
    catch{setMessages([{id:localId(),role:'assistant',content:'',tools:[],links:[],createdAt:new Date().toISOString(),error:{code:'LOAD',message:'Não foi possível abrir esta conversa.'}}])}
    finally{setLoadingConversation(false);requestAnimationFrame(()=>inputRef.current?.focus())}
  }
  async function saveRename(){
    if(!renaming)return;const {id}=renaming;const title=renaming.title.trim().slice(0,60);if(!title){setRenaming(null);return}
    try{await api(`${BASE}/${id}`,{method:'PATCH',body:JSON.stringify({title})});setConversations(list=>list?.map(c=>c.id===id?{...c,title}:c)??null);setRenaming(null);refocusPanel()}
    catch{setListError('Não foi possível renomear a conversa.')}
  }
  async function remove(id:string){
    try{await api(`${BASE}/${id}`,{method:'DELETE'});setConversations(list=>list?.filter(c=>c.id!==id)??null);if(activeId===id){setActiveId(null);setMessages([])}}
    catch{setListError('Não foi possível excluir a conversa.')}
    finally{refocusPanel();setConfirmDelete(null)}
  }

  async function send(text:string,retryOf?:string){
    const content=text.trim().slice(0,MAX_CHARS);if(!content||streaming)return;
    const now=new Date().toISOString();const userId=localId(),botId=localId();
    setMessages(list=>[...(retryOf?list.filter(m=>m.id!==retryOf&&m.retryOf!==retryOf):list),{id:userId,role:'user',content,tools:[],links:[],createdAt:now},{id:botId,role:'assistant',content:'',tools:[],links:[],createdAt:now,streaming:true,retryOf:userId}]);
    if(!retryOf)setDraft('');
    setStreaming(true);setAnnounce('');atBottomRef.current=true;setAtBottom(true);
    const patch=(fn:(m:Msg)=>Msg)=>setMessages(list=>list.map(m=>m.id===botId?fn(m):m));
    const controller=new AbortController();abortRef.current=controller;
    try{
      let id=activeId;
      if(!id){id=(await api<ConversationSummary>(BASE,{method:'POST',body:'{}',signal:controller.signal})).id;setActiveId(id)}
      await streamMessage(id,content,controller.signal,(type,data)=>{
        if(type==='tool'){const chip:ToolChip={name:String(data.name??''),label:String(data.label??data.name??''),status:data.status==='done'||data.status==='error'?data.status:'running'};patch(m=>{const i=m.tools.findIndex(t=>t.name===chip.name&&t.status==='running');const tools=[...m.tools];if(i>=0)tools[i]=chip;else tools.push(chip);return {...m,tools}})}
        else if(type==='delta')patch(m=>({...m,content:m.content+String(data.text??'')}));
        else if(type==='done'){const final=String(data.content??'');patch(m=>({...m,id:String(data.messageId??m.id),content:final||m.content,links:Array.isArray(data.links)?data.links as LinkItem[]:m.links,tools:m.tools.map(t=>t.status==='running'?{...t,status:'done'}:t),streaming:false}));setAnnounce(final)}
        else if(type==='error')patch(m=>({...m,streaming:false,tools:m.tools.map(t=>t.status==='running'?{...t,status:'error'}:t),error:{code:String(data.code??'ERROR'),message:typeof data.message==='string'?data.message:undefined}}));
      });
    }catch(error){
      if(controller.signal.aborted)patch(m=>({...m,streaming:false,content:`${m.content} (interrompida)`.trim(),tools:m.tools.map(t=>t.status==='running'?{...t,status:'error'}:t)}));
      else{const code=error instanceof ApiError?error.code:'NETWORK';patch(m=>({...m,streaming:false,error:{code,message:error instanceof ApiError?error.message:undefined}}))}
    }finally{
      if(abortRef.current===controller)abortRef.current=null;
      setStreaming(false);void loadList();requestAnimationFrame(()=>inputRef.current?.focus());
    }
  }
  const submit=(event:FormEvent)=>{event.preventDefault();void send(draft)};
  async function copy(m:Msg){try{await navigator.clipboard.writeText(m.content);setCopied(m.id);setTimeout(()=>setCopied(c=>c===m.id?null:c),1500)}catch{/* sem permissão de clipboard */}}
  // Esc no documento (o foco pode cair no body quando um botão some): só age se o foco está no painel ou em lugar nenhum.
  useEffect(()=>{
    if(!open)return;
    const onKey=(event:globalThis.KeyboardEvent)=>{
      const active=document.activeElement;
      if(event.key!=='Escape'||(active&&active!==document.body&&!panelRef.current?.contains(active)))return;
      event.stopPropagation();
      if(confirmDelete){setConfirmDelete(null);refocusPanel();return}
      if(renaming){setRenaming(null);refocusPanel();return}
      close();
    };
    document.addEventListener('keydown',onKey);return ()=>document.removeEventListener('keydown',onKey);
  });
  const activeTitle=conversations?.find(c=>c.id===activeId)?.title;
  const fmt=(iso:string)=>new Date(iso).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});

  return <>
    <button ref={fabRef} type="button" className={`assistant-fab${pathname.startsWith('/inbox')?' on-inbox':''}`} aria-label="Abrir assistente de IA" aria-expanded={open} aria-controls="assistant-panel" hidden={open} onClick={()=>setOpen(true)}><Sparkles size={22} aria-hidden="true"/></button>
    {open&&<section ref={panelRef} tabIndex={-1} id="assistant-panel" className="assistant-panel" role="dialog" aria-modal="false" aria-labelledby="assistant-title">
      <header>
        <span className="assistant-badge"><Sparkles size={16} aria-hidden="true"/></span>
        <div><h2 id="assistant-title">Assistente</h2><small>{view==='list'?'Suas conversas':activeTitle??'Cria fluxos em rascunho e consulta estatísticas'}</small></div>
        <button type="button" className="assistant-icon" aria-label={view==='list'?'Voltar ao chat':'Ver conversas'} onClick={()=>{setConfirmDelete(null);setRenaming(null);setView(v=>v==='list'?'chat':'list')}}>{view==='list'?<ArrowLeft size={18} aria-hidden="true"/>:<MessagesSquare size={18} aria-hidden="true"/>}</button>
        <button type="button" className="assistant-icon" aria-label="Nova conversa" disabled={streaming} onClick={newConversation}><Plus size={18} aria-hidden="true"/></button>
        <button type="button" className="assistant-icon" aria-label="Fechar assistente" onClick={close}><X size={18} aria-hidden="true"/></button>
      </header>
      {view==='list'?<div className="assistant-conversations">
        {listError&&<p className="assistant-inline-error" role="alert">{listError}</p>}
        {conversations===null?<p className="assistant-muted">Carregando…</p>:conversations.length===0?<p className="assistant-muted">Nenhuma conversa ainda.</p>:
        <ul aria-label="Conversas">{conversations.map(c=>{const name=c.title??'Nova conversa';return <li key={c.id} className={c.id===activeId?'active':''}>
          {confirmDelete===c.id?<div className="assistant-confirm" role="group" aria-label="Confirmar exclusão">
            <span>Excluir “{name}”? Não dá para desfazer.</span>
            <div><button type="button" className="danger" autoFocus onClick={()=>void remove(c.id)}>Excluir</button><button type="button" onClick={()=>{setConfirmDelete(null);refocusPanel()}}>Cancelar</button></div>
          </div>:renaming?.id===c.id?<form className="assistant-rename" onSubmit={event=>{event.preventDefault();void saveRename()}}>
            <label className="assistant-sr" htmlFor="assistant-rename-input">Novo nome da conversa</label>
            <input id="assistant-rename-input" autoFocus maxLength={60} value={renaming.title} onChange={event=>setRenaming({id:c.id,title:event.target.value})}/>
            <button type="submit">Salvar</button><button type="button" onClick={()=>{setRenaming(null);refocusPanel()}}>Cancelar</button>
          </form>:<>
            <button type="button" className="assistant-conv-open" aria-current={c.id===activeId?'true':undefined} onClick={()=>void openConversation(c.id)}><b>{name}</b><small>{fmt(c.updatedAt)}</small></button>
            <button type="button" className="assistant-icon" aria-label={`Renomear ${name}`} onClick={()=>setRenaming({id:c.id,title:c.title??''})}><Pencil size={15} aria-hidden="true"/></button>
            <button type="button" className="assistant-icon" aria-label={`Excluir ${name}`} onClick={()=>setConfirmDelete(c.id)}><Trash2 size={15} aria-hidden="true"/></button>
          </>}
        </li>})}</ul>}
      </div>:<>
      <div className="assistant-messages" ref={listRef} onScroll={onScroll} aria-busy={streaming||loadingConversation}>
        {loadingConversation&&<p className="assistant-muted">Carregando conversa…</p>}
        {!loadingConversation&&messages.length===0&&<div className="assistant-empty"><p>Olá! Posso criar ou editar fluxos (sempre como rascunho) e responder sobre conversas, fluxos e números.</p><ul aria-label="Sugestões">{SUGGESTIONS.map(s=><li key={s}><button type="button" onClick={()=>void send(s)}>{s}</button></li>)}</ul></div>}
        {messages.map(m=>{const err=m.error&&chatErrorView(m.error.code,m.error.message);const userMsg=messages.find(u=>u.id===m.retryOf);
          return <article key={m.id} className={`assistant-msg ${m.role}${err?' error':''}${m.streaming?' streaming':''}`} aria-label={m.role==='user'?'Você':'Assistente'}>
          {m.tools.length>0&&<ul className="assistant-tools" aria-label="Ferramentas usadas">{m.tools.map((t,i)=><li key={`${t.name}-${i}`} className={t.status}>{t.status==='running'?<Loader2 size={12} className="assistant-spin" aria-hidden="true"/>:t.status==='error'?<CircleAlert size={12} aria-hidden="true"/>:<Wrench size={12} aria-hidden="true"/>}{t.label}<span className="assistant-sr">{t.status==='running'?' (rodando)':t.status==='error'?' (erro)':' (feito)'}</span></li>)}</ul>}
          {m.role==='user'?<p className="assistant-plain">{m.content}</p>:m.content?<div className="assistant-md"><Markdown text={m.content} onNavigate={()=>setOpen(false)}/></div>:null}
          {m.streaming&&!m.content&&<p className="assistant-thinking"><span aria-hidden="true"><i/><i/><i/></span>Pensando…</p>}
          {err&&<div className="assistant-error" role="alert"><p>{err.text}</p>{err.link&&<Link to={err.link.href} onClick={()=>setOpen(false)}>{err.link.label}</Link>}{userMsg&&<button type="button" className="assistant-retry" disabled={streaming} onClick={()=>void send(userMsg.content,userMsg.id)}><RotateCcw size={14} aria-hidden="true"/>Tentar de novo</button>}</div>}
          {m.links.map(link=><Link key={link.href} className="assistant-link" to={link.href} onClick={()=>setOpen(false)}>{link.label}</Link>)}
          {!m.streaming&&<footer><time dateTime={m.createdAt}>{time(m.createdAt)}</time>{m.role==='assistant'&&m.content&&<button type="button" className="assistant-copy" aria-label="Copiar resposta" onClick={()=>void copy(m)}>{copied===m.id?<><Check size={13} aria-hidden="true"/>Copiado</>:<Copy size={13} aria-hidden="true"/>}</button>}</footer>}
        </article>})}
      </div>
      {!atBottom&&<button type="button" className="assistant-to-bottom" onClick={toBottom}><ArrowDown size={14} aria-hidden="true"/>Ir para o fim</button>}
      <div className="assistant-sr" role="status" aria-live="polite">{announce}</div>
      <form onSubmit={submit}>
        <label className="assistant-sr" htmlFor="assistant-input">Mensagem para o assistente</label>
        <div className="assistant-input-wrap">
          <textarea id="assistant-input" ref={inputRef} rows={1} maxLength={MAX_CHARS} value={draft} placeholder="Pergunte ou peça um fluxo…" aria-describedby={showCounter(draft.length)?'assistant-counter':undefined} onChange={event=>setDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();void send(draft)}}}/>
          {showCounter(draft.length)&&<small id="assistant-counter" className={draft.length>=MAX_CHARS?'full':''}>{draft.length}/{MAX_CHARS}</small>}
        </div>
        {streaming?<button type="button" className="assistant-stop" aria-label="Parar geração" onClick={()=>abortRef.current?.abort()}><Square size={16} aria-hidden="true"/></button>
        :<button type="submit" aria-label="Enviar para o assistente" disabled={!draft.trim()}><Send size={18} aria-hidden="true"/></button>}
      </form></>}
    </section>}
  </>;
}
