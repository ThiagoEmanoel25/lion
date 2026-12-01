import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import Fastify from 'fastify';
import {describe,expect,it} from 'vitest';
import {channelAlertUrlIssue,ChannelAlertSettingsInput} from '@nexo/contracts';
import errors from '../../core/errors.js';
import {assertPublicDestination,deliverChannelAlert,signChannelAlert} from './logic.js';
import {channelAlertRoutes} from './routes.js';
process.env.FIELD_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');

describe('channel alert URL (SSRF)',()=>{
  it('aceita https público e recusa local, privado, credenciais e IP disfarçado',()=>{
    expect(channelAlertUrlIssue('https://hooks.example.com/zuno',{production:true})).toBeNull();
    for(const url of ['https://localhost/x','https://127.0.0.1/x','https://10.1.2.3/x','https://192.168.0.5/x','https://172.20.0.1/x','https://169.254.169.254/latest','https://[::1]/x','https://[fd00::1]/x','https://2130706433/x','https://0x7f.1/x','https://api.internal/x','https://u:p@example.com/x','ftp://example.com/x','não é url'])expect(channelAlertUrlIssue(url,{production:true}),url).not.toBeNull();
  });
  it('exige https em produção e permite rede local só com opt-in fora de produção',()=>{
    expect(channelAlertUrlIssue('http://example.com/x',{production:true})).toMatch(/https/);
    expect(channelAlertUrlIssue('http://example.com/x',{production:false})).toBeNull();
    expect(channelAlertUrlIssue('http://127.0.0.1:9/x',{allowPrivate:true})).toBeNull();
  });
  it('recusa nome público que resolve para IP privado',async()=>{
    await expect(assertPublicDestination('https://evil.example.com/x',{production:true,allowPrivate:false},async()=>[{address:'10.0.0.8'}])).rejects.toThrow(/privada/);
    await expect(assertPublicDestination('https://ok.example.com/x',{production:true,allowPrivate:false},async()=>[{address:'93.184.216.34'}])).resolves.toBeUndefined();
  });
  it('valida o formulário: telefone E.164 e canal obrigatório com telefone',()=>{
    expect(ChannelAlertSettingsInput.safeParse({enabled:true,webhookUrl:'',whatsappPhone:null,whatsappChannelId:null}).success).toBe(false);
    expect(ChannelAlertSettingsInput.safeParse({enabled:true,webhookUrl:null,whatsappPhone:'11999',whatsappChannelId:'c1'}).success).toBe(false);
    expect(ChannelAlertSettingsInput.safeParse({enabled:true,webhookUrl:null,whatsappPhone:'+5511999998888',whatsappChannelId:null}).success).toBe(false);
    expect(ChannelAlertSettingsInput.parse({enabled:true,webhookUrl:'',whatsappPhone:'+5511999998888',whatsappChannelId:'c1'}).webhookUrl).toBeNull();
  });
});

describe('channel alert delivery',()=>{
  it('assina sha256=HMAC(secret, `${timestamp}.${body}`) e entrega ao servidor local sem seguir redirect',async()=>{
    const got:{headers:Record<string,unknown>;body:string}[]=[];
    const server=createServer((req,res)=>{let body='';req.on('data',c=>{body+=c});req.on('end',()=>{got.push({headers:req.headers,body});if(req.url==='/redirect'){res.writeHead(302,{location:'http://127.0.0.1:1/'});res.end();return}res.writeHead(204);res.end()})});
    await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as AddressInfo).port;
    try{
      const payload={event:'channel.test' as const,workspaceId:'w1',channel:{id:'c1',name:'Vendas',phone:'+5511999998888'},status:'TEST',reason:null,occurredAt:'2026-12-01T12:00:00.000Z'};
      const result=await deliverChannelAlert(`http://127.0.0.1:${port}/hook`,'whsec_x',payload,{rules:{production:false,allowPrivate:true},now:()=>1_764_590_400_000});
      expect(result).toEqual({ok:true,status:204});
      expect(got[0]!.headers['x-zuno-event']).toBe('channel.test');
      expect(got[0]!.headers['x-zuno-timestamp']).toBe('1764590400');
      expect(got[0]!.headers['x-zuno-signature']).toBe(signChannelAlert('whsec_x','1764590400',got[0]!.body));
      expect(JSON.parse(got[0]!.body)).toEqual(payload);
      const redirected=await deliverChannelAlert(`http://127.0.0.1:${port}/redirect`,'whsec_x',payload,{rules:{production:false,allowPrivate:true}});
      expect(redirected.ok).toBe(false);expect(got).toHaveLength(2);
      await expect(deliverChannelAlert(`http://127.0.0.1:${port}/hook`,'whsec_x',payload,{rules:{production:false,allowPrivate:false}})).rejects.toThrow(/privada/);
    }finally{server.close()}
  });
});

