# Voice messages

Hold the microphone in a chat to record, release to send. Works in every 1:1 chat; in an agent chat the recording is also transcribed so the agent can answer it.

```
record (expo-audio) → POST /chats/:id/voice → R2 (private) + room message
  → agent chats only: ChatRoom.alarm() → transcription → agent reply
```

There are no embeddings: the agent reads the transcript as a normal turn of the chat, and nothing searches old recordings.

## Backend

- **Storage.** Recordings live in the private bucket `siso-note-files` (binding `NOTE_FILES`) under `voice/<conversationId>/<uuid>`. No new bucket and no D1 migration: the room's `messages` table has an `audio` JSON column, which existing rooms add when they next start. The R2 key never leaves the server (`toVoiceMessage`, `lib/voice.ts`).
- **`POST /api/v1/chats/:id/voice?clientId=&duration=&waveform=`**: the body is the recording. The format comes from its first bytes (MP4/AAC, WebM, Ogg, WAV), never from the header. Limits: 8 MB, 5 minutes, 60 per 15 minutes per user. Retrying with the same `clientId` returns the first message and drops the second copy.
- **`GET /api/v1/chats/:id/messages/:messageId/audio`**: the recording, for the two people in the chat only.
- **Text.** The message's `text` is `🎤 Voice message`, so previews, notifications and older app versions work unchanged. Messages carry `audio: { duration, waveform, transcription, transcriptionStatus, … }`.
- **Live updates.** A finished transcript is broadcast as `message.voice`, and `room.ready` carries recent ones as `voiceUpdates` for devices that were offline.
- **Deletion.** Deleting the message, the chat, the agent or an account deletes the recordings too.

## Transcription

- **Agent chats only.** Recordings between two people never go to an AI provider; their `transcriptionStatus` is `null`.
- `lib/transcription.ts` sends the file to OpenRouter (`/audio/transcriptions`, `openai/whisper-large-v3-turbo`), with at most 2 attempts and 45 seconds in total. It needs `OPENROUTER_API_KEY`, like the replies.
- It runs in `ChatRoom.alarm()` after the reply limit and monthly limit checks, so a user over a limit costs nothing. The agent sees `(voice message, transcribed) <text>`.
- **Cost** is an `agent_model_calls` row with `call_index` 0 ("Transcription" in the admin Costs tab) and counts toward the monthly limit. The run trace has a `transcription` step.
- **Failure** is saved as `failed` and not paid for again. If that message is all there is to answer, the agent says it could not make it out.

## Client

- The recorder and bubble come from `@kesha-antonov/react-native-chat` 7.8 (`audioRecording`, `VoiceMessageView`): slide left to cancel, slide up to lock.
- `lib/voice-files.ts` (`.web.ts`) keeps the recording until it is uploaded and caches downloads. A failed send keeps its recording, so Retry in the long-press menu works until the app is closed.
- `lib/voice-player.ts` is one shared player, so starting a message stops the other. `components/voice-note.tsx` is the bubble, with the transcript under it.
- **Web format.** Browsers record WebM by default, which iPhones cannot play, so `voice-files.web.ts` asks for AAC in MP4 where the browser supports it. Firefox does not, so its recordings may not play on iPhones.
- **Web recorder alias.** react-native-chat 7.8.0 calls `new AudioModule.AudioRecorder()`, but expo-audio names that class `AudioRecorderWeb` on the web, so every take failed. `voice-files.web.ts` adds the missing name. Remove it once the library handles this.
- On wide web screens the library clips the right edge of the large record circle. It is only cosmetic.

## Trying it locally

`bun backend` and the `client-web-local-api-8082` launch configuration (web on port 8082 against the local Worker). Without `OPENROUTER_API_KEY` in `siso-backend/.dev.vars`, sending and playing work, but there is no transcript and the agent answers with its apology.

## Releasing

1. Deploy the backend (no migration), then the web client.
2. Phones need a new **1.5.0** build: the microphone permission is native configuration, so this cannot go out as an OTA update to 1.4.0.
