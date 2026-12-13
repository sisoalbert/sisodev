import { Image } from 'expo-image';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { StyleSheet, useColorScheme, View } from 'react-native';
import Animated, { Easing, Keyframe } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

const DURATION = 600;
const SPLASH_BG_LIGHT = '#F4F1E8';
const SPLASH_BG_DARK = '#1A1A17';

export function AnimatedSplashOverlay({ ready = true }: { ready?: boolean }) {
  const [animate, setAnimate] = useState(false);
  const [visible, setVisible] = useState(true);
  const [laidOut, setLaidOut] = useState(false);
  const isDark = useColorScheme() === 'dark';

  useEffect(() => {
    if (ready && laidOut && !animate) {
      SplashScreen.hideAsync().finally(() => {
        setAnimate(true);
      });
    }
  }, [ready, laidOut, animate]);

  if (!visible) return null;

  const splashKeyframe = new Keyframe({
    0: {
      transform: [{ scale: 1 }],
      opacity: 1,
    },
    20: {
      opacity: 1,
    },
    70: {
      opacity: 0,
      easing: Easing.elastic(0.7),
    },
    100: {
      opacity: 0,
      transform: [{ scale: 1 }],
      easing: Easing.elastic(0.7),
    },
  });

  // Mirrors the native splash (expo-splash-screen plugin in app.json) so the hand-off is seamless.
  const image = (
    <Image
      style={styles.splashImage}
      source={
        isDark
          ? require('@/assets/images/splash-icon-dark.png')
          : require('@/assets/images/splash-icon.png')
      }
    />
  );
  const overlayStyle = [
    styles.splashOverlay,
    { backgroundColor: isDark ? SPLASH_BG_DARK : SPLASH_BG_LIGHT },
  ];

  return animate ? (
    <Animated.View
      entering={splashKeyframe.duration(DURATION).withCallback((finished) => {
        'worklet';
        if (finished) {
          scheduleOnRN(setVisible, false);
        }
      })}
      style={overlayStyle}>
      {image}
    </Animated.View>
  ) : (
    <View
      onLayout={() => {
        setLaidOut(true);
      }}
      style={overlayStyle}>
      {image}
    </View>
  );
}

const styles = StyleSheet.create({
  splashImage: {
    width: 200,
    height: 127,
  },
  splashOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
  },
});
