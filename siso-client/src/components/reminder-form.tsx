import { useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';

import { DateTimeField } from '@/components/date-time-field';
import { NotifyPicker } from '@/components/notify-picker';
import { Pressable } from '@/components/pressable';
import { SegmentedControl } from '@/components/segmented-control';
import { DANGER, SectionLabel } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useNotifyStatus } from '@/hooks/use-notify-status';
import { useTheme } from '@/hooks/use-theme';
import { haptic } from '@/lib/haptics';
import { formatReminderTime } from '@/lib/reminder-format';
import {
  MAX_REMINDER_NOTES_LENGTH,
  MAX_REMINDER_TITLE_LENGTH,
  type Reminder,
  type ReminderInput,
  type ReminderNotify,
  type ReminderRepeat,
} from '@/lib/reminders-api';

type PresetKey = 'hour' | 'evening' | 'morning' | 'week';

/** `custom` is the day and time picked by hand. */
type WhenKey = PresetKey | 'custom';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** Quick times, next to picking one by hand. */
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

type ReminderFormProps = {
  /** The reminder being edited; leave out to create one. */
  reminder?: Reminder;
  submitLabel: string;
  disabled?: boolean;
  /**
   * Gets every field when creating, and only the changed ones when editing (so possibly none).
   * Reject to show the error; the form stays busy after it resolves, so leave the screen then.
   */
  onSubmit: (input: ReminderInput) => Promise<void>;
};

