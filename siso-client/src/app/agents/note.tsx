import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import { ReadOnlyText } from '@/components/notes/read-only-text';
import { Pressable } from '@/components/pressable';
import { DANGER, HeaderButton, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { type AgentNote, getAgentNote } from '@/lib/agent-notes-api';
import { copyTextToClipboard } from '@/lib/clipboard';
import { haptic } from '@/lib/haptics';
import { markdownToPlainText } from '@/lib/markdown-text';
import { formatReminderTime } from '@/lib/reminder-format';
import { shareNote } from '@/lib/share';
import { useAgentNotesStore } from '@/store/agent-notes-store';

/** An AI model wrote this text, so its images are dropped: drawing one would call a web address. */
function withoutImages(markdown: string): string {
  return markdown.replace(/!(?=\[)/g, '').replace(/<img\b[^>]*>/gi, '');
}

function ActionButton({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon: SymbolViewProps['name'];
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      <SymbolView name={icon} size={18} tintColor={theme.text} />
      <ThemedText type="smallBold">{label}</ThemedText>
    </Pressable>
  );
}

/** A note one of your AI agents wrote (`/agents/note?id=…`). Read-only: ask the agent to change it. */
export default function AgentNoteScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const removeNote = useAgentNotesStore((state) => state.remove);

  const [note, setNote] = useState<AgentNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** Bumped by "Try again". */
  const [loadKey, setLoadKey] = useState(0);

  // On every focus, so it is current again after the agent changed it.
  useFocusEffect(
    useCallback(() => {
      if (!session || !id) return;
      let cancelled = false;
      getAgentNote(session, id)
        .then((loaded) => {
          if (cancelled) return;
          setNote(loaded);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load this note');
        });
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- loadKey only asks for another load
    }, [session, id, loadKey])
  );

  const handleCopy = () => {
    if (!note) return;
    copyTextToClipboard(markdownToPlainText(note.content));
    haptic('success');
    setCopied(true);
  };

  const handleShare = async () => {
    if (!note) return;
    try {
      await shareNote(note.title, markdownToPlainText(note.content));
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Could not share this note');
    }
  };

  const handleDelete = async () => {
    if (!session || !id || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await removeNote(session, id);
      haptic('success');
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/notes');
      }
    } catch (e) {
      haptic('error');
      setDeleteError(e instanceof Error ? e.message : 'Could not delete the note');
      setDeleting(false);
    }
  };

  return (
    <View style={styles.screen}>
      <SubPage
        title={note?.title ?? 'Agent note'}
        backHref="/notes"
        headerAction={
          note ? (
            <HeaderButton
              accessibilityLabel="Delete note"
              onPress={() => {
                setDeleteError(null);
                setConfirmingDelete(true);
              }}>
              <SymbolView
                name={{ ios: 'trash', android: 'delete', web: 'delete' }}
                size={18}
                tintColor={DANGER}
                weight="medium"
              />
            </HeaderButton>
          ) : undefined
        }>
        {error ? (
          <View style={styles.centered}>
            <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
              {error}
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setError(null);
                setLoadKey((key) => key + 1);
              }}
              style={[styles.retryButton, { borderColor: theme.text }]}>
              <ThemedText type="smallBold">Try again</ThemedText>
            </Pressable>
          </View>
        ) : null}

        {!note && !error ? <ActivityIndicator color={theme.text} style={styles.centered} /> : null}

        {note ? (
          <>
            <View style={styles.byline}>
              <AgentAvatar color={note.agent.color} eyes={note.agent.eyes} size={44} />
              <View style={styles.bylineText}>
                <ThemedText type="smallBold">Written by {note.agent.name}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  Updated {formatReminderTime(new Date(note.updatedAt))}. Ask {note.agent.name} in
                  chat to change it.
                </ThemedText>
              </View>
            </View>

            <View style={styles.actions}>
              <ActionButton
                label={copied ? 'Copied' : 'Copy'}
                icon={{ ios: 'doc.on.doc', android: 'content_copy', web: 'content_copy' }}
                onPress={handleCopy}
              />
              <ActionButton
                label="Share"
                icon={{ ios: 'square.and.arrow.up', android: 'share', web: 'share' }}
                onPress={() => void handleShare()}
              />
            </View>

            <ReadOnlyText
              markdown={withoutImages(note.content)}
              fontSize={16}
              lineHeight={25}
              color={theme.text}
              variant="document"
              blockGap={12}
            />
          </>
        ) : null}
      </SubPage>

      {confirmingDelete ? (
        <ConfirmDeleteDialog
          title="Delete this note?"
          message={`It is deleted for you and ${note?.agent.name ?? 'the agent'}. This cannot be undone.`}
          deleting={deleting}
          error={deleteError}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => void handleDelete()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  byline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  bylineText: {
    flex: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: Spacing.three,
    paddingVertical: 10,
  },
  retryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
