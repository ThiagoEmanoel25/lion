/* Tema claro/escuro: preferência salva em localStorage; 'system' segue o sistema operacional. public/theme-init.js aplica antes da primeira pintura. */
export type ThemePreference='system'|'light'|'dark';
export type Theme='light'|'dark';
export const THEME_KEY='zuno.theme';
export const THEME_ORDER:ThemePreference[]=['system','light','dark'];
export const THEME_LABELS:Record<ThemePreference,string>={system:'Sistema',light:'Claro',dark:'Escuro'};
type Store=Pick<Storage,'getItem'|'setItem'>;
const QUERY='(prefers-color-scheme: dark)';

function store():Store|null{try{return typeof localStorage==='undefined'?null:localStorage}catch{return null}}
export function readPreference(storage:Store|null=store()):ThemePreference{
  try{const value=storage?.getItem(THEME_KEY);return value==='light'||value==='dark'?value:'system'}catch{return 'system'}
}
export function resolveTheme(preference:ThemePreference,systemDark:boolean):Theme{return preference==='system'?(systemDark?'dark':'light'):preference}
export function nextPreference(preference:ThemePreference):ThemePreference{return THEME_ORDER[(THEME_ORDER.indexOf(preference)+1)%THEME_ORDER.length]}
function systemDark(){return typeof matchMedia==='function'&&matchMedia(QUERY).matches}
export function applyTheme(preference:ThemePreference,root:HTMLElement=document.documentElement,dark=systemDark()){
  const theme=resolveTheme(preference,dark);root.dataset.theme=theme;root.style.colorScheme=theme;return theme;
}
export function setPreference(preference:ThemePreference,storage:Store|null=store()){
  try{if(preference==='system')(storage as Storage|null)?.removeItem?.(THEME_KEY);else storage?.setItem(THEME_KEY,preference)}catch{/* modo privado: só aplica */}
  return applyTheme(preference);
}
/** Reaplica quando o sistema muda de claro/escuro e a preferência é 'system'. Retorna a função de limpeza. */
export function watchSystemTheme(getPreference:()=>ThemePreference=readPreference){
  if(typeof matchMedia!=='function')return ()=>{};
  const media=matchMedia(QUERY);const onChange=()=>{if(getPreference()==='system')applyTheme('system',document.documentElement,media.matches)};
  media.addEventListener('change',onChange);return ()=>media.removeEventListener('change',onChange);
}
