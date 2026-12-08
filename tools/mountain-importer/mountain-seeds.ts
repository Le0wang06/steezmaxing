// The hand-picked starting list for the curated mountains. Coordinates here are
// approximate: tools/mountain-importer/curate-mountains.ts looks each `search` name up on Wikidata
// (CC0), keeps the entity whose coordinates fall within a few km of the guess
// and that has an elevation, and writes the checked values to
// src/geospatial/mountains.ts together with a start chosen from the terrain.
//
// `kind: 'area'` is a ski area: the reference summit is its highest named peak.
// `kind: 'peak'` is a mountain ridden for the mountain itself.

export type Group =
  | 'Alps'
  | 'Pyrenees and Northern Europe'
  | 'Caucasus and Middle East'
  | 'Himalaya and Karakoram'
  | 'Japan'
  | 'Rockies and Canada'
  | 'Pacific coast and Alaska'
  | 'Andes'
  | 'New Zealand and Australia'
  | 'Volcanoes and surprises';

export interface Seed {
  readonly id: string;
  readonly name: string;
  /** Short place line shown under the name. */
  readonly region: string;
  readonly group: Group;
  readonly country: string;
  readonly kind: 'peak' | 'area';
  /** Extra words the search matches (the ski town, the old name). */
  readonly aliases: readonly string[];
  /** Approximate summit position, used only to pick the right Wikidata entity. */
  readonly lat: number;
  readonly lon: number;
  /** English label to look up on Wikidata. */
  readonly search: string;
  /** Pins the Wikidata entity when a name search picks the wrong one. */
  readonly qid?: string;
  readonly note?: string;
}

/**
 * Seeds the curate script leaves out, with the reason. They are listed in docs/MOUNTAINS.md ("Left out, and why").
 * Both found a start once the search began to insist on a strong start; they stay out until someone adds them on purpose.
 */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  kazbek: 'left out by choice: only about 254 m of vertical in the first window',
  'mount-shirouma': 'left out by choice: no start survived a few metres of nudging before',
};

