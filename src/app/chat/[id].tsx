import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { useSystemsStore } from '@/store/systems-store';

export default function ChatDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const system = useSystemsStore((state) => state.systems.find((item) => item.id === id));

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
      ]}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={handleBack}
          style={({ pressed }) => [
            styles.backButton,
            { borderColor: theme.text },
            pressed && styles.pressed,
          ]}>
          <Icon name="arrow-left" size={20} color={theme.text} />
        </Pressable>

        <View style={styles.titleGroup}>
          <View style={[styles.avatarCircle, { borderColor: theme.text }]}>
            <Icon name="user" size={18} color={theme.text} />
          </View>
          <View style={styles.titleText}>
            <ThemedText numberOfLines={1} style={styles.systemName}>
              {system?.name ?? 'AI System'}
            </ThemedText>
            <ThemedText themeColor="textSecondary" style={styles.systemStatus}>
              Active • Primary Workspace
            </ThemedText>
          </View>
        </View>
      </View>

      <View style={[styles.divider, { backgroundColor: theme.text }]} />

      <View style={[styles.detailsCard, { borderColor: theme.text }]}>
        <ThemedText themeColor="textSecondary" style={styles.metaLabel}>
          SYSTEM ID
        </ThemedText>
        <ThemedText style={styles.metaValue}>{id ?? '—'}</ThemedText>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  contentContainer: {
    flexGrow: 1,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    gap: Spacing.three,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.65,
  },
  titleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleText: {
    flex: 1,
    gap: 2,
  },
  systemName: {
    fontSize: 16,
    fontWeight: '600',
  },
  systemStatus: {
    fontSize: 13,
    fontWeight: '400',
  },
  divider: {
    height: 1.5,
    width: '100%',
  },
  detailsCard: {
    borderWidth: 1.5,
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  metaLabel: {
    fontFamily: Fonts.mono,
    fontSize: 12,
    letterSpacing: 1.2,
  },
  metaValue: {
    fontFamily: Fonts.mono,
    fontSize: 14,
  },
});
