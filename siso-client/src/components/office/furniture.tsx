import type { ImageStyle, StyleProp } from 'react-native';

import { SvgArt } from '@/components/office/svg-art';

/**
 * Top-down office furniture. Every piece scales from its `width`; soft shadows are stacked
 * translucent shapes, because native SVG renderers skip filters.
 */
type FurnitureProps = { width: number; style?: StyleProp<ImageStyle> };

/** What sits on a desk, so the desks do not all look the same. */
export const DESK_ITEMS = ['plant', 'coffee', 'book'] as const;
export type DeskItem = (typeof DESK_ITEMS)[number];

const LEAF = 'M0 0C-15 -14 -15 -38 0 -54C15 -38 15 -14 0 0Z';

/** Leaves around (x, y), about 54 units long at scale 1. */
function leaves(x: number, y: number, scale: number): string {
  const leaf = (angle: number, fill: string, size = 1) =>
    `<path transform="translate(${x} ${y}) rotate(${angle}) scale(${scale * size})" d="${LEAF}" fill="${fill}"/>`;
  return (
    leaf(-118, '#1F4A38', 0.8) +
    leaf(118, '#1F4A38', 0.8) +
    leaf(-62, '#28593F') +
    leaf(64, '#28593F') +
    leaf(-24, '#2F6848') +
    leaf(28, '#357350', 0.95)
  );
}

const DESK_ITEM_ART: Record<DeskItem, string> = {
  plant:
    '<ellipse cx="46" cy="66" rx="21" ry="19" fill="#A9A5B8"/><ellipse cx="46" cy="61" rx="21" ry="17" fill="#D6D3DF"/>' +
    '<ellipse cx="46" cy="60" rx="15" ry="11" fill="#2A2436"/>' +
    leaves(46, 58, 0.62) +
    '<rect x="240" y="50" width="30" height="30" rx="3" fill="#A8893F" transform="rotate(4 255 65)"/>' +
    '<rect x="240" y="47" width="30" height="29" rx="3" fill="#D9BB62" transform="rotate(4 255 62)"/>',
  coffee:
    '<circle cx="250" cy="66" r="19" fill="#3E394F" opacity=".5"/><rect x="262" y="55" width="13" height="13" rx="6" fill="#BDB9C9"/>' +
    '<circle cx="249" cy="62" r="17" fill="#D6D3DF"/><circle cx="249" cy="62" r="12" fill="#3A231C"/>',
  book:
    '<rect x="28" y="46" width="40" height="48" rx="4" fill="#2B2168"/><rect x="30" y="84" width="37" height="7" rx="2" fill="#C9C5DA"/>' +
    '<rect x="28" y="43" width="40" height="43" rx="4" fill="#46389A"/><path d="M36 44V86" stroke="#33287A" stroke-width="2"/>' +
    '<path d="M44 55H60" stroke="#7466C4" stroke-width="3" stroke-linecap="round"/>',
};

export function Desk({ item, ...props }: FurnitureProps & { item?: DeskItem }) {
  return (
    <SvgArt
      viewWidth={300}
      viewHeight={136}
      markup={
        '<defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#77718A"/><stop offset="1" stop-color="#676179"/></linearGradient></defs>' +
        '<rect x="0" y="16" width="300" height="120" rx="28" fill="#000" opacity=".12"/>' +
        '<rect x="4" y="14" width="292" height="116" rx="25" fill="#000" opacity=".18"/>' +
        '<rect x="4" y="8" width="292" height="114" rx="22" fill="#454059"/>' +
        '<rect x="4" y="2" width="292" height="110" rx="22" fill="url(#t)"/>' +
        '<path d="M26 3.5H274" stroke="#fff" stroke-opacity=".16" stroke-width="2" stroke-linecap="round"/>' +
        (item ? DESK_ITEM_ART[item] : '')
      }
      {...props}
    />
  );
}

/** Seen from behind; `lit` while its agent is replying. */
export function Monitor({ lit = false, ...props }: FurnitureProps & { lit?: boolean }) {
  return (
    <SvgArt
      viewWidth={90}
      viewHeight={46}
      markup={
        '<rect x="2" y="6" width="86" height="40" rx="6" fill="#000" opacity=".22"/>' +
        '<rect x="3" y="2" width="84" height="38" rx="5" fill="#171622"/>' +
        `<rect x="7" y="6" width="76" height="30" rx="3" fill="${lit ? '#2C3F4B' : '#211F2E'}"/>` +
        (lit
          ? '<path d="M15 15H48M15 22H62M15 29H40" stroke="#7FB8A8" stroke-width="3" stroke-linecap="round" opacity=".75"/>'
          : '')
      }
      {...props}
    />
  );
}