/** Name, time, repeat and notification type of a reminder (plus its notes when editing). */
export function ReminderForm({ reminder, submitLabel, disabled = false, onSubmit }: ReminderFormProps) {
  const theme = useTheme();

  const [title, setTitle] = useState(reminder?.title ?? '');
  const [notes, setNotes] = useState(reminder?.notes ?? '');
  /** `null` keeps the time of the reminder being edited. */
  const [preset, setPreset] = useState<WhenKey | null>(reminder ? null : 'hour');
  const [customDate, setCustomDate] = useState(() => presetDate('morning', new Date()));
  const [repeat, setRepeat] = useState<ReminderRepeat>(reminder?.repeat ?? 'none');
  /** `null` until the user picks one; see `notify` for what applies then. */
  const [pickedNotify, setPickedNotify] = useState<ReminderNotify | null>(null);
  const { status: notifyStatus, refresh: refreshNotifyStatus } = useNotifyStatus();
  const [focused, setFocused] = useState<'title' | 'notes' | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // Re-read the clock whenever the chosen preset changes, so the preview stays current.
  const [now, setNow] = useState(() => new Date());

  // An agent posts its reminders in its chat, so those have no type to pick.
  const hasNotify = reminder?.delivery !== 'chat';
  const currentNotify = reminder ? (reminder.notify ?? 'all') : undefined;
  const notify: ReminderNotify =
    pickedNotify ??
    currentNotify ??
    (notifyStatus?.push.permission === 'granted' ? 'push' : 'email');

  const isFinished = reminder !== undefined && reminder.status !== 'scheduled';
  const previewDate = useMemo(() => {
    if (preset === 'custom') return customDate;
    if (preset) return presetDate(preset, now);
    return reminder && !isFinished ? new Date(reminder.remindAt) : null;
  }, [preset, customDate, now, reminder, isFinished]);

  const handleSelectPreset = (key: WhenKey | null) => {
    // Start from the time that was chosen so far.
    if (key === 'custom' && preset !== 'custom' && previewDate && previewDate > new Date()) {
      setCustomDate(previewDate);
    }
    setNow(new Date());
    setPreset(key);
    setFormError(null);
  };

  const handleSubmit = async () => {
    if (isSaving || disabled) return;
    const trimmedTitle = title.trim();
    const trimmedNotes = notes.trim();
    if (!trimmedTitle) {
      haptic('error');
      setFormError('Give your reminder a name.');
      return;
    }
    // A finished reminder only runs again with a new time, so a repeat alone would do nothing.
    if (isFinished && !preset && repeat !== reminder.repeat) {
      haptic('error');
      setFormError('Pick a new time to schedule it again.');
      return;
    }

    if (preset === 'custom' && customDate.getTime() <= Date.now()) {
      haptic('error');
      setFormError('Pick a time in the future.');
      return;
    }

    const newNotify =
      hasNotify && notify !== 'all' && notify !== currentNotify ? notify : undefined;
    if (newNotify === 'push' && notifyStatus?.push.permission !== 'granted') {
      haptic('error');
      setFormError('Allow push notifications first, or pick another notification type.');
      return;
    }
    if (newNotify === 'alarm' && notifyStatus?.alarm.permission !== 'granted') {
      haptic('error');
      setFormError('Allow alarms first, or pick another notification type.');
      return;
    }

    const input: ReminderInput = {};
    if (newNotify) input.notify = newNotify;
    if (trimmedTitle !== reminder?.title) input.title = trimmedTitle;
    if (trimmedNotes !== (reminder?.notes ?? '')) input.notes = trimmedNotes;
    if (repeat !== reminder?.repeat) input.repeat = repeat;
    if (preset) {
      const date = preset === 'custom' ? customDate : presetDate(preset, new Date());
      input.remindAt = date.toISOString();
    }

    setIsSaving(true);
    setFormError(null);
    try {
      await onSubmit(input);
      haptic('success');
    } catch (e) {
      haptic('error');
      setFormError(e instanceof Error ? e.message : 'Could not save the reminder');
      setIsSaving(false);
    }
  };

  const inputStyle = (field: 'title' | 'notes') => [
    styles.input,
    WebNoOutlineStyle,
    {
      color: theme.text,
      backgroundColor: theme.backgroundElement,
      borderColor: focused === field ? theme.textSecondary : theme.backgroundSelected,
    },
  ];

  const renderChip = (key: WhenKey | null, label: string) => {
    const selected = key === preset;
    return (
      <Pressable
        key={key ?? 'keep'}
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
        <ThemedText type="smallBold" style={{ color: selected ? theme.background : theme.text }}>
          {label}
        </ThemedText>
      </Pressable>
    );
  };

  return (
    <View style={[styles.form, disabled && styles.disabled]}>
      <View style={styles.field}>
        <SectionLabel>What</SectionLabel>
        <TextInput
          value={title}
          onChangeText={setTitle}
          onFocus={() => setFocused('title')}
          onBlur={() => setFocused(null)}
          placeholder="Remind me to…"
          placeholderTextColor={theme.textSecondary}
          maxLength={MAX_REMINDER_TITLE_LENGTH}
          autoFocus={!reminder && !disabled}
          returnKeyType="done"
          onSubmitEditing={handleSubmit}
          editable={!disabled}
          accessibilityLabel="Reminder name"
          style={inputStyle('title')}
        />
      </View>

      {reminder ? (
        <View style={styles.field}>
          <SectionLabel>Notes</SectionLabel>
          <TextInput
            value={notes}
            onChangeText={setNotes}
            onFocus={() => setFocused('notes')}
            onBlur={() => setFocused(null)}
            placeholder="Add details (optional)"
            placeholderTextColor={theme.textSecondary}
            maxLength={MAX_REMINDER_NOTES_LENGTH}
            multiline
            textAlignVertical="top"
            editable={!disabled}
            accessibilityLabel="Reminder notes"
            style={[inputStyle('notes'), styles.notesInput]}
          />
        </View>
      ) : null}

      <View style={styles.field}>
        <SectionLabel>When</SectionLabel>
        <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel="When">
          {reminder
            ? renderChip(
                null,
                isFinished
                  ? "Don't reschedule"
                  : `Keep ${formatReminderTime(new Date(reminder.remindAt))}`
              )
            : null}
          {PRESETS.map((key) => renderChip(key, presetLabel(key, now)))}
          {renderChip('custom', 'Pick a time')}
        </View>
        {preset === 'custom' ? (
          <DateTimeField
            value={customDate}
            minimumDate={now}
            maximumDate={new Date(now.getTime() + YEAR_MS)}
            onChange={(date) => {
              setCustomDate(date);
              setFormError(null);
            }}
          />
        ) : null}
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
          {previewDate
            ? `${
                repeat === 'none'
                  ? 'Once on '
                  : repeat === 'daily'
                    ? 'Every day from '
                    : 'Every week from '
              }${formatReminderTime(previewDate)}`
            : 'This reminder is done. Pick a new time to schedule it again.'}
        </ThemedText>
      </View>

      {hasNotify ? (
        <NotifyPicker
          value={notify}
          current={currentNotify}
          status={notifyStatus}
          onChange={(next) => {
            setPickedNotify(next);
            setFormError(null);
          }}
          onRefresh={refreshNotifyStatus}
        />
      ) : null}

      {formError ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {formError}
        </ThemedText>
      ) : null}

      <Pressable
        accessibilityRole="button"
        disabled={isSaving || disabled}
        haptic="press"
        onPress={handleSubmit}
        style={({ pressed }) => [
          styles.primaryButton,
          { backgroundColor: theme.text },
          (pressed || isSaving) && styles.pressed,
        ]}>
        {isSaving ? (
          <ActivityIndicator color={theme.background} />
        ) : (
          <ThemedText type="smallBold" style={{ color: theme.background }}>
            {submitLabel}
          </ThemedText>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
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
  notesInput: {
    minHeight: 96,
    lineHeight: 22,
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
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
