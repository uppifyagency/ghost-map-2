import { describe, expect, it } from 'vitest';
import { chooseResult, geocoder, nominatimUrl, parseLatLon } from './geocode';

// Nominatim rows as ghost-map-pro tests/run-area-search-geocode-node.mjs records them.
const salernoCounty = { lat: '40.4194416', lon: '15.3106085', class: 'boundary', type: 'administrative', addresstype: 'county', display_name: 'Salerno (province)', boundingbox: ['39.9905158', '40.8487482', '14.4282965', '15.8064468'] };
const salernoCity = { lat: '40.6803601', lon: '14.7594542', class: 'boundary', type: 'administrative', addresstype: 'city', display_name: 'Salerno, Campania, Italia', boundingbox: ['40.6300', '40.7100', '14.7100', '14.8100'] };
const london = { lat: '51.5074', lon: '-0.1278', type: 'administrative', addresstype: 'city', display_name: 'London', boundingbox: ['51.28', '51.69', '-0.51', '0.33'] };

function serving(body: string | null): { calls: string[]; fetchText: (url: string) => Promise<string | null> } {
  const calls: string[] = [];
  return {
    calls,
    fetchText: async (url) => {
      calls.push(url);
      return body;
    },
  };
}

describe('geocoder', () => {
  it('takes "lat,lon" as it is, with no request', async () => {
    const s = serving(null);
    expect(await geocoder(s.fetchText)(' 44.6471, 10.9252 ')).toEqual({ center: { lat: 44.6471, lon: 10.9252 }, label: '44.6471, 10.9252' });
    expect(s.calls).toEqual([]);
    expect(parseLatLon('91,10')).toBeNull();
    expect(parseLatLon('Reggio, Emilia')).toBeNull();
  });

  it('asks Nominatim for a name and prefers the city node to the province around it', async () => {
    const s = serving(JSON.stringify([salernoCounty, salernoCity]));
    expect(await geocoder(s.fetchText)('Salerno')).toEqual({ center: { lat: 40.6803601, lon: 14.7594542 }, label: 'Salerno, Campania, Italia' });
    expect(s.calls).toEqual([nominatimUrl('Salerno')]);
    expect(nominatimUrl('Reggio Emilia')).toBe('https://nominatim.openstreetmap.org/search?q=Reggio%20Emilia&format=json&addressdetails=1&limit=10');
  });

  it('keeps a large settlement and falls back to the first row when none is usable', () => {
    expect(chooseResult([london])?.lat).toBe(51.5074);
    expect(chooseResult([salernoCounty])?.lat).toBe(40.4194416);
    expect(chooseResult([])).toBeNull();
    expect(chooseResult({ lat: '1', lon: '2' })).toBeNull();
    expect(chooseResult([{ lon: '2' }])).toBeNull();
  });

  it('answers null for an empty query, a failed request or a body that is not JSON', async () => {
    expect(await geocoder(serving('[]').fetchText)('  ')).toBeNull();
    expect(await geocoder(serving(null).fetchText)('Modena')).toBeNull();
    expect(await geocoder(serving('<html>').fetchText)('Modena')).toBeNull();
    expect(await geocoder(async () => Promise.reject(new Error('offline')))('Modena')).toBeNull();
  });
});
