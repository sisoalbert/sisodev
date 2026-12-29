import { type ChimeKind, renderChime } from '@/lib/chat-chime';

/**
 * Chat chimes on the web: `lib/chat-chime.ts` rendered into a Web Audio buffer, so no file or
 * package is needed. Every failure is swallowed: a missing chime must never break chat.
 */

type AudioContextConstructor = typeof AudioContext;

let context: AudioContext | null = null;
const buffers = new Map<ChimeKind, AudioBuffer>();

function getContext(): AudioContext | null {
  if (context) return context;
  if (typeof window === 'undefined') return null;
  const Ctor: AudioContextConstructor | undefined =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
  if (!Ctor) return null;
  context = new Ctor();
  return context;
}

function getBuffer(ctx: AudioContext, kind: ChimeKind): AudioBuffer {
  let buffer = buffers.get(kind);
  if (!buffer) {
    const samples = renderChime(kind, ctx.sampleRate);
    buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buffer.copyToChannel(samples, 0);
    buffers.set(kind, buffer);
  }
  return buffer;
}

/** Browsers have no audio session to switch; these match the native file. */
export async function enterVoiceAudioMode(): Promise<void> {}
export function restoreChatAudioMode(): void {}

/** Creates the audio context and renders the chimes ahead of time. */
export function preloadChatSounds(): void {
  try {
    const ctx = getContext();
    if (!ctx) return;
    getBuffer(ctx, 'send');
    getBuffer(ctx, 'receive');
  } catch {
    // Ignore: no audio on this browser.
  }
}

export function playChatSound(kind: ChimeKind): void {
  try {
    const ctx = getContext();
    if (!ctx) return;
    // Browsers start the context suspended until the page has had a user gesture; resuming then
    // works, and before that the chime is skipped (the browser's autoplay rule).
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const source = ctx.createBufferSource();
    source.buffer = getBuffer(ctx, kind);
    source.connect(ctx.destination);
    source.start();
  } catch {
    // Ignore audio errors.
  }
}
