/**
 * Turns OpenStreetMap facility records into the data shown on facility cards.
 *
 * Every function here reports only what the OSM record states. A missing tag
 * never implies that an address, phone number or service exists.
 */
import type { Hospital } from '../components/HospitalMap';

/** Raw element returned by the Overpass API (`out center` output). */
export interface OverpassElement {
  type?: string;
  id?: number | string;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}

/** Great-circle distance in km between two points (haversine formula). */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** First non-empty value among the given tag keys. */
function firstTag(tags: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const value = tags[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** Drops empty parts and case-insensitive repeats ("Lagos, Lagos"). */
function joinParts(parts: string[]): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (!part || seen.has(key)) continue;
    seen.add(key);
    kept.push(part);
  }
  return kept.join(', ');
}

/** Area-level `addr:*` components: suburb, city and state. */
function areaParts(tags: Record<string, string>): string[] {
  return [
    firstTag(tags, ['addr:suburb', 'addr:neighbourhood', 'addr:quarter']),
    firstTag(tags, ['addr:city', 'addr:district']),
    firstTag(tags, ['addr:state', 'addr:province']),
  ];
}

/**
 * Street-level address built only from documented OSM `addr:*` keys.
 *
 * Requires `addr:street`, or `addr:place` with a house number (OSM uses
 * `addr:place` for places without named streets). Otherwise falls back to
 * `addr:full`, the OSM key for a free-text address. Returns '' when none of
 * these exist, so the card shows "Address not listed". Free-text tags such
 * as `description` or `note`, and area-only tags, are never used as an
 * address; see buildApproximateArea for area context.
 */
export function buildAddress(tags: Record<string, string>): string {
  const houseNumber = firstTag(tags, ['addr:housenumber']);
  const street = firstTag(tags, ['addr:street']);
  const place = firstTag(tags, ['addr:place']);

  let firstLine = '';
  if (street) firstLine = houseNumber ? `${houseNumber} ${street}` : street;
  else if (place && houseNumber) firstLine = `${houseNumber} ${place}`;

  if (!firstLine) return firstTag(tags, ['addr:full']);

  return joinParts([
    firstLine,
    ...areaParts(tags),
    firstTag(tags, ['addr:postcode']),
  ]);
}

/**
 * Approximate area (e.g. "Surulere, Lagos") for records that have area-level
 * `addr:*` tags but no street address. Shown as context, never as a verified
 * address. Returns '' when the record has a street address or no area tags.
 */
export function buildApproximateArea(tags: Record<string, string>): string {
  if (buildAddress(tags)) return '';
  return joinParts([firstTag(tags, ['addr:place']), ...areaParts(tags)]);
}

const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15; // E.164 maximum

/**
 * A trailing extension: a digit, then "extension", "ext" / "ext." or "x",
 * then the extension digits at the very end, e.g. "0803 123 4567 ext. 12",
 * "+234 1 234 5678 x9". Group 1 is the last digit of the main number.
 */
