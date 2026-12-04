import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {createSseParser,isNearBottom,chatErrorView,showCounter,type SseEvent} from './chat-core';
import {Markdown,parseInline,parseMarkdown,safeHref} from './markdown';

const html=(text:string)=>renderToStaticMarkup(createElement(MemoryRouter,null,createElement(Markdown,{text})));

describe('assistente: parser SSE',()=>{
  it('remonta eventos quebrados entre chunks (inclusive no meio do JSON e do \\r\\n)',()=>{
    const out:SseEvent[]=[];const p=createSseParser(e=>out.push(e));
    const stream='event: start\r\ndata: {"messageId":"m1"}\r\n\r\nevent: tool\ndata: {"name":"stats","label":"Consultando","status":"running"}\n\nevent: delta\ndata: {"text":"Olá, "}\n\n: ping\n\nevent: delta\ndata: {"text":"mundo"}\n\nevent: done\ndata: {"messageId":"m2","content":"Olá, mundo"}\n\n';
    for(let i=0;i<stream.length;i+=3)p.push(stream.slice(i,i+3));
    p.end();
    expect(out.map(e=>e.event)).toEqual(['start','tool','delta','delta','done']);
    expect(out.filter(e=>e.event==='delta').map(e=>(JSON.parse(e.data) as {text:string}).text).join('')).toBe('Olá, mundo');
  });
  it('junta várias linhas data: e entrega o último evento sem linha em branco no end()',()=>{
    const out:SseEvent[]=[];const p=createSseParser(e=>out.push(e));
    p.push('data: a\ndata: b\n\nevent: error\ndata: {"code":"TIMEOUT"}');
    expect(out).toEqual([{event:'message',data:'a\nb'}]);
    p.end();expect(out[1]).toEqual({event:'error',data:'{"code":"TIMEOUT"}'});
  });
});

describe('assistente: markdown seguro',()=>{
  it('bloqueia javascript:, data: e //host; aceita http(s) e caminho interno',()=>{
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    expect(safeHref('//evil.com')).toBeNull();
    expect(safeHref('/playbooks/1/editor')).toEqual({href:'/playbooks/1/editor',internal:true});
    expect(safeHref('https://openai.com')).toEqual({href:'https://openai.com',internal:false});
    const h=html('[clique](javascript:alert(1)) e [ok](https://x.com)');
    expect(h).not.toContain('javascript:');expect(h).toContain('clique');
    expect(h).toContain('href="https://x.com" target="_blank" rel="noopener noreferrer"');
  });
  it('escapa HTML vindo da IA',()=>{
    const h=html('<img src=x onerror=alert(1)> **<b>oi</b>** `<script>`');
    expect(h).not.toContain('<img');expect(h).not.toContain('<script>');expect(h).not.toContain('<b>oi');
    expect(h).toContain('&lt;img');expect(h).toContain('<strong>&lt;b&gt;oi&lt;/b&gt;</strong>');expect(h).toContain('<code>&lt;script&gt;</code>');
  });
  it('parágrafos, negrito, listas, código, link interno e tabela',()=>{
    expect(parseInline('a **b** `c`')).toEqual([{t:'text',v:'a '},{t:'bold',v:[{t:'text',v:'b'}]},{t:'text',v:' '},{t:'code',v:'c'}]);
    const blocks=parseMarkdown('Oi\n\n- um\n- dois\n\n1. x\n2. y\n\n| A | B |\n|---|---|\n| 1 | 2 |');
    expect(blocks.map(b=>b.t)).toEqual(['p','ul','ol','table']);
    const h=html('Veja [o fluxo](/playbooks/abc/editor)');
    expect(h).toContain('<a href="/playbooks/abc/editor" data-discover="true">o fluxo</a>');
    expect(html('| A | B |\n|---|---|\n| 1 | 2 |')).toContain('<td>2</td>');
  });
});

describe('assistente: auto-scroll e erros',()=>{
  it('só rola sozinho quando está no fim (com folga)',()=>{
    expect(isNearBottom({scrollTop:600,scrollHeight:1000,clientHeight:400})).toBe(true);
    expect(isNearBottom({scrollTop:560,scrollHeight:1000,clientHeight:400})).toBe(true);
    expect(isNearBottom({scrollTop:300,scrollHeight:1000,clientHeight:400})).toBe(false);
  });
  it('mapeia códigos para mensagens claras; NEEDS_KEY aponta para Configurações',()=>{
    expect(chatErrorView('NEEDS_KEY').link).toEqual({label:'Abrir Configurações → Inteligência artificial',href:'/settings?tab=ai'});
    expect(chatErrorView('RATE_LIMITED').text).toMatch(/Aguarde um minuto/);
    expect(chatErrorView('TIMEOUT').text).toMatch(/demorou demais/);
    expect(chatErrorView('NETWORK').text).toMatch(/Sem conexão/);
    expect(chatErrorView('OUTRO','Mensagem do servidor').text).toBe('Mensagem do servidor');
    expect(chatErrorView('OUTRO').text).toMatch(/Não foi possível/);
  });
  it('contador só perto de 4000',()=>{expect(showCounter(3599)).toBe(false);expect(showCounter(3600)).toBe(true)});
});
