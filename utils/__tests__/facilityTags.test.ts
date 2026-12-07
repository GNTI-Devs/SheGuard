import {
  MATERNITY_NOT_CONFIRMED,
  UNNAMED_FACILITY,
  buildAddress,
  buildApproximateArea,
  describeFacility,
  facilityTypeLabel,
  getDialablePhone,
  getFacilityName,
  getFacilityPhone,
  normaliseCachedHospital,
  sortByDistance,
  toHospital,
} from '../facilityTags';

const labels = (tags: Record<string, string>) =>
  describeFacility(tags).badges.map((b) => b.label);

describe('buildAddress', () => {
  it('builds a street address from addr:* tags', () => {
    expect(
      buildAddress({
        'addr:housenumber': '12',
        'addr:street': 'Bode Thomas Street',
        'addr:suburb': 'Surulere',
        'addr:city': 'Lagos',
        'addr:state': 'Lagos',
        'addr:postcode': '101283',
      })
    ).toBe('12 Bode Thomas Street, Surulere, Lagos, 101283');
  });

  it('uses addr:place with a house number when there is no street', () => {
    expect(
      buildAddress({
        'addr:housenumber': '4',
        'addr:place': 'Ojota Estate',
        'addr:city': 'Lagos',
      })
    ).toBe('4 Ojota Estate, Lagos');
  });

  it('falls back to addr:full', () => {
    expect(buildAddress({ 'addr:full': 'Plot 5, Ikorodu Road' })).toBe(
      'Plot 5, Ikorodu Road'
    );
  });

  it('never uses description, note, name or other free-text tags', () => {
    expect(
      buildAddress({
        'name': 'General Hospital',
        'description': 'Behind the big market',
        'note': 'Opposite the bank',
        'addr:city': 'Lagos',
      })
    ).toBe('');
  });

  it('returns an empty string for area-only records', () => {
    expect(buildAddress({ 'addr:suburb': 'Yaba', 'addr:city': 'Lagos' })).toBe(
      ''
    );
  });
});

describe('buildApproximateArea', () => {
  it('returns area context when there is no street address', () => {
    expect(
      buildApproximateArea({ 'addr:suburb': 'Yaba', 'addr:city': 'Lagos' })
    ).toBe('Yaba, Lagos');
  });

  it('is empty when a street address exists or no area tags exist', () => {
    expect(
      buildApproximateArea({
        'addr:street': 'Herbert Macaulay Way',
        'addr:city': 'Lagos',
      })
    ).toBe('');
    expect(buildApproximateArea({ description: 'Near the market' })).toBe('');
  });
});

describe('getDialablePhone', () => {
  it('keeps a leading + and strips formatting', () => {
    expect(getDialablePhone('+234 803 123 4567')).toBe('+2348031234567');
    expect(getDialablePhone('(0803) 123-4567')).toBe('08031234567');
  });

  it('uses the first valid number of several', () => {
    expect(getDialablePhone('123; +234 1 234 5678')).toBe('+23412345678');
    expect(getDialablePhone('0803 123 4567, 0805 765 4321')).toBe(
      '08031234567'
    );
  });

  it('never appends extension digits', () => {
    expect(getDialablePhone('+234 1 234 5678 ext. 12')).toBe('+23412345678');
    expect(getDialablePhone('0803 123 4567 x9')).toBe('08031234567');
    expect(getDialablePhone('01 234 5678 extension 345')).toBe('012345678');
  });

  it('rejects numbers it cannot separate from an extension marker', () => {
    expect(getDialablePhone('ext 12 0803 123 4567')).toBeNull();
    expect(getDialablePhone('Fax 0803 123 4567')).toBeNull();
  });

  it('rejects too short, too long and missing values', () => {
    expect(getDialablePhone('112')).toBeNull();
    expect(getDialablePhone('1234567890123456')).toBeNull();
    expect(getDialablePhone('')).toBeNull();
    expect(getDialablePhone(undefined)).toBeNull();
    expect(getDialablePhone('call reception')).toBeNull();
  });
});

