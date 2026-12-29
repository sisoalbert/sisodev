import { VoiceMessageView } from '@kesha-antonov/react-native-chat';
import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import type { VoiceMessage } from '@/lib/chat-api';
import { haptic } from '@/lib/haptics';
import { seekVoice, toggleVoice, useVoicePlayer } from '@/lib/voice-player';

type VoiceNoteProps = {
  /** `voiceFileKey` of the message. */
  fileKey: string;
  audio: VoiceMessage;
  position: 'left' | 'right';
  /** Finds or downloads the recording. */
  load: () => Promise<string>;
  onError: (message: string) => void;
};

/**
 * A voice message: the chat library's bubble around our own player (lib/voice-player.ts), because
 * the recordings are private and need the session token to download. In agent chats what the agent
 * heard is shown below it, with a button to hide it.
 */
export function VoiceNote({ fileKey, audio, position, load, onError }: VoiceNoteProps) {
  const [isTextOpen, setIsTextOpen] = useState(true);
  const phase = useVoicePlayer((state) => (state.key === fileKey ? state.phase : 'idle'));
  const currentTime = useVoicePlayer((state) =>
    state.key === fileKey ? state.currentTime : undefined
  );
  const { transcription, transcriptionStatus } = audio;
  const text =
    transcriptionStatus === 'failed' ? 'Could not be transcribed' : (transcription ?? 'Transcribing…');

  return (
    <VoiceMessageView
      position={position}
      waveform={audio.waveform}
      duration={audio.duration}
      currentTime={currentTime}
      isPlaying={phase === 'playing' || phase === 'loading'}
      accessibilityLabel={phase === 'playing' ? 'Pause voice message' : 'Play voice message'}
      onPress={() => {
        haptic('tap');
        toggleVoice(fileKey, load).catch(() => onError('Could not play the voice message.'));
      }}
      onSeek={phase === 'playing' || phase === 'paused' ? (at) => seekVoice(fileKey, at) : undefined}
      transcription={
        transcriptionStatus === null
          ? undefined
          : {
              isOpen: isTextOpen,
              isLoading: transcriptionStatus === 'pending',
              onPress: () => setIsTextOpen((open) => !open),
              accessibilityLabel: isTextOpen ? 'Hide transcript' : 'Show transcript',
              renderContent: (color) => (
                <Text style={[styles.text, { color }, transcription === null && styles.status]}>
                  {text}
                </Text>
              ),
            }
      }
    />
  );
}

const styles = StyleSheet.create({
  text: {
    fontSize: 15,
    lineHeight: 20,
  },
  status: {
    fontStyle: 'italic',
    opacity: 0.8,
  },
});
