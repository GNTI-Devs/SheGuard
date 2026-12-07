/**
 * Screen-level behaviour of the facility locator: loading state, labelling of
 * earlier results after a failed search, and protection against stale
 * responses. Network, location and storage are mocked.
 */
import React from 'react';
import { Alert, Text, TextInput } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import HospitalsScreen from '../app/(tabs)/hospitals';
import { FacilityFetchError, fetchFacilityElements } from '@/utils/overpass';
import { describeFacility } from '@/utils/facilityTags';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));

const mockStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStore.set(k, v);
    }),
  },
}));

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getLastKnownPositionAsync: jest.fn(async () => null),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({
    status: 'granted',
  })),
  getCurrentPositionAsync: jest.fn(async () => ({
    coords: { latitude: 6.5, longitude: 3.35 },
  })),
}));

jest.mock('@/utils/overpass', () => ({
  ...jest.requireActual('@/utils/overpass'),
  fetchFacilityElements: jest.fn(),
}));

// HospitalCard calls describeFacility once per render, so wrapping it counts
// card renders without changing behaviour.
jest.mock('@/utils/facilityTags', () => {
  const actual = jest.requireActual('@/utils/facilityTags');
  return { ...actual, describeFacility: jest.fn(actual.describeFacility) };
});

// The first render loads (and, with a cold cache, transforms) much of React
// Native, which can exceed Jest's default 5 s on slower machines.
jest.setTimeout(30000);

const fetchElements = fetchFacilityElements as jest.MockedFunction<
  typeof fetchFacilityElements
>;

const HOME = { lat: 6.5, lng: 3.35 };
const IKEJA = { lat: 6.6018, lng: 3.3515 };
const YABA = { lat: 6.5095, lng: 3.3711 };

function element(id: number, name: string, at: { lat: number; lng: number }) {
  return {
    id,
    lat: at.lat + 0.001,
    lon: at.lng + 0.001,
    tags: { amenity: 'clinic', name },
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Nominatim answers for the place names used in these tests. */
function mockGeocoder() {
  const places: Record<string, { lat: number; lng: number }> = {
    Ikeja: IKEJA,
    Yaba: YABA,
  };
  global.fetch = jest.fn(async (url: any) => {
    const q = decodeURIComponent(String(url).match(/q=([^&]+)/)?.[1] ?? '');
    const p = places[q];
    return {
      ok: true,
      status: 200,
      json: async () => (p ? [{ lat: String(p.lat), lon: String(p.lng) }] : []),
    } as any;
  }) as any;
}

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  mockStore.clear();
  fetchElements.mockReset();
  mockGeocoder();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

const mounted: ReactTestRenderer[] = [];

afterEach(() => {
  // Unmount so list timers do not outlive the test.
  mounted.splice(0).forEach((tree) => act(() => tree.unmount()));
  jest.restoreAllMocks();
});

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** Lets pending work settle until `condition` holds (bounded, real timers). */
async function waitFor(condition: () => boolean, timeoutMs = 15000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor: condition not met within ' + timeoutMs + 'ms');
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

async function renderScreen() {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<HospitalsScreen />);
  });
  mounted.push(tree);
  // The initial location lookup and first load have finished.
  await waitFor(
    () =>
      !isLoading(tree) && (fetchElements.mock.calls.length > 0 || hasList(tree))
  );
  return tree;
}

const hasList = (tree: ReactTestRenderer) =>
  texts(tree).some((t) => t.startsWith('Showing results near'));

function texts(tree: ReactTestRenderer): string[] {
  return tree.root
    .findAllByType(Text)
    .map((n) => React.Children.toArray(n.props.children).join(''));
}

const isLoading = (tree: ReactTestRenderer) =>
  texts(tree).includes('Finding nearby health facilities...');

/** Types a place, submits it, and waits until its facility request starts. */
async function search(tree: ReactTestRenderer, place: string) {
  const input = () =>
    tree.root.findAll(
      (n) =>
        n.type === TextInput &&
        String(n.props.placeholder).startsWith('Search by area')
    )[0];
  await act(async () => input().props.onChangeText(place));
  await waitFor(() => input().props.value === place);
  const callsBefore = fetchElements.mock.calls.length;
  await act(async () => {
    input().props.onSubmitEditing();
  });
  await waitFor(() => fetchElements.mock.calls.length > callsBefore);
  await flush();
}