describe('getFacilityPhone', () => {
  it('reads phone, then contact:phone, contact:mobile and telephone', () => {
    expect(getFacilityPhone({ phone: '0803 123 4567' })).toBe('0803 123 4567');
    expect(getFacilityPhone({ 'contact:phone': '+234 1 234 5678' })).toBe(
      '+234 1 234 5678'
    );
    expect(getFacilityPhone({ 'contact:mobile': '08051112222' })).toBe(
      '08051112222'
    );
    expect(getFacilityPhone({ telephone: '08051112222' })).toBe('08051112222');
  });

  it('skips an invalid value in favour of a valid one', () => {
    expect(
      getFacilityPhone({ 'phone': 'none', 'contact:phone': '0803 123 4567' })
    ).toBe('0803 123 4567');
  });

  it('returns an empty string and never a fallback number', () => {
    expect(getFacilityPhone({})).toBe('');
    expect(getFacilityPhone({ phone: '112' })).toBe('');
  });
});

describe('getFacilityName', () => {
  it('uses name, name:en, then official_name', () => {
    expect(getFacilityName({ 'name': 'A', 'name:en': 'B' })).toBe('A');
    expect(getFacilityName({ 'name:en': 'B' })).toBe('B');
    expect(getFacilityName({ official_name: 'C' })).toBe('C');
  });

  it('labels unnamed records honestly', () => {
    expect(getFacilityName({ amenity: 'clinic' })).toBe(UNNAMED_FACILITY);
  });
});

describe('facilityTypeLabel', () => {
  it.each([
    [{ amenity: 'hospital' }, 'Hospital'],
    [{ amenity: 'clinic' }, 'Clinic'],
    [{ amenity: 'doctors' }, "Doctor's practice"],
    [{ healthcare: 'doctor' }, "Doctor's practice"],
    [{ healthcare: 'birthing_centre' }, 'Birthing centre'],
    [{ healthcare: 'midwife' }, 'Midwife'],
    [{ amenity: 'clinic', healthcare: 'hospital' }, 'Clinic'],
    [{ healthcare: 'pharmacy' }, 'Health facility'],
    [{}, 'Health facility'],
  ])('%j -> %s', (tags, expected) => {
    expect(facilityTypeLabel(tags as Record<string, string>)).toBe(expected);
  });
});

describe('describeFacility: maternity and gynaecology', () => {
  it('lists obstetrics, midwifery and maternity from explicit specialities', () => {
    const details = describeFacility({
      'amenity': 'hospital',
      'healthcare:speciality': 'obstetrics;midwifery;maternity',
    });
    expect(details.badges.map((b) => b.label)).toEqual(
      expect.arrayContaining([
        'Obstetrics (listed)',
        'Midwifery (listed)',
        'Maternity (listed)',
      ])
    );
    expect(details.hasMaternityInfo).toBe(true);
  });

  it('does not treat gynaecology alone as maternity care', () => {
    const details = describeFacility({
      'amenity': 'clinic',
      'healthcare:speciality': 'gynaecology',
    });
    expect(details.badges.map((b) => b.label)).toContain(
      'Gynaecology (listed)'
    );
    expect(details.hasMaternityInfo).toBe(false);
  });

  it('counts birthing centres and midwives without repeating the type', () => {
    const birthing = describeFacility({ healthcare: 'birthing_centre' });
    expect(birthing.hasMaternityInfo).toBe(true);
    expect(birthing.badges.map((b) => b.label)).toEqual(['Birthing centre']);

    const midwife = describeFacility({ healthcare: 'midwife' });
    expect(midwife.hasMaternityInfo).toBe(true);
    expect(midwife.badges.map((b) => b.label)).toEqual(['Midwife']);
  });

  it('never claims maternity care from a missing tag', () => {
    expect(describeFacility({ amenity: 'hospital' }).hasMaternityInfo).toBe(
      false
    );
    expect(MATERNITY_NOT_CONFIRMED).toMatch(/not confirmed/);
    expect(MATERNITY_NOT_CONFIRMED).not.toMatch(/does not|no maternity/i);
  });

  it('keeps unrelated specialities as text', () => {
    expect(
      describeFacility({ 'healthcare:speciality': 'paediatrics;general' })
        .otherSpecialities
    ).toEqual(['Paediatrics', 'General']);
  });
});

