import { useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';

import { CreatureAnimation } from '@/components/creature-animation';
import { CREATURE_PACKS, type CreatureMood } from '@/lib/creatures';

const MOODS = Object.keys(CREATURE_PACKS) as CreatureMood[];
const LOOPS_PER_MOOD = 2;

function randomMood(except?: CreatureMood): CreatureMood {
  const choices = MOODS.filter((mood) => mood !== except);
  return choices[Math.floor(Math.random() * choices.length)];
}

/** Decoration: a creature in a random mood that moves on to a different one every few seconds. */
export function RandomCreature({ size }: { size?: number }) {
  const reduceMotion = useReducedMotion();
  const [mood, setMood] = useState(() => randomMood());

  return (
    <CreatureAnimation
      key={mood}
      mood={mood}
      size={size}
      // With reduced motion it stays on one still pose instead of swapping between them.
      loops={reduceMotion ? Infinity : LOOPS_PER_MOOD}
      onFinish={() => setMood(randomMood(mood))}
    />
  );
}
