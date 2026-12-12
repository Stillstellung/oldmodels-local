import type { SourceImageChoice } from '../generation/SourceImageChoices';

export type CuratedDeepDreamSource = SourceImageChoice & {
  alt: string;
  creator: string;
  source_url: string;
  license_label: string;
  license_url: string;
};

// Reviewed photograph inputs from docs/curation/deepdream-sources.md.
// This editorial list does not enable a runtime or modify the serving registry.
export const CURATED_DEEPDREAM_SOURCES: readonly CuratedDeepDreamSource[] = [
  {
    source_image_id: 'deepdream-src-sky-01', label: 'Clouds',
    thumbnail_url: '/sources/deepdream/deepdream-src-sky-01.jpg',
    sha256: '34d7228badd5f8749f5609a18a610c5bb4a9e456cd3564c1636ffc3538ff7260',
    alt: 'Broad white clouds above a green field and a distant line of trees.',
    rights_note: 'Aammell / Wikimedia Commons. CC0 1.0. Center crop and resize.',
    creator: 'Aammell',
    source_url: 'https://commons.wikimedia.org/wiki/File:Clouds_in_the_sky_landscape.jpg',
    license_label: 'CC0 1.0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  {
    source_image_id: 'deepdream-src-foliage-01', label: 'Blossoms',
    thumbnail_url: '/sources/deepdream/deepdream-src-foliage-01.jpg',
    sha256: '76a6651277b4e0112aebf6df3f70ddbfcdad68f8222de15d22dd0605a266bf1b',
    alt: 'Pale pink blossoms on mossy branches, with leaves and branches behind them.',
    rights_note: 'Syced / Wikimedia Commons. CC0 1.0. Center crop and resize.',
    creator: 'Syced',
    source_url: 'https://commons.wikimedia.org/wiki/File:Flowers_in_Guingamp_garden.jpg',
    license_label: 'CC0 1.0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
];