describe('HospitalsScreen loading state', () => {
  it('clears loading and labels results after a successful load', async () => {
    fetchElements.mockResolvedValueOnce([element(1, 'Home Clinic', HOME)]);
    const tree = await renderScreen();

    expect(isLoading(tree)).toBe(false);
    expect(texts(tree)).toContain('Home Clinic');
    expect(texts(tree)).toContain('Showing results near your current location');
    // The processed list is cached for next time.
    expect(JSON.parse(mockStore.get('cached_hospitals_v2')!)).toHaveLength(1);
  });

  it('clears loading on a cache hit without a network request', async () => {
    mockStore.set('cached_hospitals_v2_coords', JSON.stringify(HOME));
    mockStore.set(
      'cached_hospitals_v2',
      JSON.stringify([
        {
          id: '7',
          name: 'Medical Facility',
          address: 'stale note text',
          lat: HOME.lat,
          lng: HOME.lng,
          tags: { amenity: 'hospital', name: 'Cached Hospital' },
        },
      ])
    );
    const tree = await renderScreen();

    expect(fetchElements).not.toHaveBeenCalled();
    expect(isLoading(tree)).toBe(false);
    expect(texts(tree)).toContain('Cached Hospital');
    // Cached entries are rebuilt from tags, so the old address is not shown.
    expect(texts(tree)).not.toContain('stale note text');
    expect(texts(tree)).toContain('Address not listed');
  });

  it('ignores a cached list from another place even if the Home prefetcher moved cached_user_coords', async () => {
    // Last locator search was Ikeja; Home later wrote the device position.
    mockStore.set('cached_hospitals_v2_coords', JSON.stringify(IKEJA));
    mockStore.set('cached_user_coords', JSON.stringify(HOME));
    mockStore.set(
      'cached_hospitals_v2',
      JSON.stringify([
        {
          id: '8',
          lat: IKEJA.lat,
          lng: IKEJA.lng,
          tags: { amenity: 'clinic', name: 'Ikeja Clinic' },
        },
      ])
    );
    fetchElements.mockResolvedValueOnce([element(1, 'Home Clinic', HOME)]);
    const tree = await renderScreen();

    expect(fetchElements).toHaveBeenCalledWith(
      HOME.lat,
      HOME.lng,
      expect.anything()
    );
    expect(texts(tree)).toContain('Home Clinic');
    expect(texts(tree)).not.toContain('Ikeja Clinic');
    expect(JSON.parse(mockStore.get('cached_hospitals_v2_coords')!)).toEqual(
      HOME
    );
  });

  it('clears loading and shows a categorised alert on failure', async () => {
    fetchElements.mockRejectedValueOnce(
      new FacilityFetchError('rate_limited', 'HTTP 429', 429)
    );
    const tree = await renderScreen();

    expect(isLoading(tree)).toBe(false);
    expect(alertSpy).toHaveBeenCalledWith(
      'Too many requests',
      expect.any(String)
    );
    expect(texts(tree).join(' ')).toMatch(/No health facilities to show/);
  });
});

