import { StyleSheet } from 'react-native';

import { SvgArt } from '@/components/office/svg-art';

const WALL = '#312D47';
const WALL_LIGHT = '#403B5A';
const WALL_SIDE = '#1B1928';

/**
 * The floor, tiles and walls, drawn for the room's real size so it can grow with the number of
 * desks. `width` and `height` are in points; `unit` is one thousandth of the width.
 */
export function OfficeRoom({ width, height, unit }: { width: number; height: number; unit: number }) {
  const n = (value: number) => Math.round(value * 10) / 10;
  const wall = n(20 * unit);
  const top = n(44 * unit);
  const radius = n(60 * unit);
  const inner = n(42 * unit);
  const tile = 128 * unit;
  const floorWidth = n(width - wall * 2);
  const floorHeight = n(height - top - wall);

  let tiles = '';
  for (let x = wall + tile; x < width - wall - tile / 3; x += tile) {
    tiles += `M${n(x)} ${top}V${n(height - wall)}`;
  }
  for (let y = top + tile; y < height - wall - tile / 3; y += tile) {
    tiles += `M${wall} ${n(y)}H${n(width - wall)}`;
  }

  const rect = (x: number, y: number, w: number, h: number, r: number, fill: string, extra = '') =>
    `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(r)}" fill="${fill}" ${extra}/>`;
  const windowTop = 150 * unit;
  const windowBottom = 330 * unit;

  const markup =
    rect(0, 0, width, height, radius, WALL_LIGHT) +
    rect(0, 2 * unit, width, height - 2 * unit, radius, WALL) +
    // The inside face of the back wall, then the floor.
    rect(wall, wall, floorWidth, height - wall * 2, inner, WALL_SIDE) +
    rect(wall, top, floorWidth, floorHeight, inner, '#12111C') +
    rect(wall + 8 * unit, top + 8 * unit, floorWidth - 16 * unit, floorHeight - 14 * unit, inner, '#181726') +
    `<path d="${tiles}" stroke="#fff" stroke-opacity=".035" stroke-width="1"/>` +
    // The doorway in the back wall and the panel beside it.
    rect(350 * unit, 0, 40 * unit, top, 0, '#0B0A12') +
    rect(390 * unit, 0, 260 * unit, 22 * unit, 7 * unit, WALL_LIGHT) +
    // The front door.
    rect(395 * unit, height - wall, 170 * unit, wall, 0, '#0B0A12') +
    rect(405 * unit, height - wall + unit, 150 * unit, wall - 2 * unit, 5 * unit, WALL_LIGHT) +
    // A window in the left wall, and its light on the floor.
    `<path d="M${n(48 * unit)} ${n(windowTop + 24 * unit)}L${n(210 * unit)} ${n(windowTop + 110 * unit)}V${n(windowBottom + 130 * unit)}L${n(48 * unit)} ${n(windowBottom + 20 * unit)}Z" fill="#A9B4F5" opacity=".035"/>` +
    `<path d="M0 ${n(windowTop)}L${n(26 * unit)} ${n(windowTop + 14 * unit)}V${n(windowBottom - 14 * unit)}L0 ${n(windowBottom)}Z" fill="#8F97C9"/>` +
    `<path d="M${n(30 * unit)} ${n(windowTop + 17 * unit)}L${n(46 * unit)} ${n(windowTop + 28 * unit)}V${n(windowBottom + 6 * unit)}L${n(30 * unit)} ${n(windowBottom - 10 * unit)}Z" fill="#6A6FA3"/>`;

  return (
    <SvgArt
      viewWidth={n(width)}
      viewHeight={n(height)}
      width={width}
      markup={markup}
      style={StyleSheet.absoluteFill}
    />
  );
}
