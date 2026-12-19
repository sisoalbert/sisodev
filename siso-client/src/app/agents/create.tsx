import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { DANGER, SectionLabel, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import {
  MAX_AGENT_DESCRIPTION_LENGTH,
  MAX_AGENT_HANDLE_LENGTH,
  MAX_AGENT_INSTRUCTIONS_LENGTH,
  MAX_AGENT_NAME_LENGTH,
  MIN_AGENT_HANDLE_LENGTH,
} from '@/lib/agents-api';
import {
  AGENT_COLOR_KEYS,
  AGENT_COLORS,
  type AgentColor,
  FROG_EYE_COUNT,
  frogUri,
} from '@/lib/frog';
import { useAgentsStore } from '@/store/agents-store';
import { useChatStore } from '@/store/chat-store';

const EYE_OPTIONS = Array.from({ length: FROG_EYE_COUNT }, (_, index) => index);

/** `Research Assistant` becomes `research_assistant`: a starting point for the @username. */
function handleFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_AGENT_HANDLE_LENGTH);
}

function cleanHandle(raw: string): string {
  return raw
    .replace(/^@/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, MAX_AGENT_HANDLE_LENGTH);
}

type FieldProps = {
  label: string;
  required?: boolean;
  optional?: boolean;
  children: React.ReactNode;
};

function Field({ label, required, optional, children }: FieldProps) {
  return (
    <View style={styles.field}>
      <SectionLabel>
        {label}
        {required ? ' *' : optional ? ' (optional)' : ''}
      </SectionLabel>
      {children}
    </View>
  );
}

