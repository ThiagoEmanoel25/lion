import {createHmac,randomBytes} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {channelAlertUrlIssue,isPrivateHost,type ChannelAlertEvent} from '@nexo/contracts';

/** Regras de URL do ambiente atual: https em produção; rede privada só com opt-in explícito fora de produção. */
export function urlRules(env:NodeJS.ProcessEnv=process.env){const production=env.NODE_ENV==='production';return {production,allowPrivate:!production&&env.CHANNEL_ALERTS_ALLOW_PRIVATE==='true'}}
export function newAlertSecret(){return `whsec_${randomBytes(24).toString('base64url')}`}
/** X-Zuno-Signature: sha256=HMAC(secret, `${timestamp}.${body}`). */
export function signChannelAlert(secret:string,timestamp:string,body:string){return `sha256=${createHmac('sha256',secret).update(`${timestamp}.${body}`).digest('hex')}`}

export type AlertPayload={event:ChannelAlertEvent;workspaceId:string;channel:{id:string;name:string;phone:string|null};status:string;reason:{statusCode?:number;message?:string}|null;occurredAt:string};

/** Confere o IP resolvido pelo DNS (evita nome público apontando para a rede interna). */
export async function assertPublicDestination(url:string,rules=urlRules(),resolve:(host:string)=>Promise<{address:string}[]>=host=>lookup(host,{all:true})){
  const issue=channelAlertUrlIssue(url,rules);if(issue)throw new Error(issue);
  if(rules.allowPrivate)return;
  const addresses=await resolve(new URL(url).hostname.replace(/^\[|\]$/g,''));
  if(!addresses.length||addresses.some(item=>isPrivateHost(item.address)))throw new Error('Endereços locais ou de rede privada não são permitidos.');
}

/** POST assinado, timeout de 10 s, sem seguir redirecionamento. */
export async function deliverChannelAlert(url:string,secret:string,payload:AlertPayload,options:{fetchImpl?:typeof fetch;timeoutMs?:number;rules?:ReturnType<typeof urlRules>;now?:()=>number}={}){
  await assertPublicDestination(url,options.rules??urlRules());
  const body=JSON.stringify(payload),timestamp=String(Math.floor((options.now?.()??Date.now())/1000));
  const response=await (options.fetchImpl??fetch)(url,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(options.timeoutMs??10_000),headers:{'content-type':'application/json','user-agent':'ZunoFlow-Alerts/1','x-zuno-event':payload.event,'x-zuno-timestamp':timestamp,'x-zuno-signature':signChannelAlert(secret,timestamp,body)},body});
  return {ok:response.status>=200&&response.status<300,status:response.status};
}
