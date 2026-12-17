import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import { importImage } from '@/lib/asset-store';
import { enqueueUpload } from '@/lib/asset-sync';
import {
  type AssetRef,
  fitWithin,
  IMAGE_QUALITY,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  newAssetId,
} from '@/lib/note-assets';

export type PickNoteImageResult =
  | { status: 'picked'; asset: AssetRef }
  | { status: 'canceled' }
  | { status: 'failed'; message: string };

/**
 * Lets the user choose a photo, shrinks it to at most 2048 px on the long side as a JPEG, copies
 * it into the device's own storage and queues its upload, in that order. When this resolves the
 * photo is safe on the device even if the note is never saved or the app is killed; the upload
 * happens in the background (`asset-sync.ts`).
 */
export async function pickNoteImage(noteId: string, userId: string): Promise<PickNoteImageResult> {
  // The system photo picker needs no library permission for images (Expo: "No permissions
  // request is necessary for launching the image library"), so there is nothing to ask for.
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
  if (picked.canceled || picked.assets.length === 0) {
    return { status: 'canceled' };
  }

  try {
    const source = picked.assets[0];
    const context = ImageManipulator.ImageManipulator.manipulate(source.uri);
    if (source.width > 0 && source.height > 0) {
      const fit = fitWithin(source.width, source.height, MAX_IMAGE_EDGE);
      if (fit.width !== source.width) {
        context.resize({ width: fit.width });
      }
    }
    const rendered = await context.renderAsync();
    const saved = await rendered.saveAsync({
      format: ImageManipulator.SaveFormat.JPEG,
      compress: IMAGE_QUALITY,
    });

    const id = newAssetId();
    const bytes = await importImage(id, saved.uri);
    if (bytes > MAX_IMAGE_BYTES) {
      return { status: 'failed', message: 'This photo is too large' };
    }

    const asset: AssetRef = {
      id,
      kind: 'image',
      mime: 'image/jpeg',
      bytes,
      width: saved.width,
      height: saved.height,
    };
    await enqueueUpload({
      assetId: id,
      noteId,
      userId,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
    });
    return { status: 'picked', asset };
  } catch {
    return { status: 'failed', message: 'Could not add this photo' };
  }
}