export default function CreateAgentScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const createAgent = useAgentsStore((state) => state.create);
  const openDirectChat = useChatStore((state) => state.openDirectChat);

  const [color, setColor] = useState<AgentColor>('blue');
  const [eyes, setEyes] = useState(0);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  // Until the person edits the @username themselves it follows the name.
  const [handleTouched, setHandleTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [focused, setFocused] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const accent = AGENT_COLORS[color];

  const inputStyle = useCallback(
    (key: string) => [
      styles.input,
      WebNoOutlineStyle,
      {
        color: theme.text,
        backgroundColor: theme.backgroundElement,
        borderColor: focused === key ? theme.textSecondary : theme.backgroundSelected,
      },
    ],
    [theme, focused]
  );

  const handleChangeName = (value: string) => {
    setName(value);
    if (!handleTouched) {
      setHandle(handleFromName(value));
    }
  };

  const handleCreate = useCallback(async () => {
    if (!session || isSaving) return;
    if (!name.trim()) {
      setFormError('Give your agent a name.');
      return;
    }
    if (handle.length < MIN_AGENT_HANDLE_LENGTH) {
      setFormError(
        `The @username needs ${MIN_AGENT_HANDLE_LENGTH}-${MAX_AGENT_HANDLE_LENGTH} letters, numbers or underscores.`
      );
      return;
    }
    setIsSaving(true);
    setFormError(null);
    try {
      const agent = await createAgent(session, {
        name: name.trim(),
        handle,
        description: description.trim(),
        instructions: instructions.trim(),
        color,
        eyes,
      });
      try {
        const conversation = await openDirectChat(session, agent.userId);
        router.replace({ pathname: '/chat/[id]', params: { id: conversation.id } });
      } catch {
        // The agent exists; it is listed in New chat if the chat could not be opened right away.
        router.replace('/new-chat');
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not create the agent.');
      setIsSaving(false);
    }
  }, [session, isSaving, name, handle, description, instructions, color, eyes, createAgent, openDirectChat]);

  const eyeButtons = useMemo(
    () =>
      EYE_OPTIONS.map((index) => {
        const selected = index === eyes;
        return (
          <Pressable
            key={index}
            accessibilityRole="radio"
            accessibilityLabel={`Eyes ${index + 1}`}
            accessibilityState={{ checked: selected }}
            onPress={() => setEyes(index)}
            style={({ pressed }) => [
              styles.eyeButton,
              {
                borderColor: selected ? accent : theme.backgroundSelected,
                backgroundColor: selected ? `${accent}26` : theme.background,
              },
              pressed && !selected && styles.pressed,
            ]}>
            <Image
              source={{ uri: frogUri(index, selected ? accent : theme.textSecondary, 'face') }}
              accessibilityIgnoresInvertColors
              contentFit="contain"
              style={styles.eyeImage}
            />
          </Pressable>
        );
      }),
    [eyes, accent, theme]
  );

  return (
    <SubPage
      title="Create agent"
      subtitle="Customize your new AI assistant."
      backHref="/new-chat">
      <View style={styles.form}>
        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          <View style={styles.previewRow}>
            <AgentAvatar color={color} eyes={eyes} size={72} />
            <View style={styles.previewText}>
              <ThemedText style={styles.previewTitle}>Avatar &amp; Color</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Pick an accent color and a pair of eyes.
              </ThemedText>
            </View>
          </View>

          <View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel="Color">
            {AGENT_COLOR_KEYS.map((key) => {
              const selected = key === color;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="radio"
                  accessibilityLabel={key}
                  accessibilityState={{ checked: selected }}
                  onPress={() => setColor(key)}
                  style={[
                    styles.swatchRing,
                    { borderColor: selected ? theme.text : 'transparent' },
                  ]}>
                  <View style={[styles.swatch, { backgroundColor: AGENT_COLORS[key] }]} />
                </Pressable>
              );
            })}
          </View>

          <View style={styles.eyes} accessibilityRole="radiogroup" accessibilityLabel="Eyes">
            {eyeButtons}
          </View>
        </View>

        <Field label="Agent Name" required>
          <TextInput
            value={name}
            onChangeText={handleChangeName}
            onFocus={() => setFocused('name')}
            onBlur={() => setFocused(null)}
            placeholder="e.g., Research Assistant"
            placeholderTextColor={theme.textSecondary}
            maxLength={MAX_AGENT_NAME_LENGTH}
            returnKeyType="next"
            accessibilityLabel="Agent name"
            style={inputStyle('name')}
          />
        </Field>

        <Field label="@username / handle" required>
          <View style={[...inputStyle('handle'), styles.handleBox]}>
            <ThemedText themeColor="textSecondary" style={styles.at}>
              @
            </ThemedText>
            <TextInput
              value={handle}
              onChangeText={(value) => {
                setHandleTouched(true);
                setHandle(cleanHandle(value));
              }}
              onFocus={() => setFocused('handle')}
              onBlur={() => setFocused(null)}
              placeholder="research_bot"
              placeholderTextColor={theme.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={MAX_AGENT_HANDLE_LENGTH}
              returnKeyType="next"
              accessibilityLabel="Agent username"
              style={[styles.handleInput, WebNoOutlineStyle, { color: theme.text }]}
            />
          </View>
        </Field>

        <Field label="Short Description" optional>
          <TextInput
            value={description}
            onChangeText={setDescription}
            onFocus={() => setFocused('description')}
            onBlur={() => setFocused(null)}
            placeholder="Summarizes articles, papers & notes"
            placeholderTextColor={theme.textSecondary}
            maxLength={MAX_AGENT_DESCRIPTION_LENGTH}
            returnKeyType="next"
            accessibilityLabel="Short description"
            style={inputStyle('description')}
          />
        </Field>

        <Field label="System Instructions" optional>
          <TextInput
            value={instructions}
            onChangeText={setInstructions}
            onFocus={() => setFocused('instructions')}
            onBlur={() => setFocused(null)}
            placeholder="Define personality, rules, tone, and how this agent should respond…"
            placeholderTextColor={theme.textSecondary}
            maxLength={MAX_AGENT_INSTRUCTIONS_LENGTH}
            multiline
            textAlignVertical="top"
            accessibilityLabel="System instructions"
            style={[...inputStyle('instructions'), styles.multiline]}
          />
        </Field>

        {formError ? (
          <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
            {formError}
          </ThemedText>
        ) : null}

        <Pressable
          accessibilityRole="button"
          disabled={isSaving}
          onPress={handleCreate}
          style={({ pressed }) => [
            styles.primaryButton,
            { backgroundColor: AGENT_COLORS.blue },
            (pressed || isSaving) && styles.pressed,
          ]}>
          {isSaving ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <ThemedText type="smallBold" style={styles.primaryLabel}>
              Create Agent
            </ThemedText>
          )}
        </Pressable>
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: Spacing.four,
  },
  card: {
    borderWidth: 1,
    borderRadius: 20,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  previewText: {
    flex: 1,
    gap: 2,
  },
  previewTitle: {
    fontSize: 17,
    fontWeight: '600',
    lineHeight: 22,
  },
  swatches: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  swatchRing: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  eyes: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  eyeButton: {
    width: 64,
    height: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyeImage: {
    width: 56,
    height: 28,
  },
  field: {
    gap: Spacing.two,
  },
  input: {
    borderWidth: 1.5,
    borderRadius: 16,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    fontSize: 16,
  },
  handleBox: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 0,
  },
  at: {
    fontSize: 16,
    marginRight: 6,
  },
  handleInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 14,
    fontSize: 16,
  },
  multiline: {
    minHeight: 120,
  },
  primaryButton: {
    borderRadius: 999,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryLabel: {
    color: '#FFFFFF',
    fontSize: 17,
  },
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