describe('channel alert routes',()=>{
  async function build(role='ADMIN'){
    let row:any=null;const audits:any[]=[];const outbox:any[]=[];
    const prisma:any={channelAlertSettings:{findUnique:async()=>row,upsert:async({create,update}:any)=>(row=row?{...row,...update}:{...create,lastResult:null}),update:async({data}:any)=>(row={...row,...data})},channel:{findFirst:async({where}:any)=>where.id==='c1'&&where.workspaceId==='w1'?{id:'c1',status:'DISCONNECTED'}:null},outboxEvent:{create:async({data}:any)=>outbox.push(data)},auditLog:{create:async({data}:any)=>audits.push(data)}};
    const app=Fastify();app.decorate('prisma',prisma);app.decorate('requirePermission',((permission:string)=>async(request:any,reply:any)=>{request.auth={workspaceId:'w1',userId:'u1',role};if(permission==='channel.manage'&&role!=='ADMIN')return reply.status(403).send({code:'FORBIDDEN'})}) as never);
    await app.register(errors);await app.register(channelAlertRoutes);return {app,audits,outbox,get row(){return row}};
  }
  it('salva, mostra o segredo só uma vez e recusa URL privada',async()=>{
    const t=await build();
    const bad=await t.app.inject({method:'PUT',url:'/v1/settings/channel-alerts',payload:{enabled:true,webhookUrl:'https://192.168.1.10/hook',whatsappPhone:null,whatsappChannelId:null}});
    expect(bad.statusCode).toBe(422);expect(bad.json().code).toBe('INVALID_ALERT_URL');
    const saved=(await t.app.inject({method:'PUT',url:'/v1/settings/channel-alerts',payload:{enabled:true,webhookUrl:'https://hooks.example.com/x',whatsappPhone:'+5511999998888',whatsappChannelId:'c1'}})).json();
    expect(saved.secret).toMatch(/^whsec_/);expect(saved.secretLast4).toBe(saved.secret.slice(-4));
    expect(t.row.secretEncrypted).not.toContain(saved.secret);
    const again=(await t.app.inject({method:'GET',url:'/v1/settings/channel-alerts'})).json();
    expect(again).not.toHaveProperty('secret');expect(again.webhookUrl).toBe('https://hooks.example.com/x');
    const rotated=(await t.app.inject({method:'POST',url:'/v1/settings/channel-alerts/secret'})).json();
    expect(rotated.secret).not.toBe(saved.secret);expect(t.audits.map(a=>a.action)).toEqual(['channel_alerts.updated','channel_alerts.secret_rotated']);
    expect((await t.app.inject({method:'PUT',url:'/v1/settings/channel-alerts',payload:{enabled:true,webhookUrl:null,whatsappPhone:'+5511999998888',whatsappChannelId:'outro'}})).json().code).toBe('ALERT_CHANNEL_INVALID');
    await t.app.close();
  });
  it('teste com canal de envio desconectado registra a falha do WhatsApp e não enfileira',async()=>{
    const t=await build();
    await t.app.inject({method:'PUT',url:'/v1/settings/channel-alerts',payload:{enabled:true,webhookUrl:null,whatsappPhone:'+5511999998888',whatsappChannelId:'c1'}});
    const result=(await t.app.inject({method:'POST',url:'/v1/settings/channel-alerts/test'})).json();
    expect(result.whatsapp).toEqual({ok:false,error:expect.stringMatching(/não está conectado/)});expect(t.outbox).toHaveLength(0);expect(t.row.lastResult.event).toBe('channel.test');
    await t.app.close();
  });
  it('exige permissão de gerência de canais',async()=>{const t=await build('AGENT');expect((await t.app.inject({method:'GET',url:'/v1/settings/channel-alerts'})).statusCode).toBe(403);await t.app.close()});
});
