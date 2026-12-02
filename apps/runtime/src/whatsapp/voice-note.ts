import { spawn } from 'node:child_process';

/** Nota de voz no WhatsApp precisa ser OGG/Opus; MP3/M4A marcados como nota de voz chegam "com algo errado com o arquivo". */
export const VOICE_NOTE_MIMETYPE = 'audio/ogg; codecs=opus';
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const CONVERT_TIMEOUT_MS = 30_000;
const CACHE_MAX = 64;

export const isOggOpus = (data: Buffer) => data.length > 36 && data.subarray(0, 4).toString('latin1') === 'OggS' && data.includes(Buffer.from('OpusHead'));

type Converter = (input: Buffer) => Promise<Buffer>;
type Fetcher = (url: string) => Promise<Buffer>;

export const ffmpegToOpus: Converter = input => new Promise((resolve, reject) => {
  const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '48k', '-application', 'voip', '-f', 'ogg', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const out: Buffer[] = []; const err: Buffer[] = [];
  const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('VOICE_NOTE_CONVERT_TIMEOUT')); }, CONVERT_TIMEOUT_MS);
  child.stdout.on('data', chunk => out.push(chunk));
  child.stderr.on('data', chunk => err.push(chunk));
  child.on('error', error => { clearTimeout(timer); reject(error); });
  child.on('close', code => {
    clearTimeout(timer);
    if (code === 0 && out.length) resolve(Buffer.concat(out));
    else reject(new Error(`VOICE_NOTE_CONVERT_FAILED: ${Buffer.concat(err).toString().slice(0, 200)}`));
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(input);
});

export const fetchBytes: Fetcher = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`VOICE_NOTE_FETCH_FAILED: HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > MAX_SOURCE_BYTES) throw new Error('VOICE_NOTE_TOO_LARGE');
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MAX_SOURCE_BYTES) throw new Error('VOICE_NOTE_TOO_LARGE');
  return data;
};

/**
 * Prepara o conteúdo de uma nota de voz: baixa o áudio (URL ou bytes), converte para OGG/Opus se
 * ainda não for e marca o mimetype certo. Conversões por URL ficam em cache (os fluxos repetem os mesmos áudios).
 */
export function voiceNotePreparer(convert: Converter = ffmpegToOpus, fetcher: Fetcher = fetchBytes) {
  const cache = new Map<string, Buffer>();
  return async function prepare<T extends Record<string, unknown>>(content: T): Promise<T> {
    if (!('audio' in content) || content.ptt !== true) return content;
    const source = content.audio as Buffer | { url?: unknown };
    const url = !Buffer.isBuffer(source) && typeof source?.url === 'string' ? source.url : null;
    if (url && cache.has(url)) return { ...content, audio: cache.get(url)!, mimetype: VOICE_NOTE_MIMETYPE };
    const data = Buffer.isBuffer(source) ? source : url ? await fetcher(url) : null;
    if (!data) return content;
    const voice = isOggOpus(data) ? data : await convert(data);
    if (url) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(url, voice);
    }
    return { ...content, audio: voice, mimetype: VOICE_NOTE_MIMETYPE };
  };
}
