import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

const AVATAR_SIZE = 512;

export type PickAvatarResult =
  | { status: 'picked'; image: Blob }
  | { status: 'canceled' }
  | { status: 'denied' };

/**
 * Lets the user choose a photo, then crops it to a square and shrinks it to a small JPEG so the
 * upload stays well under the server's 256 KB limit.
 */
export async function pickAvatarImage(): Promise<PickAvatarResult> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    return { status: 'denied' };
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 1,
  });
  if (result.canceled || result.assets.length === 0) {
    return { status: 'canceled' };
  }

  const asset = result.assets[0];
  const context = ImageManipulator.ImageManipulator.manipulate(asset.uri);

  // Native editing already returns a square; the web picker has no crop UI, so center-crop here.
  if (asset.width > 0 && asset.height > 0 && asset.width !== asset.height) {
    const side = Math.min(asset.width, asset.height);
    context.crop({
      originX: Math.round((asset.width - side) / 2),
      originY: Math.round((asset.height - side) / 2),
      width: side,
      height: side,
    });
  }
  context.resize({ width: AVATAR_SIZE });

  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({
    format: ImageManipulator.SaveFormat.JPEG,
    compress: 0.8,
  });

  const response = await fetch(saved.uri);
  return { status: 'picked', image: await response.blob() };
}