export function Chair(props: FurnitureProps) {
  return (
    <SvgArt
      viewWidth={100}
      viewHeight={60}
      markup={
        '<ellipse cx="50" cy="42" rx="48" ry="18" fill="#000" opacity=".22"/>' +
        '<path d="M5 0H95V18C95 38 76 48 50 48S5 38 5 18Z" fill="#2A273B"/>' +
        '<path d="M8 0H92V14C92 32 74 41 50 41S8 32 8 14Z" fill="#3A3650"/>' +
        '<path d="M14 21C20 31 34 35 50 35S80 31 86 21" fill="none" stroke="#4B4664" stroke-width="3" stroke-linecap="round"/>'
      }
      {...props}
    />
  );
}

export function Plant(props: FurnitureProps) {
  return (
    <SvgArt
      viewWidth={120}
      viewHeight={120}
      markup={
        '<ellipse cx="60" cy="98" rx="36" ry="16" fill="#000" opacity=".25"/>' +
        '<ellipse cx="60" cy="92" rx="27" ry="19" fill="#211E30"/><ellipse cx="60" cy="84" rx="27" ry="17" fill="#322E46"/>' +
        '<ellipse cx="60" cy="83" rx="20" ry="11" fill="#15131F"/>' +
        leaves(60, 78, 1.22)
      }
      {...props}
    />
  );
}

export function Bookshelf(props: FurnitureProps) {
  return (
    <SvgArt
      viewWidth={134}
      viewHeight={104}
      markup={
        '<rect x="0" y="34" width="134" height="70" rx="16" fill="#000" opacity=".18"/>' +
        '<rect x="3" y="28" width="128" height="70" rx="13" fill="#252236"/><rect x="3" y="22" width="128" height="66" rx="13" fill="#383450"/>' +
        '<rect x="20" y="20" width="14" height="52" rx="2" fill="#4A3C9C"/><rect x="37" y="32" width="13" height="40" rx="2" fill="#8A83AE" transform="rotate(-8 43 52)"/>' +
        '<ellipse cx="88" cy="66" rx="19" ry="13" fill="#1B1928"/>' +
        leaves(88, 62, 0.85)
      }
      {...props}
    />
  );
}

/** A couch and a round table on a striped rug. */
export function Lounge(props: FurnitureProps) {
  const stripes = [22, 40, 58, 76, 94, 112]
    .map((x) => `<path d="M${x} 6V204" stroke="#0F0E19" stroke-width="3" opacity=".55"/>`)
    .join('');
  return (
    <SvgArt
      viewWidth={226}
      viewHeight={212}
      markup={
        '<rect x="2" y="2" width="130" height="206" rx="20" fill="#1C1A2A" stroke="#2A273B" stroke-width="2"/>' +
        stripes +
        '<ellipse cx="70" cy="158" rx="35" ry="33" fill="#000" opacity=".25"/><circle cx="70" cy="153" r="31" fill="#2F2A5C"/><circle cx="70" cy="147" r="31" fill="#433D7C"/>' +
        '<path d="M158 10H206A18 18 0 0 1 224 28V186A24 24 0 0 1 200 210H158A18 18 0 0 1 140 192V178A18 18 0 0 1 156 160V28Z" fill="#000" opacity=".22"/>' +
        '<path d="M172 2H204A18 18 0 0 1 222 20V180A22 22 0 0 1 200 202H158A18 18 0 0 1 140 184V174A16 16 0 0 1 156 158V18A16 16 0 0 1 172 2Z" fill="#2F2A5C"/>' +
        '<path d="M172 2H204A18 18 0 0 1 222 20V172A22 22 0 0 1 200 194H158A18 18 0 0 1 140 176A18 18 0 0 1 156 158V18A16 16 0 0 1 172 2Z" fill="#433D7C"/>' +
        '<path d="M172 28H182A8 8 0 0 1 190 36V146A12 12 0 0 1 178 158H172Z" fill="#393369"/>'
      }
      {...props}
    />
  );
}

export function Bin(props: FurnitureProps) {
  return (
    <SvgArt
      viewWidth={70}
      viewHeight={80}
      markup={
        '<ellipse cx="35" cy="58" rx="34" ry="21" fill="#000" opacity=".25"/><path d="M5 32H65V48A30 28 0 0 1 5 48Z" fill="#262337"/>' +
        '<circle cx="35" cy="32" r="30" fill="#3A3650"/><circle cx="35" cy="32" r="21" fill="#0E0D16"/><ellipse cx="35" cy="42" rx="13" ry="9" fill="#2A273B"/>'
      }
      {...props}
    />
  );
}
