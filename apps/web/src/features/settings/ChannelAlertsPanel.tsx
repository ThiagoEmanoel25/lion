import {useState,type FormEvent} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import type {ChannelAlertLastResult,ChannelAlertSettingsView} from '@nexo/contracts';
import {api} from '../../shared/api/client';
import {ErrorState,LoadingState} from '../../shared/ui/AsyncState';
import {useToast} from '../../shared/ui/Toast';
import {useChannels} from './api/queries';
import {describeApiError} from './errors';

type Form={enabled:boolean;webhookUrl:string;whatsappPhone:string;whatsappChannelId:string};
const KEY=['settings','channel-alerts'];

/** Checagem rápida no navegador (o servidor aplica a regra completa de SSRF, inclusive DNS). Não importa valores de
 * @nexo/contracts: ele puxa @nexo/domain, que usa módulos do Node e quebra o bundle do navegador. */
function urlIssue(value:string):string|null{
  let url:URL;try{url=new URL(value)}catch{return 'Informe uma URL válida, começando com https://.'}
  if(url.protocol!=='https:'&&url.protocol!=='http:')return 'A URL precisa começar com https://.';
  if(url.username||url.password)return 'Não coloque usuário ou senha na URL.';
  const host=url.hostname.replace(/^\[|\]$/g,'').toLowerCase();
  const [a,b]=host.split('.').map(Number) as [number,number];
  const ipv4=/^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const local=host==='localhost'||/\.(localhost|local|internal)$/.test(host)||host.includes(':')&&(host==='::1'||/^f[cde]/.test(host))
    ||ipv4&&(a===0||a===10||a===127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127||a>=224)
    ||!ipv4&&/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+))*$/.test(host);
  return local?'Endereços locais ou de rede privada não são permitidos.':null;
}

/** Erro do formulário antes de ir ao servidor (o servidor repete todas as regras). */
export function channelAlertFormIssue(form:Form):string{
  const url=form.webhookUrl.trim();const phone=form.whatsappPhone.trim();
  if(url){const issue=urlIssue(url);if(issue)return issue}
  if(phone&&!/^\+[1-9]\d{7,14}$/.test(phone))return 'Telefone no formato internacional, ex.: +5511999998888.';
  if(phone&&!form.whatsappChannelId)return 'Escolha o número que vai enviar o aviso por WhatsApp.';
  if(form.enabled&&!url&&!phone)return 'Informe a URL do webhook ou um telefone para ativar os alertas.';
  return '';
}

function resultText(result:ChannelAlertLastResult){
  const parts:string[]=[];
  if(result.webhook)parts.push(result.webhook.ok?`Webhook: entregue (HTTP ${result.webhook.status}).`:`Webhook: falhou. ${result.webhook.error??''}`);
  if(result.whatsapp)parts.push(result.whatsapp.ok?'WhatsApp: aviso enfileirado.':`WhatsApp: não enviado. ${result.whatsapp.error??''}`);
  return parts.join(' ');
}
const EVENT_LABEL:Record<string,string>={'channel.test':'Teste','channel.down':'Queda','channel.up':'Volta'};

