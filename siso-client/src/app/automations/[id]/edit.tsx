import { router, useLocalSearchParams, useNavigation } from 'expo-router';

import { ReminderForm } from '@/components/reminder-form';
import { ReminderMissing } from '@/components/reminder-missing';
import { SubPage } from '@/components/settings-ui';
import { useSession } from '@/context/session';
import { useReminder } from '@/hooks/use-reminder';
import type { ReminderInput } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

/** Edits a reminder (`/automations/<id>/edit`), then goes back to its details. */
export default function EditReminderScreen() {
  const navigation = useNavigation();
  const { session } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const reminder = useReminder(id);
  const update = useRemindersStore((state) => state.update);

  if (!reminder) return <ReminderMissing />;

  const detailsHref = { pathname: '/automations/[id]', params: { id } } as const;

  const handleSave = async (input: ReminderInput) => {
    if (!session) throw new Error('Sign in to edit this reminder');
    if (Object.keys(input).length > 0) {
      await update(session, id, input);
    }
    // Another screen (e.g. a tapped notification) may have opened on top meanwhile. `dismissTo`
    // also lands on the right page when this one was opened from a link or refreshed.
    if (navigation.isFocused()) router.dismissTo(detailsHref);
  };

  return (
    <SubPage title="Edit reminder" backHref={detailsHref}>
      <ReminderForm
        key={reminder.id}
        reminder={reminder}
        submitLabel="Save changes"
        onSubmit={handleSave}
      />
    </SubPage>
  );
}
