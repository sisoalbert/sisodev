import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { useSystemsStore } from '@/store/systems-store';

export default function MessageScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const systems = useSystemsStore((state) => state.systems);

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

      {systems.length > 0 ? (
        <View style={styles.systemsList}>
          {systems.map((system) => (
            <Pressable
              key={system.id}
              accessibilityRole="button"
              accessibilityLabel={`Open ${system.name}`}
              onPress={() =>
                router.push({ pathname: '/chat/[id]', params: { id: system.id } })
              }
              style={({ pressed }) => [
                styles.systemCard,
                { borderColor: theme.text },
                pressed && styles.addButtonPressed,
              ]}>
              <View style={[styles.systemAvatar, { borderColor: theme.text }]}>
                <Icon name="user" size={20} color={theme.text} />
              </View>
              <View style={styles.systemInfo}>
                <ThemedText style={styles.systemName}>{system.name}</ThemedText>
                <ThemedText themeColor="textSecondary" style={styles.systemMeta}>
                  Active • Primary Workspace
                </ThemedText>
              </View>
              <Icon name="chevron-right" size={18} color={theme.textSecondary} />
            </Pressable>
          ))}
        </View>
      ) : (
        <ThemedView style={styles.header}>
          <ThemedText type="title">Message</ThemedText>
          <ThemedText themeColor="textSecondary">
            Your conversations and messages.
          </ThemedText>
        </ThemedView>
      )}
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
    paddingBottom: 108,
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
  systemsList: {
    gap: 12,
  },
  systemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1.5,
  },
  systemAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  systemInfo: {
    flex: 1,
    gap: 2,
  },
  systemName: {
    fontSize: 16,
    fontWeight: '600',
  },
  systemMeta: {
    fontSize: 13,
    fontWeight: '400',
  },
  header: {
    gap: Spacing.two,
  },
});
