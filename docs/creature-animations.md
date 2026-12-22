# Creature Animations

Short frame-by-frame animations of the frog-like creature, used to react to what the user did.

## Packs

`siso-client/assets/expressive-creatures.svg` is the source sheet: one mood per row, 7 frames per
row. `scripts/generate-creatures.mjs` splits it into one pack per mood in
`siso-client/src/lib/creature-packs/`, registered in `CREATURE_PACKS` (`src/lib/creatures.ts`).

| Row | Pack | Peak frame |
| --- | --- | --- |
| 1 | `happy` | smiling eyes with sparks |
| 2 | `sad` | tears |
| 3 | `confused` | eyes in different directions |
| 4 | `angry` | anger mark |
| 5 | `surprised` | exclamation marks |
| 6 | `love` | wink and heart |

The sheet has no labels, so the mood names are ours. The generator moves every frame to a shared
origin and width (the sheet's cells differ in size) and replaces the colors with `{ink}` and
`{eye}`, so packs follow the theme. Row and column positions are constants in the script: update
them if the sheet's layout changes, then run from `siso-client`:

```bash
node scripts/generate-creatures.mjs
```

## Component

```tsx
<CreatureAnimation mood="happy" size={240} loops={2} onFinish={leave} />
```

`components/creature-animation.tsx` draws the frames as SVG `data:` URIs through `expo-image`, so
there is no new native module and it ships by OTA. It loops forever unless `loops` is set. The peak
frame is held longer. With Reduce Motion on, only the peak frame is shown, and `onFinish` still
fires after the same time.

## Where it is used

- `app/automations/create.tsx`: a saved reminder shows the `happy` pack twice (about 3 seconds),
  then goes back to the list. Done skips it.
- `app/automations/[id]/index.tsx`: `components/random-creature.tsx` below the actions plays a random
  mood twice, then moves on to a different one. With Reduce Motion on it keeps one still pose.