export const SEEDS: readonly Seed[] = [
  // Alps
  { id: 'mont-blanc', name: 'Mont Blanc', region: 'Chamonix, France and Italy', group: 'Alps', country: 'FR', kind: 'peak', aliases: ['chamonix', 'courmayeur'], lat: 45.8326, lon: 6.8652, search: 'Mont Blanc' },
  { id: 'breithorn', name: 'Breithorn', region: 'Zermatt, Switzerland and Italy', group: 'Alps', country: 'CH', kind: 'peak', aliases: ['zermatt', 'cervinia', 'matterhorn glacier paradise'], lat: 45.9411, lon: 7.7475, search: 'Breithorn' },
  { id: 'matterhorn', name: 'Matterhorn', region: 'Zermatt, Switzerland and Italy', group: 'Alps', country: 'CH', kind: 'peak', aliases: ['zermatt', 'cervinia', 'monte cervino'], lat: 45.9763, lon: 7.6586, search: 'Matterhorn' },
  { id: 'grands-montets', name: 'Chamonix Grands Montets', region: 'Chamonix, France', group: 'Alps', country: 'FR', kind: 'area', aliases: ['chamonix', 'argentiere', 'mont blanc valley'], lat: 45.9667, lon: 6.9617, search: 'Aiguille des Grands Montets' },
  { id: 'grande-motte', name: 'Tignes Grande Motte', region: 'Tignes, France', group: 'Alps', country: 'FR', kind: 'area', aliases: ['tignes', 'val d isere', 'espace killy'], lat: 45.4917, lon: 6.9, search: 'Grande Motte' },
  { id: 'cime-caron', name: 'Val Thorens Cime Caron', region: 'Les Trois Vallées, France', group: 'Alps', country: 'FR', kind: 'area', aliases: ['val thorens', 'trois vallees', 'courchevel', 'meribel'], lat: 45.3, lon: 6.5833, search: 'Cime de Caron' },
  { id: 'la-meije', name: 'La Meije', region: 'La Grave, France', group: 'Alps', country: 'FR', kind: 'peak', aliases: ['la grave', 'les deux alpes', 'ecrins'], lat: 45.0, lon: 6.3086, search: 'La Meije' },
  { id: 'mont-fort', name: 'Verbier Mont Fort', region: 'Verbier, Switzerland', group: 'Alps', country: 'CH', kind: 'area', aliases: ['verbier', 'four valleys', '4 vallees'], lat: 46.0928, lon: 7.2917, search: 'Mont Fort' },
  { id: 'piz-corvatsch', name: 'St. Moritz Piz Corvatsch', region: 'St. Moritz, Switzerland', group: 'Alps', country: 'CH', kind: 'area', aliases: ['st moritz', 'saint moritz', 'sankt moritz', 'engadin', 'corvatsch', 'silvaplana'], lat: 46.408, lon: 9.816, search: 'Piz Corvatsch', qid: 'Q677288' },
  { id: 'weissfluh', name: 'Davos Weissfluh', region: 'Davos Klosters, Switzerland', group: 'Alps', country: 'CH', kind: 'area', aliases: ['davos', 'klosters', 'parsenn'], lat: 46.8333, lon: 9.8, search: 'Weissfluh', qid: 'Q670215' },
  { id: 'allalinhorn', name: 'Saas-Fee Allalinhorn', region: 'Saas-Fee, Switzerland', group: 'Alps', country: 'CH', kind: 'area', aliases: ['saas fee', 'saas-fee', 'mittelallalin'], lat: 46.0467, lon: 7.9611, search: 'Allalinhorn' },
  { id: 'jungfrau', name: 'Jungfrau', region: 'Bernese Oberland, Switzerland', group: 'Alps', country: 'CH', kind: 'peak', aliases: ['grindelwald', 'wengen', 'jungfraujoch', 'interlaken'], lat: 46.5367, lon: 7.9625, search: 'Jungfrau' },
  { id: 'titlis', name: 'Engelberg Titlis', region: 'Engelberg, Switzerland', group: 'Alps', country: 'CH', kind: 'area', aliases: ['engelberg'], lat: 46.7714, lon: 8.4375, search: 'Titlis' },
  { id: 'monte-rosa', name: 'Monte Rosa', region: 'Zermatt and Alagna, Switzerland and Italy', group: 'Alps', country: 'IT', kind: 'peak', aliases: ['dufourspitze', 'alagna', 'zermatt'], lat: 45.9369, lon: 7.8667, search: 'Monte Rosa' },
  { id: 'marmolada', name: 'Marmolada', region: 'Dolomites, Italy', group: 'Alps', country: 'IT', kind: 'peak', aliases: ['dolomites', 'arabba', 'canazei', 'cortina'], lat: 46.4333, lon: 11.85, search: 'Marmolada' },
  { id: 'valluga', name: 'St. Anton Valluga', region: 'St. Anton am Arlberg, Austria', group: 'Alps', country: 'AT', kind: 'area', aliases: ['st anton', 'sankt anton', 'arlberg', 'lech', 'zurs'], lat: 47.1333, lon: 10.2, search: 'Valluga' },
  { id: 'hahnenkamm', name: 'Kitzbühel Hahnenkamm', region: 'Kitzbühel, Austria', group: 'Alps', country: 'AT', kind: 'area', aliases: ['kitzbuhel', 'streif'], lat: 47.4, lon: 12.4, search: 'Hahnenkamm' },
  { id: 'grossglockner', name: 'Grossglockner', region: 'High Tauern, Austria', group: 'Alps', country: 'AT', kind: 'peak', aliases: ['glockner', 'heiligenblut', 'kaprun'], lat: 47.0742, lon: 12.6939, search: 'Grossglockner' },
  { id: 'zugspitze', name: 'Zugspitze', region: 'Garmisch-Partenkirchen, Germany and Austria', group: 'Alps', country: 'DE', kind: 'area', aliases: ['garmisch', 'partenkirchen'], lat: 47.4211, lon: 10.9853, search: 'Zugspitze' },
  // Pyrenees, Scandinavia, Scotland
  { id: 'aneto', name: 'Aneto', region: 'Maladeta, Pyrenees, Spain', group: 'Pyrenees and Northern Europe', country: 'ES', kind: 'peak', aliases: ['pyrenees', 'benasque', 'maladeta'], lat: 42.6317, lon: 0.6564, search: 'Aneto' },
  { id: 'pic-du-midi', name: 'Pic du Midi de Bigorre', region: 'Pyrenees, France', group: 'Pyrenees and Northern Europe', country: 'FR', kind: 'peak', aliases: ['pyrenees', 'la mongie', 'bareges', 'tourmalet'], lat: 42.9372, lon: 0.1425, search: 'Pic du Midi de Bigorre' },
  { id: 'galdhopiggen', name: 'Galdhøpiggen', region: 'Jotunheimen, Norway', group: 'Pyrenees and Northern Europe', country: 'NO', kind: 'peak', aliases: ['galdhopiggen', 'jotunheimen', 'norway'], lat: 61.6361, lon: 8.3125, search: 'Galdhøpiggen' },
  { id: 'kebnekaise', name: 'Kebnekaise', region: 'Swedish Lapland, Sweden', group: 'Pyrenees and Northern Europe', country: 'SE', kind: 'peak', aliases: ['sweden', 'lapland'], lat: 67.9, lon: 18.5167, search: 'Kebnekaise' },
  { id: 'areskutan', name: 'Åre Åreskutan', region: 'Åre, Sweden', group: 'Pyrenees and Northern Europe', country: 'SE', kind: 'area', aliases: ['are', 'areskutan'], lat: 63.3933, lon: 13.0733, search: 'Åreskutan' },
  { id: 'ben-nevis', name: 'Ben Nevis', region: 'Lochaber, Scotland', group: 'Pyrenees and Northern Europe', country: 'GB', kind: 'peak', aliases: ['scotland', 'nevis range', 'fort william', 'uk'], lat: 56.7969, lon: -5.0036, search: 'Ben Nevis' },
  // Caucasus and Middle East
  { id: 'elbrus', name: 'Mount Elbrus', region: 'Caucasus, Russia', group: 'Caucasus and Middle East', country: 'RU', kind: 'peak', aliases: ['caucasus', 'cheget'], lat: 43.355, lon: 42.4378, search: 'Mount Elbrus' },
  { id: 'kazbek', name: 'Mount Kazbek', region: 'Gudauri, Georgia', group: 'Caucasus and Middle East', country: 'GE', kind: 'peak', aliases: ['caucasus', 'gudauri', 'stepantsminda', 'georgia'], lat: 42.6992, lon: 44.5183, search: 'Mount Kazbek' },
  { id: 'damavand', name: 'Mount Damavand', region: 'Alborz, Iran', group: 'Caucasus and Middle East', country: 'IR', kind: 'peak', aliases: ['alborz', 'dizin', 'tehran'], lat: 35.9558, lon: 52.1097, search: 'Mount Damavand' },
  // Himalaya and Karakoram
  { id: 'everest', name: 'Mount Everest', region: 'Khumbu, Nepal and Tibet', group: 'Himalaya and Karakoram', country: 'NP', kind: 'peak', aliases: ['sagarmatha', 'chomolungma', 'himalaya'], lat: 27.9881, lon: 86.925, search: 'Mount Everest' },
  { id: 'k2', name: 'K2', region: 'Karakoram, Pakistan and China', group: 'Himalaya and Karakoram', country: 'PK', kind: 'peak', aliases: ['karakoram', 'godwin austen', 'chogori'], lat: 35.8825, lon: 76.5133, search: 'K2' },
  { id: 'cho-oyu', name: 'Cho Oyu', region: 'Khumbu, Nepal and Tibet', group: 'Himalaya and Karakoram', country: 'NP', kind: 'peak', aliases: ['himalaya'], lat: 28.0942, lon: 86.6606, search: 'Cho Oyu' },
  { id: 'nanga-parbat', name: 'Nanga Parbat', region: 'Gilgit-Baltistan, Pakistan', group: 'Himalaya and Karakoram', country: 'PK', kind: 'peak', aliases: ['himalaya', 'karakoram'], lat: 35.2372, lon: 74.5894, search: 'Nanga Parbat' },
  // Japan
  { id: 'mount-fuji', name: 'Mount Fuji', region: 'Honshu, Japan', group: 'Japan', country: 'JP', kind: 'peak', aliases: ['fujisan', 'fuji san'], lat: 35.3606, lon: 138.7274, search: 'Mount Fuji' },
  { id: 'mount-yotei', name: 'Mount Yōtei', region: 'Niseko, Hokkaido, Japan', group: 'Japan', country: 'JP', kind: 'peak', aliases: ['yotei', 'niseko', 'hokkaido', 'kutchan'], lat: 42.8269, lon: 140.8114, search: 'Mount Yōtei' },
  { id: 'mount-shirouma', name: 'Hakuba Shirouma', region: 'Hakuba, Nagano, Japan', group: 'Japan', country: 'JP', kind: 'area', aliases: ['hakuba', 'shirouma', 'happo one', 'nagano', 'japanese alps'], lat: 36.7586, lon: 137.7578, search: 'Mount Shirouma' },
  // Rockies and Canada
  { id: 'whistler', name: 'Whistler Peak', region: 'Whistler, British Columbia', group: 'Rockies and Canada', country: 'CA', kind: 'area', aliases: ['whistler', 'blackcomb', 'coast mountains', 'bc'], lat: 50.0589, lon: -122.9569, search: 'Whistler Mountain' },
  { id: 'mount-robson', name: 'Mount Robson', region: 'Canadian Rockies, British Columbia', group: 'Rockies and Canada', country: 'CA', kind: 'peak', aliases: ['rockies', 'jasper', 'canadian rockies'], lat: 53.1103, lon: -119.1569, search: 'Mount Robson' },
  { id: 'grand-teton', name: 'Grand Teton', region: 'Jackson Hole, Wyoming', group: 'Rockies and Canada', country: 'US', kind: 'peak', aliases: ['jackson hole', 'teton', 'tetons', 'wyoming'], lat: 43.7413, lon: -110.8025, search: 'Grand Teton' },
  { id: 'mount-elbert', name: 'Mount Elbert', region: 'Sawatch Range, Colorado', group: 'Rockies and Canada', country: 'US', kind: 'peak', aliases: ['colorado', 'leadville', 'aspen', 'rockies'], lat: 39.1178, lon: -106.4453, search: 'Mount Elbert' },
  { id: 'mount-washington', name: 'Mount Washington', region: 'White Mountains, New Hampshire', group: 'Rockies and Canada', country: 'US', kind: 'peak', aliases: ['new hampshire', 'tuckerman', 'white mountains', 'east coast'], lat: 44.2706, lon: -71.3033, search: 'Mount Washington' },
  // Pacific coast and Alaska
  { id: 'mount-hood', name: 'Mount Hood', region: 'Cascade Range, Oregon', group: 'Pacific coast and Alaska', country: 'US', kind: 'peak', aliases: ['oregon', 'timberline', 'cascades'], lat: 45.3735, lon: -121.6959, search: 'Mount Hood' },
  { id: 'mount-rainier', name: 'Mount Rainier', region: 'Cascade Range, Washington', group: 'Pacific coast and Alaska', country: 'US', kind: 'peak', aliases: ['washington', 'seattle', 'cascades'], lat: 46.8523, lon: -121.7603, search: 'Mount Rainier' },
  { id: 'mount-baker', name: 'Mount Baker', region: 'North Cascades, Washington', group: 'Pacific coast and Alaska', country: 'US', kind: 'peak', aliases: ['washington', 'cascades', 'bellingham'], lat: 48.7767, lon: -121.8144, search: 'Mount Baker' },
  { id: 'mount-shasta', name: 'Mount Shasta', region: 'Cascade Range, California', group: 'Pacific coast and Alaska', country: 'US', kind: 'peak', aliases: ['california', 'cascades'], lat: 41.4092, lon: -122.1949, search: 'Mount Shasta' },
  { id: 'mammoth-mountain', name: 'Mammoth Mountain', region: 'Sierra Nevada, California', group: 'Pacific coast and Alaska', country: 'US', kind: 'area', aliases: ['mammoth', 'mammoth lakes', 'sierra', 'california'], lat: 37.6308, lon: -119.0326, search: 'Mammoth Mountain' },
  { id: 'mount-whitney', name: 'Mount Whitney', region: 'Sierra Nevada, California', group: 'Pacific coast and Alaska', country: 'US', kind: 'peak', aliases: ['sierra nevada', 'california'], lat: 36.5786, lon: -118.2925, search: 'Mount Whitney' },
  { id: 'granite-chief', name: 'Palisades Tahoe Granite Chief', region: 'Lake Tahoe, California', group: 'Pacific coast and Alaska', country: 'US', kind: 'area', aliases: ['palisades', 'squaw valley', 'tahoe', 'lake tahoe', 'sierra'], lat: 39.195, lon: -120.2467, search: 'Granite Chief' },
  { id: 'denali', name: 'Denali', region: 'Alaska Range, Alaska', group: 'Pacific coast and Alaska', country: 'US', kind: 'peak', aliases: ['mckinley', 'mount mckinley', 'alaska'], lat: 63.0692, lon: -151.007, search: 'Denali' },
  // Andes
  { id: 'aconcagua', name: 'Aconcagua', region: 'Andes, Argentina', group: 'Andes', country: 'AR', kind: 'peak', aliases: ['mendoza', 'andes'], lat: -32.6532, lon: -70.0109, search: 'Aconcagua' },
  { id: 'villarrica', name: 'Villarrica Volcano', region: 'Pucón, Chile', group: 'Andes', country: 'CL', kind: 'peak', aliases: ['pucon', 'chile', 'volcan villarrica', 'andes'], lat: -39.4208, lon: -71.9394, search: 'Villarrica' },
  { id: 'osorno', name: 'Volcán Osorno', region: 'Los Lagos, Chile', group: 'Andes', country: 'CL', kind: 'peak', aliases: ['osorno', 'la burbuja', 'puerto varas', 'chile', 'andes'], lat: -41.1, lon: -72.493, search: 'Osorno', qid: 'Q858808' },
  { id: 'tronador', name: 'Cerro Tronador', region: 'Bariloche, Argentina and Chile', group: 'Andes', country: 'AR', kind: 'peak', aliases: ['bariloche', 'patagonia', 'andes'], lat: -41.161, lon: -71.888, search: 'Tronador', qid: 'Q422835' },
  // New Zealand and Australia
  { id: 'aoraki', name: 'Aoraki / Mount Cook', region: 'Southern Alps, New Zealand', group: 'New Zealand and Australia', country: 'NZ', kind: 'peak', aliases: ['mount cook', 'southern alps', 'new zealand'], lat: -43.595, lon: 170.1418, search: 'Aoraki / Mount Cook' },
  { id: 'ruapehu', name: 'Mount Ruapehu', region: 'Whakapapa, New Zealand', group: 'New Zealand and Australia', country: 'NZ', kind: 'area', aliases: ['whakapapa', 'turoa', 'north island', 'new zealand'], lat: -39.2817, lon: 175.5644, search: 'Mount Ruapehu' },
  { id: 'remarkables', name: 'The Remarkables', region: 'Queenstown, New Zealand', group: 'New Zealand and Australia', country: 'NZ', kind: 'area', aliases: ['queenstown', 'remarkables', 'new zealand'], lat: -45.072, lon: 168.808, search: 'Double Cone', qid: 'Q31700829' },
  { id: 'kosciuszko', name: 'Mount Kosciuszko', region: 'Snowy Mountains, Australia', group: 'New Zealand and Australia', country: 'AU', kind: 'peak', aliases: ['thredbo', 'perisher', 'snowy mountains', 'australia'], lat: -36.4558, lon: 148.2636, search: 'Mount Kosciuszko' },
  // Volcanoes and surprises
  { id: 'mauna-kea', name: 'Mauna Kea', region: 'Hawaii, United States', group: 'Volcanoes and surprises', country: 'US', kind: 'peak', aliases: ['hawaii', 'big island'], lat: 19.8207, lon: -155.4681, search: 'Mauna Kea' },
  { id: 'etna', name: 'Mount Etna', region: 'Sicily, Italy', group: 'Volcanoes and surprises', country: 'IT', kind: 'peak', aliases: ['sicily', 'linguaglossa', 'catania'], lat: 37.751, lon: 14.9934, search: 'Mount Etna' },
  { id: 'kilimanjaro', name: 'Kilimanjaro', region: 'Tanzania', group: 'Volcanoes and surprises', country: 'TZ', kind: 'peak', aliases: ['africa', 'tanzania', 'uhuru', 'kibo'], lat: -3.0674, lon: 37.3556, search: 'Mount Kilimanjaro' },
  { id: 'toubkal', name: 'Jbel Toubkal', region: 'High Atlas, Morocco', group: 'Volcanoes and surprises', country: 'MA', kind: 'peak', aliases: ['toubkal', 'oukaimeden', 'atlas', 'morocco', 'marrakech'], lat: 31.0583, lon: -7.9158, search: 'Toubkal' },
  { id: 'vinson', name: 'Vinson Massif', region: 'Ellsworth Mountains, Antarctica', group: 'Volcanoes and surprises', country: '', kind: 'peak', aliases: ['antarctica'], lat: -78.5254, lon: -85.6171, search: 'Vinson Massif' },
];
