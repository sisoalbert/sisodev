import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from 'expo-audio';

import type { ChimeKind } from '@/lib/chat-chime';

/**
 * Chat chimes on iOS/Android (`expo-audio`). The WAVs are rendered from `lib/chat-chime.ts` by
 * `scripts/generate-chimes.mjs`. Every failure is swallowed: a missing chime must never break chat.
 */

const SOURCES: Record<ChimeKind, number> = {
  send: require('@/assets/sounds/chat-send.wav'),
  receive: require('@/assets/sounds/chat-receive.wav'),
};

const players: Partial<Record<ChimeKind, AudioPlayer>> = {};
let ready: Promise<boolean> | null = null;

function prepare(): Promise<boolean> {
  ready ??= setAudioModeAsync({
    // iOS: the `ambient` category, so the silent switch mutes the chime. Android: no sound when
    // the ringer is on silent or vibrate.
    playsInSilentMode: false,
    // Mix with music or a call instead of ducking or pausing it (no audio focus on Android).
    interruptionMode: 'mixWithOthers',
    shouldPlayInBackground: false,
    allowsRecording: false,
  })
    .then(() => {
      for (const kind of Object.keys(SOURCES) as ChimeKind[]) {
        players[kind] ??= createAudioPlayer(SOURCES[kind]);
      }
      return true;
    })
    .catch(() => {
      // Let a later call try again.
      ready = null;
      return false;
    });
  return ready;
}

/** Voice messages play even with the silent switch on, and pause other audio. */
export async function enterVoiceAudioMode(): Promise<void> {
  await setAudioModeAsync({
    playsInSilentMode: true,
    interruptionMode: 'doNotMix',
    shouldPlayInBackground: false,
    allowsRecording: false,
  }).catch(() => undefined);
}

/** Back to the chimes' own mode after playing or recording a voice message. */
export function restoreChatAudioMode(): void {
  ready = null;
  void prepare();
}

/** Loads the chimes ahead of time so the first one plays without delay. */
export function preloadChatSounds(): void {
  void prepare();
}

export function playChatSound(kind: ChimeKind): void {
  void prepare()
    .then((ok) => {
      const player = ok ? players[kind] : undefined;
      if (!player) return;
      // Restart from the top even if the previous chime is still playing.
      void player.seekTo(0).catch(() => undefined);
      player.play();
    })
    .catch(() => undefined);
}
