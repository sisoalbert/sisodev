import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';

type DeleteMessageDialogProps = {
  /** The other person loses the message too (false in an agent chat, where only you read it). */
  forBoth: boolean;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Asks before a chat message is deleted. */
export function DeleteMessageDialog({ forBoth, ...props }: DeleteMessageDialogProps) {
  return (
    <ConfirmDeleteDialog
      title="Delete message?"
      message={
        forBoth
          ? 'It will be deleted for both of you. This cannot be undone.'
          : 'It will be deleted from this chat. This cannot be undone.'
      }
      {...props}
    />
  );
}
