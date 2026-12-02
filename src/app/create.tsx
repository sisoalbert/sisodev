import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { useSystemsStore } from '@/store/systems-store';

export default function CreateScreen() {
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const createSystem = useSystemsStore((state) => state.createSystem);
  const systemsCount = useSystemsStore((state) => state.systems.length);
  const [name, setName] = useState('');

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  const handleCreate = () => {
    const trimmed = name.trim();
    const resolvedName = trimmed.length > 0 ? trimmed : `AI System ${systemsCount + 1}`;
    createSystem(resolvedName);
    setName('');
    handleBack();
  };

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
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
        <ThemedText themeColor="textSecondary" style={styles.entityTag}>
          NEW ENTITY
        </ThemedText>
      </View>

      <View style={styles.avatarSection}>
        <View style={styles.avatarWrapper}>
          <View style={[styles.avatarCircle, { borderColor: theme.text }]}>
            <Icon name="user" size={48} color={theme.text} />
          </View>
          <View
            style={[
              styles.cycleBadge,
              {
                borderColor: theme.text,
                backgroundColor: theme.background,
              },
            ]}>
            <Icon name="rotate-ccw" size={16} color={theme.text} />
          </View>
        </View>
        <ThemedText themeColor="textSecondary" style={styles.avatarCaption}>
          Owner Profile (1/4) • Tap to cycle
        </ThemedText>
      </View>

      <View style={styles.fieldSection}>
        <ThemedText style={styles.fieldLabel}>System Name</ThemedText>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Enter system name..."
          placeholderTextColor={theme.textSecondary}
          returnKeyType="done"
          onSubmitEditing={handleCreate}
          accessibilityLabel="System Name"
          style={[
            styles.inputBox,
            {
              borderColor: theme.text,
              color: theme.text,
            },
          ]}
        />
        <ThemedText themeColor="textSecondary" style={styles.helperText}>
          Leave blank to auto-generate a wireframe system name.
        </ThemedText>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Create"
        onPress={handleCreate}
        style={({ pressed }) => [
          styles.createButton,
          { borderColor: theme.text },
          pressed && styles.pressed,
        ]}>
        <ThemedText style={styles.createButtonLabel}>Create</ThemedText>
      </Pressable>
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
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.four,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
  entityTag: {
    fontFamily: Fonts.mono,
    fontSize: 12,
    letterSpacing: 1.2,
  },
  avatarSection: {
    alignItems: 'center',
    marginTop: 28,
    gap: 16,
  },
  avatarWrapper: {
    width: 128,
    height: 128,
    position: 'relative',
  },
  avatarCircle: {
    width: 128,
    height: 128,
    borderRadius: 64,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cycleBadge: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarCaption: {
    fontFamily: Fonts.mono,
    fontSize: 13,
    textAlign: 'center',
  },
  fieldSection: {
    marginTop: 36,
    gap: 10,
  },
  fieldLabel: {
    fontSize: 16,
    fontWeight: '600',
  },
  inputBox: {
    height: 50,
    borderRadius: 12,
    borderWidth: 1.5,
    paddingHorizontal: Spacing.three,
    fontSize: 15,
  },
  helperText: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '400',
  },
  createButton: {
    height: 54,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createButtonLabel: {
    fontSize: 16,
    fontWeight: '600',
  },
});
