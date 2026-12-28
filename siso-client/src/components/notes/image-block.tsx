import { Image } from 'expo-image';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { NoteIcon } from '@/components/notes/note-icons';
import { useNoteAssets } from '@/components/notes/note-assets-context';
import { Pressable } from '@/components/pressable';
import { useSession } from '@/context/session';
import { useAssetImage } from '@/lib/asset-image';
import { retryUpload, useAssetStatus } from '@/lib/asset-sync';
import { haptic } from '@/lib/haptics';
import type { AssetRef } from '@/lib/note-assets';
import { sharePhoto } from '@/lib/share';

const ACCENT = '#2563EB';

/** What the note screen lets a photo block do. */
export type ImageActions = {
  onDelete: (pageId: string, assetId: string) => void;
};

type Props = {
  pageId: string;
  asset: AssetRef;
  /** Width in pixels: the text column of the page. */
  width: number;
  readMode: boolean;
  actions: ImageActions;
};

/**
 * A photo inside the text flow. It shows the copy stored on the device (so it is instant and
 * works offline) and downloads it first when this device has never had it. A small chip shows
 * whether the upload is still waiting; tapping the photo opens a bar to share or delete it or, if the
 * server refused it, to try again.
 */
export function ImageBlock({ pageId, asset, width, readMode, actions }: Props) {
  const { noteId } = useNoteAssets();
  const { session } = useSession();
  const { uri, state, retry } = useAssetImage(noteId, asset.id, session);
  const status = useAssetStatus(asset.id);
  const [selected, setSelected] = useState(false);

  // The photo's own proportions, but never taller than 1.4 pages' width.
  const height = Math.max(40, Math.min(width * 1.4, (width * asset.height) / Math.max(1, asset.width)));
  const open = selected && !readMode;

  return (
    <View style={[styles.wrap, { width }]}>
      {open ? (
        <View style={styles.bar}>
          {status === 'failed' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Try uploading the photo again"
              onPress={() => void retryUpload(asset.id)}
              style={({ pressed }) => [styles.barButton, pressed && styles.pressed]}>
              <NoteIcon name="refresh" size={14} color="#2B2F36" />
              <Text style={styles.barText}>Retry upload</Text>
            </Pressable>
          ) : null}
          {uri ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Share the photo"
              onPress={() => void sharePhoto(uri, asset.mime).catch(() => haptic('error'))}
              style={({ pressed }) => [styles.barButton, pressed && styles.pressed]}>
              <NoteIcon name="share" size={14} color="#2B2F36" />
              <Text style={styles.barText}>Share</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            haptic="warning"
            accessibilityLabel="Delete the photo"
            onPress={() => actions.onDelete(pageId, asset.id)}
            style={({ pressed }) => [styles.barButton, pressed && styles.pressed]}>
            <NoteIcon name="trash" size={14} color="#B42318" />
            <Text style={[styles.barText, styles.danger]}>Delete</Text>
          </Pressable>
        </View>
      ) : null}

      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel="Photo"
        disabled={readMode}
        onPress={() => (state === 'missing' ? retry() : setSelected((value) => !value))}
        style={[styles.box, { width, height }, open && styles.boxSelected]}>
        {state === 'ready' && uri ? (
          <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" />
        ) : state === 'loading' ? (
          <ActivityIndicator color="#6B7280" />
        ) : (
          <View style={styles.missing}>
            <NoteIcon name="image" size={22} color="#6B7280" />
            <Text style={styles.missingText}>Photo unavailable. Tap to retry</Text>
          </View>
        )}

        {status !== 'synced' ? (
          <View style={[styles.chip, status === 'failed' && styles.chipFailed]}>
            <NoteIcon name={status === 'failed' ? 'warning' : 'cloud'} size={12} color="#FFFFFF" />
            <Text style={styles.chipText}>{status === 'failed' ? 'Not uploaded' : 'Uploading…'}</Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginVertical: 8,
  },
  box: {
    overflow: 'hidden',
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.04)',
  },
  boxSelected: {
    borderWidth: 1.5,
    borderColor: ACCENT,
  },
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  barButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 15,
    backgroundColor: '#F2F3F5',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#D5D8DD',
  },
  barText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#2B2F36',
  },
  danger: {
    color: '#B42318',
  },
  pressed: {
    opacity: 0.6,
  },
  missing: {
    alignItems: 'center',
    gap: 6,
    padding: 12,
  },
  missingText: {
    fontSize: 12,
    color: '#6B7280',
  },
  chip: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(17, 24, 39, 0.72)',
  },
  chipFailed: {
    backgroundColor: 'rgba(180, 35, 24, 0.92)',
  },
  chipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#FFFFFF',
  },
});
