import { type AudioPlayer, createAudioPlayer } from 'expo-audio';
import { create } from 'zustand';

import { enterVoiceAudioMode, restoreChatAudioMode } from '@/lib/chat-sounds';

/**
 * Plays voice messages, one at a time for the whole app, so starting one stops the other. The
 * player is only created once a message is played: a long chat does not open a file per bubble.
 */
type VoicePlayerState = {
  /** The voice message that is loaded, by `voiceFileKey`. */
  key: string | null;
  phase: 'idle' | 'loading' | 'playing' | 'paused';
  /** Seconds. */
  currentTime: number;
};

const IDLE: VoicePlayerState = { key: null, phase: 'idle', currentTime: 0 };

export const useVoicePlayer = create<VoicePlayerState>(() => IDLE);

let player: AudioPlayer | null = null;
let subscription: { remove: () => void } | null = null;

function releasePlayer(): void {
  subscription?.remove();
  subscription = null;
  try {
    player?.pause();
    player?.remove();
  } catch {
    // Already released.
  }
  player = null;
}

/** Stops and forgets the current message. A recording about to start sets its own audio mode. */
export function stopVoice({ forRecording = false } = {}): void {
  const wasLoaded = player !== null;
  releasePlayer();
  useVoicePlayer.setState(IDLE);
  if (wasLoaded && !forRecording) {
    restoreChatAudioMode();
  }
}

/**
 * Play / pause button. `load` finds or downloads the recording. Throws when it cannot be loaded or
 * played, so the caller can say so.
 */
export async function toggleVoice(key: string, load: () => Promise<string>): Promise<void> {
  const state = useVoicePlayer.getState();
  if (state.key === key && state.phase === 'loading') {
    return;
  }
  if (state.key === key && player) {
    if (state.phase === 'playing') {
      player.pause();
      useVoicePlayer.setState({ phase: 'paused' });
    } else {
      player.play();
      useVoicePlayer.setState({ phase: 'playing' });
    }
    return;
  }

  releasePlayer();
  const loading: VoicePlayerState = { key, phase: 'loading', currentTime: 0 };
  useVoicePlayer.setState(loading, true);
  // False once another message was started, or this one stopped, while it loaded.
  const isCurrent = () => useVoicePlayer.getState() === loading;
  try {
    const uri = await load();
    if (!isCurrent()) return;
    await enterVoiceAudioMode();
    if (!isCurrent()) return;

    const next = createAudioPlayer({ uri }, { updateInterval: 100 });
    player = next;
    subscription = next.addListener('playbackStatusUpdate', (status) => {
      if (player !== next) return;
      if (status.didJustFinish) {
        stopVoice();
      } else if (status.error) {
        // Mostly a browser that wants another tap before it plays sound.
        useVoicePlayer.setState({ phase: 'paused' });
      } else if (status.playing) {
        useVoicePlayer.setState({ currentTime: status.currentTime });
      }
    });
    next.play();
    useVoicePlayer.setState({ phase: 'playing' });
  } catch (error) {
    if (isCurrent()) {
      stopVoice();
    }
    throw error;
  }
}

export function seekVoice(key: string, seconds: number): void {
  if (useVoicePlayer.getState().key !== key || !player) {
    return;
  }
  void player.seekTo(seconds).catch(() => undefined);
  useVoicePlayer.setState({ currentTime: seconds });
}