const TRAILING_EXTENSION =
  /(\d)\s*(?:extension|ext\.?|x)\s*[.:#-]?\s*\d{1,6}\s*$/i;

/**
 * Removes a trailing extension so it is never dialled as part of the main
 * number. Returns null when an extension marker remains anywhere else
 * (e.g. "ext 12 0803…", "Fax …"), because the number cannot be separated
 * from it with confidence.
 */
function mainNumberWithoutExtension(candidate: string): string | null {
  const match = TRAILING_EXTENSION.exec(candidate);
  const main = match ? candidate.slice(0, match.index + 1) : candidate;
  // Every marker ("ext", "extension", "x") contains an "x".
  return /x/i.test(main) ? null : main;
}

/**
 * Returns a number safe to place in a `tel:` URL, or null.
 *
 * OSM stores several numbers in one tag separated by ";" (commas also appear
 * in practice). The first candidate with a plausible digit count is used.
 * Extensions are dropped; only digits and a single leading "+" are kept.
 */
export function getDialablePhone(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  for (const candidate of raw.split(/[;,]/)) {
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const main = mainNumberWithoutExtension(trimmed);
    if (!main) continue;
    const digits = main.replace(/\D/g, '');
    if (
      digits.length >= MIN_PHONE_DIGITS &&
      digits.length <= MAX_PHONE_DIGITS
    ) {
      return (trimmed.startsWith('+') ? '+' : '') + digits;
    }
  }
  return null;
}

/**
 * Phone tags in order of preference. `phone` and `contact:phone` are the
 * documented keys; `contact:mobile` is documented for mobile numbers;
 * `telephone` is non-standard but was already supported.
 */
const PHONE_TAG_KEYS = [
  'phone',
  'contact:phone',
  'contact:mobile',
  'telephone',
];

/** The first phone tag value that contains a dialable number, or ''. */
export function getFacilityPhone(tags: Record<string, string>): string {
  for (const key of PHONE_TAG_KEYS) {
    const value = tags[key];
    if (getDialablePhone(value)) return value.trim();
  }
  return '';
}

export const UNNAMED_FACILITY = 'Unnamed health facility';

export function getFacilityName(tags: Record<string, string>): string {
  return (
    firstTag(tags, ['name', 'name:en', 'official_name']) || UNNAMED_FACILITY
  );
}

/** Facility types for the `amenity` / `healthcare` values the query fetches. */
const AMENITY_TYPES = new Map([
  ['hospital', 'Hospital'],
  ['clinic', 'Clinic'],
  ['doctors', "Doctor's practice"],
]);
const HEALTHCARE_TYPES = new Map([
  ['hospital', 'Hospital'],
  ['clinic', 'Clinic'],
  ['doctor', "Doctor's practice"],
  ['birthing_centre', 'Birthing centre'],
  ['midwife', 'Midwife'],
]);

/** Type label from `amenity` first, then `healthcare`; never guessed. */
export function facilityTypeLabel(tags: Record<string, string>): string {
  return (
    AMENITY_TYPES.get(tags.amenity) ??
    HEALTHCARE_TYPES.get(tags.healthcare) ??
    'Health facility'
  );
}

export interface Badge {
  label: string;
  highlight?: boolean;
}

export interface FacilityDetails {
  badges: Badge[];
  /** True only when the OSM record explicitly lists a maternity-related service. */
  hasMaternityInfo: boolean;
  /** Other recorded specialities, shown as text so none are hidden. */
  otherSpecialities: string[];
}

export const MATERNITY_NOT_CONFIRMED =
  'Maternity services not confirmed in available data. Call the facility to confirm.';

function humanize(value: string): string {
  const text = value.replace(/_/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Describes a facility strictly from what its OSM record states.
 * A missing tag never implies that a service exists, and never implies that
 * it is absent either: the card says "not confirmed", not "not offered".
 */
export function describeFacility(
  tags: Record<string, string>
): FacilityDetails {
  const typeLabel = facilityTypeLabel(tags);
  const badges: Badge[] = [{ label: typeLabel, highlight: true }];

  const specialities = (tags['healthcare:speciality'] ?? '')
    .split(';')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  let obstetrics = false;
  let gynaecology = false;
  let midwifery = tags.healthcare === 'midwife';
  let maternity = false;
  const birthingCentre = tags.healthcare === 'birthing_centre';
  const otherSpecialities: string[] = [];

  for (const speciality of specialities) {
    let matched = false;
    if (speciality.includes('obstetric')) {
      obstetrics = true;
      matched = true;
    }
    if (speciality.includes('gynaecolog') || speciality.includes('gynecolog')) {
      gynaecology = true;
      matched = true;
    }
    if (speciality.includes('midwi')) {
      midwifery = true;
      matched = true;
    }
    if (speciality.includes('maternity')) {
      maternity = true;
      matched = true;
    }
    if (!matched) otherSpecialities.push(humanize(speciality));
  }

  // Recorded maternity-related services first, so they are always visible.
  // Skip a service badge that would only repeat the facility type label.
  if (obstetrics) badges.push({ label: 'Obstetrics (listed)' });
  if (midwifery && typeLabel !== 'Midwife')
    badges.push({ label: 'Midwifery (listed)' });
  if (maternity) badges.push({ label: 'Maternity (listed)' });
  if (birthingCentre && typeLabel !== 'Birthing centre')
    badges.push({ label: 'Birthing centre (listed)' });
  // Gynaecology alone is not obstetric or maternity care.
  if (gynaecology) badges.push({ label: 'Gynaecology (listed)' });

  // OSM `emergency=yes` on a hospital means it is equipped for emergencies.
  // `emergency=no` only says emergency care is not listed in the record; it
  // is not proof that the facility has no emergency department.
  if (tags.emergency === 'yes') badges.push({ label: 'Emergency (listed)' });
  else if (tags.emergency === 'no')
    badges.push({ label: 'Emergency care not listed (OSM)' });

  if (tags.beds && /^\d+$/.test(tags.beds.trim()))
    badges.push({ label: `${tags.beds.trim()} beds` });
  const operatorType = tags['operator:type'];
  if (operatorType === 'public') badges.push({ label: 'Public operator' });
  else if (operatorType === 'government')
    badges.push({ label: 'Government-operated' });
  else if (operatorType === 'private') badges.push({ label: 'Private' });
  if (tags.wheelchair === 'yes') badges.push({ label: 'Wheelchair Access' });

  return {
    badges,
    hasMaternityInfo: obstetrics || midwifery || maternity || birthingCentre,
    otherSpecialities,
  };
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function buildHospital(
  id: string,
  tags: Record<string, string>,
  lat: number,
  lng: number,
  originLat: number,
  originLng: number
): Hospital {
  return {
    id,
    name: getFacilityName(tags),
    address: buildAddress(tags),
    phone: getFacilityPhone(tags),
    website: firstTag(tags, ['website', 'contact:website']),
    openingHours: firstTag(tags, ['opening_hours']),
    operatorType: tags.amenity,
    lat,
    lng,
    distanceKm:
      Math.round(haversineKm(originLat, originLng, lat, lng) * 10) / 10,
    tags,
  };
}

/** Converts an Overpass element, or returns null if it lacks tags or coordinates. */
export function toHospital(
  element: OverpassElement,
  originLat: number,
  originLng: number
): Hospital | null {
  if (!element || !element.tags || element.id == null) return null;
  const lat = finiteOrNull(element.lat) ?? finiteOrNull(element.center?.lat);
  const lng = finiteOrNull(element.lon) ?? finiteOrNull(element.center?.lon);
  if (lat === null || lng === null) return null;
  return buildHospital(
    String(element.id),
    element.tags,
    lat,
    lng,
    originLat,
    originLng
  );
}

/**
 * Rebuilds a cached facility from its stored OSM tags with the current rules,
 * so values cached by older app versions (e.g. a `note` used as an address)
 * are never shown. Returns null for malformed entries.
 */
export function normaliseCachedHospital(
  cached: unknown,
  originLat: number,
  originLng: number
): Hospital | null {
  if (!cached || typeof cached !== 'object') return null;
  const entry = cached as Partial<Hospital>;
  if (typeof entry.id !== 'string' || !entry.tags) return null;
  if (typeof entry.tags !== 'object') return null;
  const lat = finiteOrNull(entry.lat);
  const lng = finiteOrNull(entry.lng);
  if (lat === null || lng === null) return null;
  return buildHospital(entry.id, entry.tags, lat, lng, originLat, originLng);
}

export function sortByDistance(list: Hospital[]): Hospital[] {
  return [...list].sort(
    (a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)
  );
}
