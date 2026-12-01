import type {FastifyPluginAsync} from 'fastify';
import {DomainError} from '@nexo/domain';
import {ChannelAlertSettingsInput,channelAlertUrlIssue,type ChannelAlertLastResult,type ChannelAlertSettingsView} from '@nexo/contracts';
import type {Prisma} from '@prisma/client';
import {audit} from '../../core/audit.js';
import {decryptWebhookSecret,encryptWebhookSecret} from '../webhooks/generic.js';
import {deliverChannelAlert,newAlertSecret,urlRules} from './logic.js';

type Row={enabled:boolean;webhookUrl:string|null;whatsappPhone:string|null;whatsappChannelId:string|null;secretEncrypted:string;lastResult:unknown};
function view(row:Row|null,secret?:string):ChannelAlertSettingsView{
  let last4='';if(row){try{last4=decryptWebhookSecret(row.secretEncrypted).slice(-4)}catch{last4=''}}
  return {enabled:row?.enabled??false,webhookUrl:row?.webhookUrl??null,whatsappPhone:row?.whatsappPhone??null,whatsappChannelId:row?.whatsappChannelId??null,secretLast4:last4,lastResult:(row?.lastResult as ChannelAlertLastResult|null)??null,...(secret?{secret}:{})};
}

export const channelAlertRoutes:FastifyPluginAsync=async app=>{
  const guard={preHandler:[app.requirePermission('channel.manage')]};
  const find=(workspaceId:string)=>app.prisma.channelAlertSettings.findUnique({where:{workspaceId}});

  app.get('/v1/settings/channel-alerts',guard,async request=>view(await find(request.auth.workspaceId)));

  app.put('/v1/settings/channel-alerts',guard,async request=>{
    const workspaceId=request.auth.workspaceId;const input=ChannelAlertSettingsInput.parse(request.body);
    if(input.webhookUrl){const issue=channelAlertUrlIssue(input.webhookUrl,urlRules());if(issue)throw new DomainError('INVALID_ALERT_URL',issue,422)}
    if(input.whatsappChannelId){const channel=await app.prisma.channel.findFirst({where:{id:input.whatsappChannelId,workspaceId,provider:'baileys',archivedAt:null},select:{id:true}});if(!channel)throw new DomainError('ALERT_CHANNEL_INVALID','Escolha um número de WhatsApp deste workspace para enviar o aviso.',422)}
    const current=await find(workspaceId);const secret=current?undefined:newAlertSecret();
    const data={enabled:input.enabled,webhookUrl:input.webhookUrl,whatsappPhone:input.whatsappPhone,whatsappChannelId:input.whatsappPhone?input.whatsappChannelId:null};
    const row=await app.prisma.channelAlertSettings.upsert({where:{workspaceId},create:{workspaceId,...data,secretEncrypted:encryptWebhookSecret(secret??newAlertSecret())},update:data});
    await audit(app.prisma,{workspaceId,actorId:request.auth.userId,action:'channel_alerts.updated',targetType:'ChannelAlertSettings',targetId:workspaceId,changes:{enabled:data.enabled,webhook:Boolean(data.webhookUrl),whatsapp:Boolean(data.whatsappPhone)}});
    return view(row,secret);
  });

  app.post('/v1/settings/channel-alerts/secret',guard,async request=>{
    const workspaceId=request.auth.workspaceId;const secret=newAlertSecret();
    const row=await app.prisma.channelAlertSettings.upsert({where:{workspaceId},create:{workspaceId,secretEncrypted:encryptWebhookSecret(secret)},update:{secretEncrypted:encryptWebhookSecret(secret)}});
    await audit(app.prisma,{workspaceId,actorId:request.auth.userId,action:'channel_alerts.secret_rotated',targetType:'ChannelAlertSettings',targetId:workspaceId});
    return view(row,secret);
  });

  app.post('/v1/settings/channel-alerts/test',guard,async request=>{
    const workspaceId=request.auth.workspaceId;const row=await find(workspaceId);
    if(!row||(!row.webhookUrl&&!row.whatsappPhone))throw new DomainError('ALERTS_NOT_CONFIGURED','Salve uma URL de webhook ou um telefone antes de testar.',422);
    const result:ChannelAlertLastResult={event:'channel.test',at:new Date().toISOString()};
    if(row.webhookUrl){
      try{const sent=await deliverChannelAlert(row.webhookUrl,decryptWebhookSecret(row.secretEncrypted),{event:'channel.test',workspaceId,channel:{id:'test',name:'Teste',phone:null},status:'TEST',reason:null,occurredAt:result.at});result.webhook={ok:sent.ok,status:sent.status,...(sent.ok?{}:{error:`O servidor respondeu ${sent.status}.`})}}
      catch(error){result.webhook={ok:false,error:error instanceof Error&&error.name==='TimeoutError'?'Sem resposta em 10 s.':error instanceof Error&&/permitid|URL/.test(error.message)?error.message:'Não foi possível conectar ao endereço.'}}
    }
    if(row.whatsappPhone){
      const channel=row.whatsappChannelId?await app.prisma.channel.findFirst({where:{id:row.whatsappChannelId,workspaceId,archivedAt:null},select:{id:true,status:true}}):null;
      if(channel?.status==='CONNECTED'){await app.prisma.outboxEvent.create({data:{workspaceId,aggregate:'ChannelAlertSettings',aggregateId:workspaceId,type:'notification.send.requested',payload:{channelId:channel.id,phone:row.whatsappPhone,text:'✅ Zuno Flow: teste do aviso de conexão. Se você recebeu esta mensagem, os alertas por WhatsApp estão funcionando.'}}});result.whatsapp={ok:true}}
      else result.whatsapp={ok:false,error:'O número escolhido para enviar o aviso não está conectado.'};
    }
    await app.prisma.channelAlertSettings.update({where:{workspaceId},data:{lastResult:result as unknown as Prisma.InputJsonValue}});
    await audit(app.prisma,{workspaceId,actorId:request.auth.userId,action:'channel_alerts.tested',targetType:'ChannelAlertSettings',targetId:workspaceId,changes:{webhook:result.webhook?.ok??null,whatsapp:result.whatsapp?.ok??null}});
    return result;
  });
};
