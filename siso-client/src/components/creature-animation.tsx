import { Image } from 'expo-image';
import { useEffect, useEffectEvent, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { useTheme } from '@/hooks/use-theme';
import {
  CREATURE_ASPECT_RATIO,
  CREATURE_PACKS,
  type CreatureMood,
  creatureFrameUris,
} from '@/lib/creatures';

const FRAME_MS = 130;
const PEAK_MS = 520;

type CreatureAnimationProps = {
  mood: CreatureMood;
  /** Width in points; the height follows from the art. */
  size?: number;
  /** How many times to play before resting on the last frame. Loops forever by default. */
  loops?: number;
  /** Called once after the last loop (after the same time when motion is reduced). */
  onFinish?: () => void;
  /** `#rrggbb` colors; they follow the theme by default. */
  color?: string;
  eyeColor?: string;
  /** Read by screen readers. Without it the animation is treated as decoration. */
  accessibilityLabel?: string;
};

/** Plays one of the creature animation packs. Change `key` to replay it. */
export function CreatureAnimation({
  mood,
  size = 200,
  loops = Infinity,
  onFinish,
  color,
  eyeColor,
  accessibilityLabel,
}: CreatureAnimationProps) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const [index, setIndex] = useState(0);
  const finish = useEffectEvent(() => onFinish?.());

  const { frames, peak } = CREATURE_PACKS[mood];
  const frameCount = frames.length;
  const uris = creatureFrameUris(mood, color ?? theme.text, eyeColor ?? theme.background);
  const visible = reduceMotion ? peak : index;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let frame = 0;
    let played = 0;

    const scheduleNext = () => {
      timer = setTimeout(
        () => {
          if (frame === frameCount - 1) {
            played += 1;
            if (played >= loops) {
              finish();
              return;
            }
          }
          frame = (frame + 1) % frameCount;
          setIndex(frame);
          scheduleNext();
        },
        frame === peak ? PEAK_MS : FRAME_MS
      );
    };

    // With reduced motion the frame never changes, so only a finite run needs the timer.
    if (!reduceMotion || Number.isFinite(loops)) scheduleNext();
    return () => clearTimeout(timer);
  }, [frameCount, peak, loops, reduceMotion]);

  return (
    <View
      accessible={!!accessibilityLabel}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
      style={{ width: size, height: size / CREATURE_ASPECT_RATIO }}>
      {/* All frames stay mounted, so switching never waits for an image to decode. */}
      {uris.map((uri, i) => (
        <Image
          key={i}
          source={{ uri }}
          accessible={false}
          accessibilityIgnoresInvertColors
          contentFit="contain"
          style={[StyleSheet.absoluteFill, { opacity: i === visible ? 1 : 0 }]}
        />
      ))}
    </View>
  );
}
