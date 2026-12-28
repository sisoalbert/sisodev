import { Image } from 'expo-image';
import type { StyleProp, ImageStyle } from 'react-native';

import { svgUri } from '@/lib/svg-uri';

type SvgArtProps = {
  /** Size of the drawing's own coordinate space. */
  viewWidth: number;
  viewHeight: number;
  /** SVG markup inside the root element, ASCII only. */
  markup: string;
  /** Drawn width; the height follows the drawing's proportions. */
  width: number;
  style?: StyleProp<ImageStyle>;
};

/** A decorative SVG drawing. Hidden from screen readers. */
export function SvgArt({ viewWidth, viewHeight, markup, width, style }: SvgArtProps) {
  return (
    <Image
      source={{
        uri: svgUri(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewWidth} ${viewHeight}">${markup}</svg>`
        ),
      }}
      accessible={false}
      aria-hidden
      accessibilityIgnoresInvertColors
      contentFit="fill"
      style={[{ width, height: (width * viewHeight) / viewWidth, pointerEvents: 'none' }, style]}
    />
  );
}