export function ChannelAlertsPanel(){
  const client=useQueryClient();const toast=useToast();const channels=useChannels();
  const settings=useQuery({queryKey:KEY,queryFn:()=>api<ChannelAlertSettingsView>('/v1/settings/channel-alerts')});
  const [form,setForm]=useState<Form|null>(null);const [error,setError]=useState('');const [secret,setSecret]=useState('');
  const save=useMutation({mutationFn:(input:Form)=>api<ChannelAlertSettingsView>('/v1/settings/channel-alerts',{method:'PUT',body:JSON.stringify({enabled:input.enabled,webhookUrl:input.webhookUrl.trim()||null,whatsappPhone:input.whatsappPhone.trim()||null,whatsappChannelId:input.whatsappPhone.trim()?input.whatsappChannelId||null:null})}),onSuccess:data=>{if(data.secret)setSecret(data.secret);client.setQueryData(KEY,{...data,secret:undefined});setForm(null)}});
  const rotate=useMutation({mutationFn:()=>api<ChannelAlertSettingsView>('/v1/settings/channel-alerts/secret',{method:'POST'}),onSuccess:data=>{if(data.secret)setSecret(data.secret);client.setQueryData(KEY,{...data,secret:undefined})}});
  const test=useMutation({mutationFn:()=>api<ChannelAlertLastResult>('/v1/settings/channel-alerts/test',{method:'POST'}),onSuccess:()=>client.invalidateQueries({queryKey:KEY})});
  if(settings.isLoading)return <LoadingState/>;if(settings.isError)return <ErrorState error={settings.error} retry={()=>settings.refetch()}/>;
  const data=settings.data!;
  const current:Form=form??{enabled:data.enabled,webhookUrl:data.webhookUrl??'',whatsappPhone:data.whatsappPhone??'',whatsappChannelId:data.whatsappChannelId??''};
  const set=<K extends keyof Form>(key:K,value:Form[K])=>setForm({...current,[key]:value});
  const baileys=(channels.data??[]).filter(channel=>channel.provider==='baileys');
  const connectedCount=baileys.filter(channel=>channel.status==='CONNECTED').length;
  async function submit(event:FormEvent){event.preventDefault();setError('');const issue=channelAlertFormIssue(current);if(issue){setError(issue);return}
    try{await save.mutateAsync(current);toast.success('Alertas de conexão salvos.')}catch(failure){setError(describeApiError(failure,'Não foi possível salvar os alertas.'))}}
  async function sendTest(){try{const result=await test.mutateAsync();const ok=(result.webhook?.ok??true)&&(result.whatsapp?.ok??true);(ok?toast.success:toast.error)(resultText(result)||'Teste enviado.')}catch(failure){toast.error(describeApiError(failure,'Não foi possível enviar o teste.'))}}
  return <><h2>Alertas de conexão</h2>
    <p className="ui-help">Avisa quando um número de WhatsApp cai e fica fora por mais de 2 minutos, e de novo quando volta. Quedas rápidas, que reconectam sozinhas, não geram aviso.</p>
    <form className="ui-form flush" onSubmit={submit} noValidate aria-label="Alertas de conexão">
      <label className="ui-check"><input type="checkbox" checked={current.enabled} onChange={event=>set('enabled',event.target.checked)}/> Alertas ativos</label>
      <label className="ui-field">URL do webhook<input name="webhookUrl" type="url" inputMode="url" placeholder="https://seu-sistema.com/zuno/alertas" value={current.webhookUrl} onChange={event=>set('webhookUrl',event.target.value)}/></label>
      <label className="ui-field">WhatsApp para avisar (opcional)<input name="whatsappPhone" inputMode="tel" placeholder="+5511999998888" value={current.whatsappPhone} onChange={event=>set('whatsappPhone',event.target.value)}/></label>
      <label className="ui-field">Número que envia o aviso<select name="whatsappChannelId" value={current.whatsappChannelId} onChange={event=>set('whatsappChannelId',event.target.value)}><option value="">Escolha um número</option>{baileys.map(channel=><option key={channel.id} value={channel.id}>{channel.displayName} ({channel.phoneNumber}){channel.status==='CONNECTED'?'':' — desconectado'}</option>)}</select></label>
      {current.whatsappPhone.trim()&&<p className="ui-help">O aviso por WhatsApp sai por este número. Se ele for o próprio número que caiu{connectedCount<2?' (hoje você tem só um número conectado)':''}, o WhatsApp não é enviado e isso aparece no resultado abaixo; o webhook continua funcionando.</p>}
      {error&&<p className="ui-alert" role="alert">{error}</p>}
      <div className="ui-actions"><button className="ui-btn primary" disabled={save.isPending}>{save.isPending?'Salvando…':'Salvar alertas'}</button><button type="button" className="ui-btn" disabled={test.isPending||(!data.webhookUrl&&!data.whatsappPhone)} onClick={()=>void sendTest()}>{test.isPending?'Enviando…':'Enviar teste'}</button></div>
    </form>
    <h3>Segredo da assinatura</h3>
    {secret?<div className="token-box" role="status"><b>Segredo do webhook — exibido somente agora</b><code style={{wordBreak:'break-all'}}>{secret}</code><button type="button" className="ui-btn sm" onClick={()=>void navigator.clipboard.writeText(secret).then(()=>toast.success('Segredo copiado.'),()=>toast.error('Não foi possível copiar. Selecione e copie manualmente.'))}>Copiar</button></div>
      :<p className="ui-help">{data.secretLast4?`Segredo atual termina em …${data.secretLast4}. Ele não é exibido de novo; gere outro se perdeu.`:'O segredo é gerado ao salvar pela primeira vez.'}</p>}
    <div className="ui-actions"><button type="button" className="ui-btn sm" disabled={rotate.isPending} onClick={()=>{if(window.confirm('Gerar um novo segredo? O atual deixa de valer na hora.'))rotate.mutate(undefined,{onError:failure=>toast.error(describeApiError(failure,'Não foi possível gerar o segredo.'))})}}>{rotate.isPending?'Gerando…':'Gerar novo segredo'}</button></div>
    <p className="ui-help">Como validar: cada POST traz os cabeçalhos <code>X-Zuno-Event</code>, <code>X-Zuno-Timestamp</code> e <code>X-Zuno-Signature</code>. Calcule <code>sha256=HMAC-SHA256(segredo, timestamp + "." + corpo bruto)</code> em hexadecimal e compare com a assinatura; recuse se o timestamp tiver mais de 5 minutos.</p>
    {data.lastResult&&<p className="ui-notice" data-testid="alert-last-result"><b>Último envio ({EVENT_LABEL[data.lastResult.event]??data.lastResult.event}, {new Date(data.lastResult.at).toLocaleString('pt-BR')}):</b> {resultText(data.lastResult)}</p>}
  </>
}
