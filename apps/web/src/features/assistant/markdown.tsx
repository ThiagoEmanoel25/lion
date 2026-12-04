// Markdown mínimo e seguro: gera elementos React (nunca innerHTML). Links só http(s) ou caminhos internos "/...".
import {Fragment,type ReactNode} from 'react';
import {Link} from 'react-router-dom';

export type Inline={t:'text';v:string}|{t:'bold';v:Inline[]}|{t:'code';v:string}|{t:'link';href:string;internal:boolean;v:Inline[]};
export type Block={t:'p';v:Inline[]}|{t:'ul'|'ol';items:Inline[][]}|{t:'code';v:string}|{t:'table';head:Inline[][];rows:Inline[][][]};

export function safeHref(raw:string):{href:string;internal:boolean}|null{
  const href=raw.trim();
  if(/^\/(?!\/)/.test(href)&&!/[\s\\]/.test(href))return {href,internal:true};
  if(/^https?:\/\/[^\s]+$/i.test(href))return {href,internal:false};
  return null;
}

export function parseInline(text:string):Inline[]{
  const out:Inline[]=[];let rest=text;
  const push=(v:string)=>{if(!v)return;const last=out.at(-1);if(last?.t==='text')last.v+=v;else out.push({t:'text',v})};
  const re=/`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/;
  while(rest){
    const m=re.exec(rest);if(!m){push(rest);break}
    push(rest.slice(0,m.index));
    if(m[1]!==undefined)out.push({t:'code',v:m[1]});
    else if(m[2]!==undefined)out.push({t:'bold',v:parseInline(m[2])});
    else{const safe=safeHref(m[4]!);if(safe)out.push({t:'link',...safe,v:parseInline(m[3]!)});else push(m[3]!)}
    rest=rest.slice(m.index+m[0].length);
  }
  return out;
}

const cells=(line:string)=>line.trim().replace(/^\||\|$/g,'').split('|').map(c=>parseInline(c.trim()));
export function parseMarkdown(src:string):Block[]{
  const lines=src.replace(/\r\n?/g,'\n').split('\n');const blocks:Block[]=[];let i=0;
  while(i<lines.length){
    const line=lines[i]!;
    if(!line.trim()){i++;continue}
    if(line.trim().startsWith('```')){const code:string[]=[];i++;while(i<lines.length&&!lines[i]!.trim().startsWith('```'))code.push(lines[i++]!);i++;blocks.push({t:'code',v:code.join('\n')});continue}
    if(line.includes('|')&&/^\s*\|?\s*:?-{3,}/.test(lines[i+1]??'')){
      const head=cells(line);i+=2;const rows:Inline[][][]=[];
      while(i<lines.length&&lines[i]!.includes('|')&&lines[i]!.trim())rows.push(cells(lines[i++]!));
      blocks.push({t:'table',head,rows});continue;
    }
    const ul=/^\s*[-*]\s+(.*)$/,ol=/^\s*\d+[.)]\s+(.*)$/;
    const kind=ul.test(line)?'ul':ol.test(line)?'ol':null;
    if(kind){const re=kind==='ul'?ul:ol;const items:Inline[][]=[];while(i<lines.length&&re.test(lines[i]!))items.push(parseInline(re.exec(lines[i++]!)![1]!));blocks.push({t:kind,items});continue}
    const para:string[]=[];
    while(i<lines.length&&lines[i]!.trim()&&!ul.test(lines[i]!)&&!ol.test(lines[i]!)&&!lines[i]!.trim().startsWith('```'))para.push(lines[i++]!.replace(/^#{1,6}\s+(.*)$/,'**$1**'));
    blocks.push({t:'p',v:parseInline(para.join('\n'))});
  }
  return blocks;
}

function renderInline(nodes:Inline[],onNavigate?:()=>void):ReactNode{
  return nodes.map((n,i)=>{
    if(n.t==='text')return <Fragment key={i}>{n.v}</Fragment>;
    if(n.t==='code')return <code key={i}>{n.v}</code>;
    if(n.t==='bold')return <strong key={i}>{renderInline(n.v,onNavigate)}</strong>;
    return n.internal?<Link key={i} to={n.href} onClick={onNavigate}>{renderInline(n.v,onNavigate)}</Link>:<a key={i} href={n.href} target="_blank" rel="noopener noreferrer">{renderInline(n.v,onNavigate)}</a>;
  });
}

export function Markdown({text,onNavigate}:{text:string;onNavigate?:()=>void}){
  return <>{parseMarkdown(text).map((b,i)=>{
    if(b.t==='p')return <p key={i}>{renderInline(b.v,onNavigate)}</p>;
    if(b.t==='code')return <pre key={i}><code>{b.v}</code></pre>;
    if(b.t==='table')return <div key={i} className="assistant-table"><table><thead><tr>{b.head.map((c,j)=><th key={j}>{renderInline(c,onNavigate)}</th>)}</tr></thead><tbody>{b.rows.map((r,j)=><tr key={j}>{r.map((c,k)=><td key={k}>{renderInline(c,onNavigate)}</td>)}</tr>)}</tbody></table></div>;
    const Tag=b.t;return <Tag key={i}>{b.items.map((it,j)=><li key={j}>{renderInline(it,onNavigate)}</li>)}</Tag>;
  })}</>;
}
