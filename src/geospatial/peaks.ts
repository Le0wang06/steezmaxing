// Preset mountains. Coordinates are checked by `npm run check:peaks`, which
// decodes the real tiles and compares the highest point within 300 m of each
// coordinate against the known summit height.
//
// The Matterhorn (4478 m) and the Aiguille du Midi (3842 m) were tried first.
// Their coordinates are right, but the elevation source clips both spires:
// the highest decoded point is 4354 m and 3719 m at every zoom from 12 to 15,
// about 124 m short. The Breithorn (next to the Matterhorn above Zermatt) and
// Mont Blanc (above Chamonix) replace them; the data matches both.

export interface PeakPreset {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly summitM: number;
  readonly lat: number;
  readonly lon: number;
}

export const PEAKS: readonly PeakPreset[] = [
  {
    id: 'whistler',
    name: 'Whistler Peak',
    region: 'Coast Mountains, British Columbia',
    summitM: 2182,
    lat: 50.0589,
    lon: -122.9569,
  },
  {
    id: 'breithorn',
    name: 'Breithorn',
    region: 'Pennine Alps above Zermatt, Switzerland and Italy',
    summitM: 4164,
    lat: 45.9411,
    lon: 7.7475,
  },
  {
    id: 'mont-blanc',
    name: 'Mont Blanc',
    region: 'Mont Blanc massif above Chamonix, France and Italy',
    summitM: 4808,
    lat: 45.8326,
    lon: 6.8652,
  },
  {
    id: 'mount-hood',
    name: 'Mount Hood',
    region: 'Cascade Range, Oregon',
    summitM: 3429,
    lat: 45.3735,
    lon: -121.6959,
  },
  {
    id: 'mount-fuji',
    name: 'Mount Fuji',
    region: 'Honshu, Japan',
    summitM: 3776,
    lat: 35.3606,
    lon: 138.7274,
  },
];

export function findPeak(id: string): PeakPreset | undefined {
  return PEAKS.find((p) => p.id === id);
}
