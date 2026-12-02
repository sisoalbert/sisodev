import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { type ThemePreference, useThemePreference } from '@/context/theme-preference';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function AvatarScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const { preference, setPreference, colorScheme } = useThemePreference();

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
      ]}>
      <ThemedView style={styles.header}>
        <ThemedText type="title">Avatar</ThemedText>
        <ThemedText themeColor="textSecondary">
          Your profile and avatar settings.
        </ThemedText>
      </ThemedView>

      <View style={styles.section}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
          Theme
        </ThemedText>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Theme"
          style={[styles.segmentedControl, { backgroundColor: theme.backgroundElement }]}>
          {THEME_OPTIONS.map((option) => {
            const isSelected = preference === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: isSelected }}
                onPress={() => setPreference(option.value)}
                style={({ pressed }) => [
                  styles.segment,
                  isSelected && [
                    styles.segmentActive,
                    {
                      backgroundColor:
                        colorScheme === 'dark' ? theme.backgroundSelected : theme.background,
                    },
                  ],
                  pressed && !isSelected && styles.segmentPressed,
                ]}>
                <ThemedText
                  type="small"
                  themeColor={isSelected ? 'text' : 'textSecondary'}
                  style={isSelected ? styles.segmentLabelActive : undefined}>
                  {option.label}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  contentContainer: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    gap: Spacing.four,
  },
  header: {
    gap: Spacing.two,
  },
  section: {
    gap: Spacing.two,
  },
  sectionLabel: {
    paddingLeft: Spacing.one,
  },
  segmentedControl: {
    flexDirection: 'row',
    padding: Spacing.one,
    borderRadius: 14,
    gap: Spacing.one,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: Spacing.two,
    borderRadius: 10,
  },
  segmentActive: {
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.08)',
  },
  segmentPressed: {
    opacity: 0.7,
  },
  segmentLabelActive: {
    fontWeight: '600',
  },
});