describe('HospitalsScreen previous results', () => {
  it('labels earlier results when a new search fails, and refresh retries it', async () => {
    fetchElements.mockResolvedValueOnce([element(1, 'Home Clinic', HOME)]);
    const tree = await renderScreen();

    fetchElements.mockRejectedValueOnce(
      new FacilityFetchError('unavailable', 'HTTP 503', 503)
    );
    await search(tree, 'Ikeja');
    await waitFor(() => !isLoading(tree));

    expect(alertSpy).toHaveBeenCalledWith(
      'Facility service busy',
      expect.any(String)
    );
    const all = texts(tree).join('\n');
    expect(all).toContain(
      "Couldn't load facilities near “Ikeja”. The list below still shows earlier results near your current location. Tap refresh to try again."
    );
    expect(all).not.toContain('Showing results near');
    // The earlier list is still shown, clearly attributed to its own place.
    expect(texts(tree)).toContain('Home Clinic');

    // Refresh retries the failed place, not the old one.
    fetchElements.mockResolvedValueOnce([element(2, 'Ikeja Clinic', IKEJA)]);
    const refresh = tree.root.find(
      (n) =>
        n.props.accessibilityLabel === 'Refresh facilities' &&
        typeof n.props.onPress === 'function'
    );
    await act(async () => refresh.props.onPress());
    await waitFor(() => texts(tree).includes('Ikeja Clinic'));

    expect(fetchElements).toHaveBeenLastCalledWith(
      IKEJA.lat,
      IKEJA.lng,
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(texts(tree)).toContain('Ikeja Clinic');
    expect(texts(tree)).not.toContain('Home Clinic');
    expect(texts(tree)).toContain('Showing results near “Ikeja”');
  });

  it('does not let an older, slower request overwrite a newer search', async () => {
    fetchElements.mockResolvedValueOnce([element(1, 'Home Clinic', HOME)]);
    const tree = await renderScreen();

    const slow = deferred<any[]>();
    let slowSignal: AbortSignal | undefined;
    fetchElements.mockImplementationOnce((_lat, _lng, opts) => {
      slowSignal = opts?.signal;
      return slow.promise;
    });
    await search(tree, 'Ikeja');
    expect(isLoading(tree)).toBe(true);

    fetchElements.mockResolvedValueOnce([element(3, 'Yaba Clinic', YABA)]);
    await search(tree, 'Yaba');
    await waitFor(() => texts(tree).includes('Yaba Clinic'));

    // The superseded request was cancelled.
    expect(slowSignal?.aborted).toBe(true);
    expect(isLoading(tree)).toBe(false);

    // Even if the old request still resolves, it must not replace Yaba.
    await act(async () => slow.resolve([element(2, 'Ikeja Clinic', IKEJA)]));
    await flush();
    expect(texts(tree)).toContain('Yaba Clinic');
    expect(texts(tree)).not.toContain('Ikeja Clinic');
    expect(texts(tree)).toContain('Showing results near “Yaba”');
    expect(isLoading(tree)).toBe(false);
  });

  it('stays silent when a superseded request fails', async () => {
    fetchElements.mockResolvedValueOnce([element(1, 'Home Clinic', HOME)]);
    const tree = await renderScreen();

    const slow = deferred<any[]>();
    fetchElements.mockImplementationOnce(() => slow.promise);
    await search(tree, 'Ikeja');
    fetchElements.mockResolvedValueOnce([element(3, 'Yaba Clinic', YABA)]);
    await search(tree, 'Yaba');
    await waitFor(() => texts(tree).includes('Yaba Clinic'));

    await act(async () =>
      slow.reject(new FacilityFetchError('network', 'Network request failed'))
    );
    await flush();
    await flush();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(texts(tree).join(' ')).not.toMatch(/Couldn't load/);
  });
});

describe('HospitalsScreen list rendering', () => {
  const cardRenders = describeFacility as jest.MockedFunction<
    typeof describeFacility
  >;

  /** The rendered HospitalCard elements (identified by their props). */
  const cards = (tree: ReactTestRenderer) =>
    tree.root.findAll(
      (n) =>
        typeof n.type !== 'string' &&
        n.props.item?.id !== undefined &&
        typeof n.props.onToggleSave === 'function'
    );
  const card = (tree: ReactTestRenderer, id: string) =>
    cards(tree).find((n) => n.props.item.id === id)!;

  async function renderMany(count: number) {
    fetchElements.mockResolvedValueOnce(
      Array.from({ length: count }, (_, i) =>
        element(i + 1, `Clinic ${i + 1}`, {
          lat: HOME.lat + i * 0.001,
          lng: HOME.lng,
        })
      )
    );
    const tree = await renderScreen();
    await waitFor(() => cards(tree).length > 0);
    return tree;
  }

  it('re-renders only the cards whose selection changed', async () => {
    const tree = await renderMany(30);
    const before = cards(tree).length;
    expect(card(tree, '1').props.isSelected).toBe(true);

    cardRenders.mockClear();
    await act(async () =>
      card(tree, '3').props.onSelect(card(tree, '3').props.item)
    );

    expect(card(tree, '3').props.isSelected).toBe(true);
    expect(card(tree, '1').props.isSelected).toBe(false);
    // The previously and newly selected cards only.
    expect(cardRenders).toHaveBeenCalledTimes(2);
    expect(cards(tree).length).toBe(before);
  });

  it('re-renders only the toggled card when saving', async () => {
    const tree = await renderMany(30);

    cardRenders.mockClear();
    await act(async () => card(tree, '2').props.onToggleSave('2'));

    expect(card(tree, '2').props.isSaved).toBe(true);
    expect(cardRenders).toHaveBeenCalledTimes(1);
  });

  it('keeps and persists every bookmark from rapid taps', async () => {
    const tree = await renderMany(5);
    const toggle = card(tree, '1').props.onToggleSave;

    // Three taps before any re-render, using the same callback instance.
    await act(async () => {
      toggle('1');
      toggle('2');
      toggle('3');
    });
    await waitFor(() => mockStore.get('saved_hospital_ids') !== undefined);

    expect(JSON.parse(mockStore.get('saved_hospital_ids')!)).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(['1', '2', '3'].map((id) => card(tree, id).props.isSaved)).toEqual([
      true,
      true,
      true,
    ]);

    await act(async () => card(tree, '2').props.onToggleSave('2'));
    expect(JSON.parse(mockStore.get('saved_hospital_ids')!)).toEqual([
      '1',
      '3',
    ]);
    expect(card(tree, '2').props.isSaved).toBe(false);
  });
});
