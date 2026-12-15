// Sample places for the parity and backup tests: every column filled somewhere, awkward values everywhere.
import { epoch, parseFeatureId, reviewId } from '../contract/ids';
import type { EmailStatus, Place, Review } from '../contract/model';
import { makePlace, stamp } from './test-support';

export const AWKWARD = [
  'Pizzeria "Da Mario", Verona',
  'riga uno\nriga due',
  '=HYPERLINK("http://evil.example","x")',
  '+cmd|calc',
  '-2 Piazza "Erbe"\r\nVerona',
  '@SUM(1)',
  '\tTabbed',
  'Caffè Città, Forlì',
  'Ñandú über straße',
  'cmd|/C calc',
  '%PATH%',
  '!macro',
  '^caret',
  'semi;colon',
  'pipe | inside',
  "O'Brien & Figli",
  '  spaced  ',
  'pizza 🍕 forno',
  '\r=carriage',
] as const;

const PHONES = [
  '045 123 4567', '+39 333 000 1111', '3331234567', '333.123.4567', '0612345678', '06 1234 5678',
  '0712345678', '01511234567', '612345678', '07123456789', '=1+1', '"quoted" 045', '(045) 12-34',
  '+44 20 7946 0958', '0039 045 1234', '-045 1', '@045',
] as const;

const PIVA = ['01234567897', '00000000001', ' 00123456789 ', '=1+1 "IT" 0123', 'IT01234567897', '+00012'] as const;
const CF = ['TSTZZZ90A01Z000X', 'tstzzz90a01z000x', '0123456789A', '-CF'] as const;

const EMAIL_SETS: readonly (readonly string[] | null)[] = [
  ['info@damario.example', 'office@yourcompany.com'],
  ['a@x.com', 'Bob@Hostile.example'],
  ['Info@Uno.example', 'info@uno.example'],
  ['bo@due.example; co@due.example'],
  ['x@pec.example.it'],
  ['info@pec.example.it', 'sales@shop.it'],
  ['noreply@shop.it'],
  ['0123456789abcdef0123@hex.it'],
  ['user@domain.com'],
  ['someone@negoziowix.com', 'x@mail.wix.com'],
  ['+promo@shop.it', 'ok@shop.it'],
  ['MARIO.ROSSI@GMAIL.COM', 'info@site.example', 'commerciale@site.example'],
  [],
  null,
  ['-dash@shop.it'],
  ['contatti@città.example', 'Contatti@Città.example'],
];

const STATUSES: readonly EmailStatus[] = ['none', 'no_email', 'error', 'blocked'];

const CENTER = { lat: 45.44, lon: 10.99 };

/** Data only the old extension stored. The parity test feeds it to the old exporter. */
export type LegacyExtras = {
  readonly partitaIvaRaw?: string;
  readonly orderOnlineUrl?: string;
  readonly orderOnlineSource?: string;
  readonly creditCards?: readonly string[];
  readonly categoryDisplays?: readonly string[];
  readonly primaryBucket?: number;
};

export type Sample = { readonly place: Place; readonly extras: LegacyExtras };

const at = <T>(list: readonly T[], i: number): T => {
  const v = list[i % list.length];
  if (v === undefined) throw new Error('empty list');
  return v;
};

const featureIdOf = (cid: number) => parseFeatureId(`0x47819f${(cid % 4096).toString(16)}:0x${cid.toString(16)}`);

