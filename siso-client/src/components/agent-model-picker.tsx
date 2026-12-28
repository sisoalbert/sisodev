import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { DANGER, Group, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { type AgentModel } from '@/lib/agents-api';
import { useAgentsStore } from '@/store/agents-store';

const TIERS: { tier: AgentModel['tier']; label: string }[] = [
  { tier: 'everyday', label: 'Everyday models' },
  { tier: 'premium', label: 'Top-end models' },
];

type AgentModelPickerProps = {
  /** Selected model id; null while it is not known yet. */
  value: string | null;
  onChange: (model: string) => void;
  /** The model being saved, which shows a spinner. */
  savingId?: string | null;
  disabled?: boolean;
};

/** The AI models an agent can use, everyday ones first. The list comes from the server. */
export function AgentModelPicker({
  value,
  onChange,
  savingId = null,
  disabled = false,
}: AgentModelPickerProps) {
  const theme = useTheme();
  const { session } = useSession();
  const modelList = useAgentsStore((state) => state.modelList);
  const loadModels = useAgentsStore((state) => state.loadModels);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    if (!session) return;
    loadModels(session).then(
      () => setFailed(false),
      () => setFailed(true)
    );
  }, [session, loadModels]);

  useEffect(load, [load]);

  if (!modelList) {
    return failed ? (
      <View style={styles.centered}>
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          Could not load the models.
        </ThemedText>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setFailed(false);
            load();
          }}
          style={({ pressed }) => [
            styles.retryButton,
            { borderColor: theme.text },
            pressed && styles.pressed,
          ]}>
          <ThemedText type="smallBold">Try again</ThemedText>
        </Pressable>
      </View>
    ) : (
      <ActivityIndicator color={theme.text} style={styles.centered} />
    );
  }

  return (
    <View style={styles.sections} accessibilityRole="radiogroup" accessibilityLabel="AI model">
      {TIERS.map(({ tier, label }) => (
        <View key={tier} style={styles.section}>
          <SectionLabel>{label}</SectionLabel>
          <Group>
            {modelList.models
              .filter((model) => model.tier === tier)
              .map((model) => {
                const selected = model.id === value;
                return (
                  <Pressable
                    key={model.id}
                    accessibilityRole="radio"
                    accessibilityLabel={`${model.name} by ${model.maker}. ${model.description}`}
                    aria-checked={selected}
                    aria-disabled={disabled}
                    disabled={disabled}
                    onPress={() => {
                      if (!selected) onChange(model.id);
                    }}
                    style={({ pressed }) => [styles.option, pressed && styles.pressed]}>
                    <View style={styles.optionText}>
                      <ThemedText style={styles.optionTitle}>
                        {model.name}
                        {model.id === modelList.defaultModel ? (
                          <ThemedText type="small" themeColor="textSecondary">
                            {'  Default'}
                          </ThemedText>
                        ) : null}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {model.maker} · {model.description}
                      </ThemedText>
                    </View>
                    {savingId === model.id ? (
                      <ActivityIndicator color={theme.text} />
                    ) : (
                      <SymbolView
                        name={
                          selected
                            ? { ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' }
                            : { ios: 'circle', android: 'radio_button_unchecked', web: 'radio_button_unchecked' }
                        }
                        size={24}
                        tintColor={selected ? TINTS.blue : theme.textSecondary}
                      />
                    )}
                  </Pressable>
                );
              })}
          </Group>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  sections: {
    gap: Spacing.four,
  },
  section: {
    gap: Spacing.two,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    minHeight: 64,
  },
  optionText: {
    flex: 1,
    gap: 2,
  },
  optionTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
  },
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.four,
  },
  retryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  errorText: {
    color: DANGER,
  },
  pressed: {
    opacity: 0.65,
  },
});
