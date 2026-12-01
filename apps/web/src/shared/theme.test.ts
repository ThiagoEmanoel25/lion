import {describe,expect,it} from 'vitest';
import {THEME_KEY,nextPreference,readPreference,resolveTheme,setPreference,applyTheme} from './theme';

function fakeStorage(){const map=new Map<string,string>();return {getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v)},removeItem:(k:string)=>{map.delete(k)},map}}
const fakeRoot=()=>({dataset:{} as Record<string,string>,style:{} as Record<string,string>}) as unknown as HTMLElement;

describe('tema',()=>{
  it('lê a preferência salva e cai em system quando ausente ou inválida',()=>{
    const s=fakeStorage();expect(readPreference(s)).toBe('system');
    s.setItem(THEME_KEY,'dark');expect(readPreference(s)).toBe('dark');
    s.setItem(THEME_KEY,'roxo');expect(readPreference(s)).toBe('system');
    expect(readPreference(null)).toBe('system');
  });
  it('resolve system pelo sistema operacional',()=>{
    expect(resolveTheme('system',true)).toBe('dark');
    expect(resolveTheme('system',false)).toBe('light');
    expect(resolveTheme('light',true)).toBe('light');
    expect(resolveTheme('dark',false)).toBe('dark');
  });
  it('cicla Sistema → Claro → Escuro',()=>{
    expect(nextPreference('system')).toBe('light');expect(nextPreference('light')).toBe('dark');expect(nextPreference('dark')).toBe('system');
  });
  it('aplica data-theme e color-scheme no elemento raiz',()=>{
    const root=fakeRoot();expect(applyTheme('system',root,true)).toBe('dark');
    expect(root.dataset.theme).toBe('dark');expect(root.style.colorScheme).toBe('dark');
    applyTheme('light',root,true);expect(root.dataset.theme).toBe('light');
  });
  it('salva claro/escuro e remove a chave em system',()=>{
    const s=fakeStorage();const doc={documentElement:fakeRoot()};(globalThis as {document?:unknown}).document=doc;
    setPreference('dark',s);expect(s.map.get(THEME_KEY)).toBe('dark');expect(doc.documentElement.dataset.theme).toBe('dark');
    setPreference('system',s);expect(s.map.has(THEME_KEY)).toBe(false);
    delete (globalThis as {document?:unknown}).document;
  });
});
