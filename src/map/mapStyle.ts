import type { StyleSpecification } from 'maplibre-gl'

export const MAP_CENTER: [number, number] = [-122.416, 37.781]

export const OSM_RASTER_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    'osm-raster': {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>',
    },
  },
  layers: [
    { id: 'osm-background', type: 'background', paint: { 'background-color': '#171d1e' } },
    {
      id: 'osm-raster-layer',
      type: 'raster',
      source: 'osm-raster',
      paint: { 'raster-saturation': -0.5, 'raster-contrast': 0.08 },
    },
  ],
}