function sample(i: number): Sample {
  const cid = 1000 + i;
  const emails = at(EMAIL_SETS, i);
  const hasEmails = emails !== null && emails.length > 0;
  const geo = i % 7;
  // 0: inside the radius, 1: outside, 2: stamped without coordinates, else no stamp.
  const place = makePlace(cid, {
    title: at(AWKWARD, i),
    category: at(AWKWARD, i + 3),
    phone: i % 9 === 8 ? null : at(PHONES, i),
    website: i % 5 === 4 ? null : `https://site${i}.example/path?q=a,b`,
    websiteDomain: i % 5 === 4 ? null : i % 2 === 0 ? `site${i}.example` : null,
    address: at(AWKWARD, i + 1),
    addressFormatted: `Via Roma, ${i}, 37100 Verona VR`,
    postcode: i % 3 === 0 ? '00123' : '37100',
    city: i % 4 === 0 ? 'Forlì' : 'Verona',
    province: 'VR',
    countryCode: 'IT',
    timezone: 'Europe/Rome',
    adminRegions: ['Eurasia', 'Italia', 'Veneto', 'Verona', 'Europa Unita', 'A', 'B', 'C'],
    latitude: geo === 0 ? CENTER.lat + 0.01 : geo === 1 ? CENTER.lat + 0.5 : geo === 2 ? null : 45 + i / 100,
    longitude: geo === 0 ? CENTER.lon : geo === 1 ? CENTER.lon + 0.5 : geo === 2 ? null : -(i / 10),
    stamp: geo <= 2 ? stamp(CENTER.lat, CENTER.lon, 5) : null,
    rating: i % 6 === 0 ? 0 : 3 + (i % 20) / 10,
    reviewCount: i % 6 === 1 ? 0 : i % 6 === 2 ? null : 100 * i + 7,
    reviewDistribution: i % 3 === 0 ? { '5': 953, '4': 397, '3': 100, '2': 41, '1': 46 } : null,
    reviewThemes: i % 2 === 0 ? [{ label: 'impasto|leggero', count: 12 }, { label: at(AWKWARD, i), count: 4 }] : [],
    reviewSnippet: `"Ottima", davvero ${at(AWKWARD, i + 5)}`,
    openingHours: 'Lun-Ven 12-15,\n19-23',
    hoursWeekly: [
      { day: 'lunedì', hours: '12:30-15,19-23' },
      { day: 'martedì', hours: '' },
      { day: 'mercoledì', hours: 'Aperto 24 ore' },
    ],
    openStatusShort: i % 2 ? 'Aperto' : 'Chiuso',
    openStatusFull: 'Aperto ⋅ Chiude alle 23',
    description: at(AWKWARD, i + 7),
    claimStatus: i % 2 ? 'claimed' : 'unclaimed',
    lastUpdatedByOwner: '2 settimane fa',
    googleMapsUrl: `https://www.google.com/maps?cid=${cid}`,
    placeId: `ChIJ${cid}`,
    featureId: featureIdOf(cid),
    knowledgeGraphId: `/g/11abc${i}`,
    categoryNames: ['Pizzeria', 'Ristorante | italiano', at(AWKWARD, i)],
    categoryCodes: ['pizza_restaurant', 'italian_restaurant'],
    searchResultType: 'place',
    priceRange: '10-20 €',
    priceHistogram: [
      { bucket: '10-20 €', reviewCount: 581, ratio: 0.294 },
      { bucket: '20-30 €', reviewCount: i % 2 ? null : 1021, ratio: 0.516 },
    ],
    reservationUrl: `https://book.example/${i}`,
    reservationDomain: 'book.example',
    primaryPhotoUrl: 'https://lh3.example/photo.jpg',
    ownerName: at(AWKWARD, i + 2),
    ownerId: '1122334455',
    ownerPhotoUrl: 'https://lh3.example/owner.jpg',
    serviceOptions: [
      { category: 'Servizio', name: "Tavoli all'aperto" },
      { category: 'Servizio', name: 'Asporto, veloce; sì | no' },
      { category: '', name: 'Senza categoria' },
    ],
    emails,
    pec: i % 4 === 3 ? ['amministrazione@pec.azienda.it'] : null,
    social:
      i % 3 === 2
        ? null
        : { facebook: `https://facebook.com/${i}`, instagram: at(AWKWARD, i), twitter: i % 2 ? null : `https://twitter.com/${at(AWKWARD, i + 8)}`, linkedin: 'https://linkedin.com/company/x' },
    partitaIva: at(PIVA, i),
    codiceFiscale: at(CF, i),
    emailStatus: hasEmails ? 'found' : at(STATUSES, i),
    emailCheckedAt: i % 3 === 1 ? null : Date.UTC(2026, 11, 1, 10, i, 0),
    reviewsFetched: i % 4,
  });
  const extras: LegacyExtras =
    i % 5 === 0
      ? {
          partitaIvaRaw: '=1+1 "IT" 0123',
          orderOnlineUrl: 'https://order.example/x',
          orderOnlineSource: 'Just Eat',
          creditCards: ['Carte di credito', 'Carte di debito, NFC'],
          categoryDisplays: ['Pizza=Top', 'Italiano'],
          primaryBucket: 1,
        }
      : {};
  return { place, extras };
}

export const SAMPLES: readonly Sample[] = Array.from({ length: 42 }, (_, i) => sample(i));

const at2 = (i: number): number => Date.UTC(2026, 10, 1 + (i % 28), 9, 0, 0);
const RATINGS = [1, 2, 3, 4, 5] as const;

export const SAMPLE_REVIEWS: readonly Review[] = SAMPLES.slice(0, 12).flatMap(({ place }, i) =>
  [0, 1].map((j) => ({
    placeKey: place.key,
    reviewId: reviewId(`r-${i}-${j}`),
    epoch: epoch(1),
    rating: at(RATINGS, i + j),
    text: at(AWKWARD, i + j),
    language: j === 0 ? 'it' : null,
    publishedAt: j === 0 ? at2(i) : null,
    editedAt: i % 2 ? at2(i + 1) : null,
    ownerReply: j === 0 ? { text: at(AWKWARD, i + 4), at: i % 3 ? at2(i + 2) : null } : null,
    author: i % 2 ? { name: at(AWKWARD, i + 6) } : null,
    fetchedAt: at2(i + 3),
  })),
);
