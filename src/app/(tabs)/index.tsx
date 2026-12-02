import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';

export default function MessageScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
      ]}>
      <View style={styles.searchHeader}>
        <View style={styles.searchRow}>
          <View style={[styles.searchPill, { borderColor: theme.text }]}>
            <Icon name="search" size={18} color={theme.textSecondary} />
            <ThemedText themeColor="textSecondary" style={styles.searchPlaceholder}>
              Search
            </ThemedText>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Create"
            onPress={() => router.push('/create')}
            style={({ pressed }) => [
              styles.addButton,
              { borderColor: theme.text },
              pressed && styles.addButtonPressed,
            ]}>
            <Icon name="plus" size={20} color={theme.text} />
          </Pressable>
        </View>
        <View style={[styles.divider, { backgroundColor: theme.text }]} />
      </View>

      <ThemedView style={styles.header}>
        <ThemedText type="title">Message</ThemedText>
        <ThemedText themeColor="textSecondary">
          Your conversations and messages.
        </ThemedText>
      </ThemedView>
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
    gap: Spacing.three,
  },
  searchHeader: {
    gap: Spacing.three,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  searchPill: {
    flex: 1,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchPlaceholder: {
    fontSize: 15,
    fontWeight: '400',
  },
  addButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addButtonPressed: {
    opacity: 0.65,
  },
  divider: {
    height: 1.5,
    width: '100%',
  },
  header: {
    gap: Spacing.two,
  },
});
