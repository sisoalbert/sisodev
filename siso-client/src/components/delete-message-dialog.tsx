import { useEffect } from 'react';
import { BackHandler, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { DANGER } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type DeleteMessageDialogProps = {
  /** The other person loses the message too (false in an agent chat, where only you read it). */
  forBoth: boolean;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

/**
 * Asks before a chat message is deleted. It opens while the message menu (a `Modal`) is still
 * closing. iOS refuses to present a second `Modal` over that, so on native this is an overlay in
 * the screen. On web the closing menu would stay on top and swallow clicks, so there it is a
 * `Modal`, which stacks above it (and handles Escape).
 */
export function DeleteMessageDialog({
  forBoth,
  deleting,
  onCancel,
  onConfirm,
}: DeleteMessageDialogProps) {
  const theme = useTheme();

  // Android's back button cancels.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!deleting) onCancel();
      return true;
    });
    return () => subscription.remove();
  }, [deleting, onCancel]);

  const content = (
    <View style={styles.overlay} accessibilityViewIsModal>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel"
        disabled={deleting}
        onPress={onCancel}
        style={[StyleSheet.absoluteFill, styles.scrim]}
      />
      <View
        role="alertdialog"
        aria-label="Delete message?"
        style={[
          styles.card,
          { backgroundColor: theme.background, borderColor: theme.backgroundSelected },
        ]}>
        <ThemedText style={styles.title}>Delete message?</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {forBoth
            ? 'It will be deleted for both of you. This cannot be undone.'
            : 'It will be deleted from this chat. This cannot be undone.'}
        </ThemedText>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={deleting}
            onPress={onCancel}
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: theme.backgroundElement },
              pressed && styles.pressed,
            ]}>
            <ThemedText style={styles.buttonText}>Cancel</ThemedText>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={deleting}
            onPress={onConfirm}
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: DANGER },
              (pressed || deleting) && styles.pressed,
            ]}>
            <ThemedText style={[styles.buttonText, styles.confirmText]}>
              {deleting ? 'Deleting…' : 'Delete'}
            </ThemedText>
          </Pressable>
        </View>
      </View>
    </View>
  );

  if (Platform.OS === 'web') {
    return (
      <Modal transparent visible onRequestClose={deleting ? undefined : onCancel}>
        {content}
      </Modal>
    );
  }
  return content;
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 10,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  scrim: {
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  card: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.four,
    gap: Spacing.two,
  },
  title: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '700',
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: Spacing.two,
  },
  button: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {
    fontWeight: '600',
  },
  confirmText: {
    color: '#FFFFFF',
  },
  pressed: {
    opacity: 0.7,
  },
});
