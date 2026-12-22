import { router, useNavigation } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { CreatureAnimation } from '@/components/creature-animation';
import { SegmentedControl } from '@/components/segmented-control';
import { DANGER, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { formatReminderTime } from '@/lib/reminder-format';
import { MAX_REMINDER_TITLE_LENGTH, type Reminder, type ReminderRepeat } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

type PresetKey = 'hour' | 'evening' | 'morning' | 'week';

/** Quick times instead of a date picker (no extra native module needed). */
function presetDate(key: PresetKey, now: Date): Date {
  const date = new Date(now);
  date.setSeconds(0, 0);
  switch (key) {
    case 'hour':
      date.setMinutes(date.getMinutes() + 60);
      return date;
    case 'evening':
      // 6 PM today, or tomorrow once it is (almost) evening already.
      if (now.getHours() >= 17) date.setDate(date.getDate() + 1);
      date.setHours(18, 0);
      return date;
    case 'morning':
      date.setDate(date.getDate() + 1);
      date.setHours(9, 0);
      return date;
    case 'week':
      date.setDate(date.getDate() + 7);
      date.setHours(9, 0);
      return date;
  }
}

function presetLabel(key: PresetKey, now: Date): string {
  switch (key) {
    case 'hour':
      return 'In 1 hour';
    case 'evening':
      return now.getHours() >= 17 ? 'Tomorrow 6 PM' : 'This evening';
    case 'morning':
      return 'Tomorrow 9 AM';
    case 'week':
      return 'Next week';
  }
}

const PRESETS: PresetKey[] = ['hour', 'evening', 'morning', 'week'];

const REPEAT_OPTIONS = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
] as const satisfies readonly { value: ReminderRepeat; label: string }[];

function goBackToList() {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace('/automations');
  }
}

/** Shown once the reminder is saved: a happy creature, then back to the list. */
function ReminderCreated({ reminder }: { reminder: Reminder }) {
  const theme = useTheme();
  const navigation = useNavigation();
  const hasLeft = useRef(false);

  const leave = () => {
    // The screen stays mounted while it slides away, and another screen (e.g. a tapped
    // notification) can open on top of it: never go back twice or from the wrong screen.
    if (hasLeft.current || !navigation.isFocused()) return;
    hasLeft.current = true;
    goBackToList();
  };

  return (
    <View style={[styles.created, { backgroundColor: theme.background }]}>
      <CreatureAnimation mood="happy" size={240} loops={2} onFinish={leave} />
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.createdText}>
        <ThemedText type="subtitle" style={styles.centeredText}>
          Reminder set
        </ThemedText>
        <ThemedText themeColor="textSecondary" numberOfLines={2} style={styles.centeredText}>
          {reminder.title}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" style={styles.centeredText}>
          {formatReminderTime(new Date(reminder.remindAt))}
        </ThemedText>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={leave}
        style={({ pressed }) => [
          styles.primaryButton,
          styles.doneButton,
          { backgroundColor: theme.text },
          pressed && styles.pressed,
        ]}>
        <ThemedText type="smallBold" style={{ color: theme.background }}>
          Done
        </ThemedText>
      </Pressable>
    </View>
  );
}