describe('describeFacility: emergency, operator and other badges', () => {
  it('words emergency tags as what the record lists', () => {
    expect(labels({ amenity: 'hospital', emergency: 'yes' })).toContain(
      'Emergency (listed)'
    );
    expect(labels({ amenity: 'hospital', emergency: 'no' })).toContain(
      'Emergency care not listed (OSM)'
    );
    expect(labels({ amenity: 'hospital' }).join(' ')).not.toMatch(/emergency/i);
  });

  it('keeps public, government and private operators distinct', () => {
    expect(labels({ 'operator:type': 'public' })).toContain('Public operator');
    expect(labels({ 'operator:type': 'government' })).toContain(
      'Government-operated'
    );
    expect(labels({ 'operator:type': 'private' })).toContain('Private');
    expect(labels({ 'operator:type': 'community' })).toEqual([
      'Health facility',
    ]);
  });

  it('shows beds only for a plain number', () => {
    expect(labels({ beds: '40' })).toContain('40 beds');
    expect(labels({ beds: 'about 40' }).join(' ')).not.toMatch(/beds/);
  });
});

describe('toHospital and normaliseCachedHospital', () => {
  const origin = { lat: 6.5, lng: 3.35 };

  it('converts nodes and ways (center) and skips incomplete elements', () => {
    const node = toHospital(
      { id: 1, lat: 6.51, lon: 3.36, tags: { amenity: 'clinic', name: 'A' } },
      origin.lat,
      origin.lng
    );
    expect(node).toMatchObject({ id: '1', name: 'A', lat: 6.51, lng: 3.36 });
    expect(node?.distanceKm).toBeGreaterThan(0);

    const way = toHospital(
      {
        id: 2,
        center: { lat: 6.52, lon: 3.37 },
        tags: { amenity: 'hospital' },
      },
      origin.lat,
      origin.lng
    );
    expect(way).toMatchObject({ id: '2', name: UNNAMED_FACILITY });

    expect(toHospital({ id: 3, lat: 6.5, lon: 3.3 }, 0, 0)).toBeNull();
    expect(toHospital({ id: 4, tags: { amenity: 'clinic' } }, 0, 0)).toBeNull();
    expect(
      toHospital({ lat: 6.5, lon: 3.3, tags: { amenity: 'clinic' } }, 0, 0)
    ).toBeNull();
  });

  it('rebuilds cached entries from tags, dropping stale fields', () => {
    const rebuilt = normaliseCachedHospital(
      {
        id: '9',
        name: 'Medical Facility',
        address: 'Opposite the bank', // written by an old build from `note`
        phone: '112',
        lat: 6.5,
        lng: 3.35,
        tags: { amenity: 'clinic', note: 'Opposite the bank' },
      },
      origin.lat,
      origin.lng
    );
    expect(rebuilt).toMatchObject({
      id: '9',
      name: UNNAMED_FACILITY,
      address: '',
      phone: '',
      distanceKm: 0,
    });
  });

  it('rejects malformed cached entries', () => {
    expect(normaliseCachedHospital(null, 0, 0)).toBeNull();
    expect(normaliseCachedHospital({ id: 1, tags: {} }, 0, 0)).toBeNull();
    expect(
      normaliseCachedHospital({ id: '1', tags: {}, lat: 'x', lng: 3 }, 0, 0)
    ).toBeNull();
  });

  it('sorts by distance without mutating the input', () => {
    const input = [
      { id: 'b', distanceKm: 5 },
      { id: 'a', distanceKm: 1 },
    ] as any;
    expect(sortByDistance(input).map((h) => h.id)).toEqual(['a', 'b']);
    expect(input[0].id).toBe('b');
  });
});
