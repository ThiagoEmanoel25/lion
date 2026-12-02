import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { ffmpegToOpus, isOggOpus, VOICE_NOTE_MIMETYPE, voiceNotePreparer } from './voice-note.js';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const mp3 = () => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1']);

describe('voiceNotePreparer', () => {
  it('não mexe em áudio que não é nota de voz nem em outros tipos', async () => {
    const convert = vi.fn();
    const prepare = voiceNotePreparer(convert, vi.fn());
    const audio = { audio: { url: 'https://x/a.mp3' }, ptt: false };
    expect(await prepare(audio)).toBe(audio);
    expect(await prepare({ text: 'oi' })).toEqual({ text: 'oi' });
    expect(convert).not.toHaveBeenCalled();
  });

  it('baixa, converte uma vez por URL (cache) e marca o mimetype de nota de voz', async () => {
    const fetcher = vi.fn(async () => Buffer.from('ID3 mp3 data'));
    const convert = vi.fn(async () => Buffer.from('OggS converted'));
    const prepare = voiceNotePreparer(convert, fetcher);
    const first = await prepare({ audio: { url: 'https://cdn/a' }, ptt: true });
    const second = await prepare({ audio: { url: 'https://cdn/a' }, ptt: true });
    expect(first).toMatchObject({ audio: Buffer.from('OggS converted'), mimetype: VOICE_NOTE_MIMETYPE, ptt: true });
    expect(second.audio).toEqual(first.audio);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(convert).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!hasFfmpeg)('converte MP3 real em OGG/Opus com o ffmpeg', async () => {
    const source = mp3();
    expect(isOggOpus(source)).toBe(false);
    const out = await ffmpegToOpus(source);
    expect(isOggOpus(out)).toBe(true);
    const prepare = voiceNotePreparer();
    const again = await prepare({ audio: out, ptt: true });
    expect(again.audio).toBe(out); // já é OGG/Opus: não converte de novo
  });
});