export default function CreateReminderScreen() {
  const theme = useTheme();
  const { session, user } = useSession();
  const create = useRemindersStore((state) => state.create);

  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState<PresetKey>('hour');
  const [repeat, setRepeat] = useState<ReminderRepeat>('none');
  const [titleFocused, setTitleFocused] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<Reminder | null>(null);
  // Re-read the clock whenever the chosen preset changes, so the preview stays current.
  const [now, setNow] = useState(() => new Date());

  const canUse = user?.emailVerified ?? false;
  const previewDate = useMemo(() => presetDate(preset, now), [preset, now]);

  const handleSelectPreset = useCallback((key: PresetKey) => {
    setNow(new Date());
    setPreset(key);
  }, []);

  const handleCreate = useCallback(async () => {
    if (!session || isSaving) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setFormError('Give your reminder a name.');
      return;
    }
    setIsSaving(true);
    setFormError(null);
    try {
      const reminder = await create(session, {
        title: trimmed,
        remindAt: presetDate(preset, new Date()).toISOString(),
        repeat,
      });
      setCreated(reminder);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not save the reminder');
      setIsSaving(false);
    }
  }, [session, isSaving, title, preset, repeat, create]);

  if (created) return <ReminderCreated reminder={created} />;

  return (
    <SubPage
      title="New reminder"
      subtitle="We will email it to you when it is due."
      backHref="/automations">
      {user && !canUse ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/verify-email')}
          style={({ pressed }) => [
            styles.card,
            { backgroundColor: `${TINTS.amber}1f`, borderColor: `${TINTS.amber}66` },
            pressed && styles.pressed,
          ]}>
          <ThemedText type="smallBold">Verify your email to use reminders</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Reminders are sent to {user.email}. Tap to verify it.
          </ThemedText>
        </Pressable>
      ) : null}

      <View style={[styles.form, !canUse && styles.disabled]}>
        <View style={styles.field}>
          <SectionLabel>What</SectionLabel>
          <TextInput
            value={title}
            onChangeText={setTitle}
            onFocus={() => setTitleFocused(true)}
            onBlur={() => setTitleFocused(false)}
            placeholder="Remind me to…"
            placeholderTextColor={theme.textSecondary}
            maxLength={MAX_REMINDER_TITLE_LENGTH}
            autoFocus={canUse}
            returnKeyType="done"
            onSubmitEditing={handleCreate}
            editable={canUse}
            accessibilityLabel="Reminder name"
            style={[
              styles.input,
              WebNoOutlineStyle,
              {
                color: theme.text,
                backgroundColor: theme.backgroundElement,
                borderColor: titleFocused ? theme.textSecondary : theme.backgroundSelected,
              },
            ]}
          />
        </View>

        <View style={styles.field}>
          <SectionLabel>When</SectionLabel>
          <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel="When">
            {PRESETS.map((key) => {
              const selected = key === preset;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => handleSelectPreset(key)}
                  style={({ pressed }) => [
                    styles.chip,
                    {
                      borderColor: selected ? theme.text : theme.backgroundSelected,
                      backgroundColor: selected ? theme.text : theme.backgroundElement,
                    },
                    pressed && !selected && styles.pressed,
                  ]}>
                  <ThemedText
                    type="smallBold"
                    style={{ color: selected ? theme.background : theme.text }}>
                    {presetLabel(key, now)}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.field}>
          <SectionLabel>Repeat</SectionLabel>
          <SegmentedControl
            label="Repeat"
            options={REPEAT_OPTIONS}
            value={repeat}
            onChange={setRepeat}
          />
          <ThemedText type="small" themeColor="textSecondary">
            {repeat === 'none'
              ? 'Once on '
              : repeat === 'daily'
                ? 'Every day from '
                : 'Every week from '}
            {formatReminderTime(previewDate)}
          </ThemedText>
        </View>

        {formError ? (
          <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
            {formError}
          </ThemedText>
        ) : null}

        <Pressable
          accessibilityRole="button"
          disabled={isSaving || !canUse}
          onPress={handleCreate}
          style={({ pressed }) => [
            styles.primaryButton,
            { backgroundColor: theme.text },
            (pressed || isSaving) && styles.pressed,
          ]}>
          {isSaving ? (
            <ActivityIndicator color={theme.background} />
          ) : (
            <ThemedText type="smallBold" style={{ color: theme.background }}>
              Add reminder
            </ThemedText>
          )}
        </Pressable>
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  form: {
    gap: Spacing.four,
  },
  field: {
    gap: Spacing.two,
  },
  disabled: {
    opacity: 0.5,
    pointerEvents: 'none',
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    fontSize: 16,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: Spacing.two,
  },
  primaryButton: {
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  created: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.four,
    padding: Spacing.four,
  },
  createdText: {
    alignItems: 'center',
    gap: Spacing.one,
  },
  centeredText: {
    textAlign: 'center',
  },
  doneButton: {
    minWidth: 160,
    paddingHorizontal: Spacing.four,
  },
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
