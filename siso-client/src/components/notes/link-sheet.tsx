import { useState } from 'react';
import {
  Modal,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { normalizeUrl } from '@/lib/links';

export type LinkDialog = {
  /** `create`: a new link (from the selection, or with its own text). `edit`: the link at the caret. */
  mode: 'create' | 'edit';
  /** Whether text is selected; when not, a new link gets a Text field. */
  hasSelection: boolean;
  /** The selected text, shown on the card when it can be read. */
  selectedText: string;
  /** The current target when editing. */
  url: string;
};

type Props = {
  dialog: LinkDialog;
  onSave: (text: string, url: string) => void;
  onOpen: (url: string) => void;
  onRemove: () => void;
  onClose: () => void;
};

/**
 * The Add link / Edit link card. A new link over a selection only asks for the address; with
 * nothing selected it also asks for the text to show. Editing offers Open and Remove link.
 */
export function LinkSheet({ dialog, onSave, onOpen, onRemove, onClose }: Props) {
  const theme = useTheme();
  const editing = dialog.mode === 'edit';
  const needsText = !editing && !dialog.hasSelection;
  const [text, setText] = useState('');
  const [address, setAddress] = useState(dialog.url);
  const [touched, setTouched] = useState(false);

  const url = normalizeUrl(address);
  const showError = touched && address.trim() !== '' && !url;

  const submit = () => {
    setTouched(true);
    if (url) {
      onSave(text.trim() || address.trim(), url);
    }
  };

  const inputStyle = [
    styles.input,
    { color: theme.text, backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
  ];

  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoider style={styles.fill}>
        <Pressable haptic={false} accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.card, { backgroundColor: theme.background, borderColor: theme.backgroundSelected }]}>
          <ThemedText type="smallBold">{editing ? 'Edit link' : 'Add link'}</ThemedText>

          {needsText ? (
            <View style={styles.field}>
              <ThemedText type="small" themeColor="textSecondary">
                Text
              </ThemedText>
              <TextInput
                accessibilityLabel="Link text"
                autoFocus
                value={text}
                onChangeText={setText}
                placeholder="What to show (optional)"
                placeholderTextColor="#9E9E9E"
                style={inputStyle}
              />
            </View>
          ) : !editing ? (
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
              {dialog.selectedText ? `“${dialog.selectedText}”` : 'The selected text'}
            </ThemedText>
          ) : null}

          <View style={styles.field}>
            <ThemedText type="small" themeColor="textSecondary">
              Address
            </ThemedText>
            <TextInput
              accessibilityLabel="Link address"
              value={address}
              onChangeText={(value) => {
                setAddress(value);
                setTouched(false);
              }}
              onSubmitEditing={submit}
              placeholder="example.com or https://…"
              placeholderTextColor="#9E9E9E"
              autoFocus={!needsText}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="done"
              style={inputStyle}
            />
            {showError ? (
              <ThemedText type="small" style={styles.error}>
                Enter a web address, an email address or a phone link.
              </ThemedText>
            ) : null}
          </View>

          <View style={styles.actions}>
            {editing ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onOpen(dialog.url)}
                  style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
                  <ThemedText type="small">Open</ThemedText>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={onRemove}
                  style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
                  <ThemedText type="small" style={styles.error}>
                    Remove link
                  </ThemedText>
                </Pressable>
              </>
            ) : null}
            <View style={styles.spacer} />
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
              <ThemedText type="small">Cancel</ThemedText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !url }}
              onPress={submit}
              style={({ pressed }) => [styles.button, styles.primary, !url && styles.disabled, pressed && styles.pressed]}>
              <ThemedText type="small" style={styles.primaryText}>
                {editing ? 'Save' : 'Add'}
              </ThemedText>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.three,
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  card: {
    width: '100%',
    maxWidth: 420,
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: '0 12px 32px rgba(0, 0, 0, 0.2)',
  },
  field: {
    gap: Spacing.one,
  },
  input: {
    height: 44,
    paddingHorizontal: Spacing.three,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 16,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  spacer: {
    flex: 1,
  },
  button: {
    minHeight: 36,
    paddingHorizontal: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
  },
  primary: {
    backgroundColor: '#2563EB',
  },
  primaryText: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  disabled: {
    opacity: 0.4,
  },
  pressed: {
    opacity: 0.6,
  },
  error: {
    color: '#e5484d',
  },
});
