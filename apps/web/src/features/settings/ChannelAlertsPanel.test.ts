import {describe,expect,it} from 'vitest';
import {channelAlertFormIssue} from './ChannelAlertsPanel';

const base={enabled:true,webhookUrl:'',whatsappPhone:'',whatsappChannelId:''};
describe('alertas de conexão: validação do formulário',()=>{
  it('aceita URL https pública',()=>{expect(channelAlertFormIssue({...base,webhookUrl:'https://hooks.example.com/x'})).toBe('')});
  it('recusa URL inválida, local ou privada com mensagem em português',()=>{
    expect(channelAlertFormIssue({...base,webhookUrl:'isso-nao-e-url'})).toMatch(/URL válida/);
    expect(channelAlertFormIssue({...base,webhookUrl:'https://localhost:3000/x'})).toMatch(/rede privada/);
    expect(channelAlertFormIssue({...base,webhookUrl:'https://10.0.0.1/x'})).toMatch(/rede privada/);
  });
  it('exige destino quando ativo e canal de envio quando há telefone',()=>{
    expect(channelAlertFormIssue(base)).toMatch(/URL do webhook ou um telefone/);
    expect(channelAlertFormIssue({...base,whatsappPhone:'11999'})).toMatch(/internacional/);
    expect(channelAlertFormIssue({...base,whatsappPhone:'+5511999998888'})).toMatch(/Escolha o número/);
    expect(channelAlertFormIssue({...base,enabled:false})).toBe('');
  });
});
