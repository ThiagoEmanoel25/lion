// Lógica pura do chat do assistente (SSE, auto-scroll, erros) — testável sem DOM.
export type SseEvent={event:string;data:string};

/** Parser SSE incremental: aceita pedaços arbitrários (eventos quebrados entre chunks, \r\n, várias linhas data:). */
export function createSseParser(onEvent:(event:SseEvent)=>void){
  let buffer='';
  const flush=(block:string)=>{
    let event='message';const data:string[]=[];
    for(const line of block.split('\n')){
      if(!line||line.startsWith(':'))continue;
      const colon=line.indexOf(':');const field=colon<0?line:line.slice(0,colon);
      let value=colon<0?'':line.slice(colon+1);if(value.startsWith(' '))value=value.slice(1);
      if(field==='event')event=value;else if(field==='data')data.push(value);
    }
    if(data.length)onEvent({event,data:data.join('\n')});
  };
  return {
    push(chunk:string){
      buffer=(buffer+chunk).replace(/\r\n?/g,'\n');
      let index:number;
      while((index=buffer.indexOf('\n\n'))>=0){flush(buffer.slice(0,index));buffer=buffer.slice(index+2)}
    },
    end(){if(buffer.trim())flush(buffer);buffer=''},
  };
}

/** Só rola sozinho se o usuário já estava (quase) no fim da lista. */
export function isNearBottom(el:{scrollTop:number;scrollHeight:number;clientHeight:number},threshold=48){
  return el.scrollHeight-el.scrollTop-el.clientHeight<=threshold;
}

export type ChatErrorView={text:string;link?:{label:string;href:string}};
export function chatErrorView(code:string,message?:string):ChatErrorView{
  switch(code){
    case 'NEEDS_KEY':return {text:'O assistente precisa de uma chave da OpenAI configurada neste workspace.',link:{label:'Abrir Configurações → Inteligência artificial',href:'/settings?tab=ai'}};
    case 'RATE_LIMITED':return {text:'Muitas perguntas seguidas. Aguarde um minuto e tente de novo.'};
    case 'TIMEOUT':return {text:'O assistente demorou demais para responder. Tente de novo.'};
    case 'NETWORK':return {text:'Sem conexão com o servidor. Verifique sua internet e tente de novo.'};
    case 'INCOMPLETE':return {text:'A resposta foi interrompida no meio do caminho. Tente de novo.'};
    case 'AI_PROVIDER_ERROR':return {text:message||'O provedor de IA não respondeu. Tente novamente em instantes.'};
    default:return {text:message||'Não foi possível falar com o assistente agora.'};
  }
}

export const MAX_CHARS=4000;
/** Contador aparece só perto do limite. */
export const showCounter=(length:number)=>length>=MAX_CHARS-400;
