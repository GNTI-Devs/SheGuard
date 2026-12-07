import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  FlatList,
  Linking,
  Alert,
  ActivityIndicator,
  TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useColorScheme } from '@/hooks/useColorScheme';
import { Colors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { HospitalMap, Hospital } from '@/components/HospitalMap';
import { HospitalCard } from '@/components/HospitalCard';
import {
  getDialablePhone,
  haversineKm,
  normaliseCachedHospital,
  sortByDistance,
  toHospital,
} from '@/utils/facilityTags';
import {
  FacilityFetchError,
  SEARCH_RADIUS_KM,
  describeFacilityFetchError,
  fetchFacilityElements,
} from '@/utils/overpass';

const CACHE_KEY_HOSPITALS = 'cached_hospitals_v2';
// Where the cached list was fetched. Written only by this screen: the Home
// prefetcher also writes CACHE_KEY_COORDS, so that key cannot tell which
// place the cached list belongs to.
const CACHE_KEY_HOSPITALS_COORDS = 'cached_hospitals_v2_coords';
const CACHE_KEY_COORDS = 'cached_user_coords';
const CACHE_DISTANCE_THRESHOLD_KM = 3; // If user is within 3km of last fetch, use cache

/** A location to load facilities for, with the label shown to the user. */
interface SearchTarget {
  lat: number;
  lng: number;
  label: string;
}

const DEVICE_LOCATION_LABEL = 'your current location';
const LAST_VIEWED_AREA_LABEL = 'the area you last viewed';

const hospitalKey = (item: Hospital) => item.id;

function isSameTarget(a: SearchTarget, b: SearchTarget): boolean {
  return a.lat === b.lat && a.lng === b.lng;
}

/**
 * Cached facilities for `target`, if the cache was fetched within
 * CACHE_DISTANCE_THRESHOLD_KM of it. Each entry is rebuilt from its OSM tags
 * with the current rules; malformed entries are dropped.
 */
async function readCachedHospitals(
  target: SearchTarget
): Promise<Hospital[] | null> {
  try {
    const cachedCoordsRaw = await AsyncStorage.getItem(
      CACHE_KEY_HOSPITALS_COORDS
    );
    const cachedDataRaw = await AsyncStorage.getItem(CACHE_KEY_HOSPITALS);
    if (!cachedCoordsRaw || !cachedDataRaw) return null;
    const coords = JSON.parse(cachedCoordsRaw);
    if (!Number.isFinite(coords?.lat) || !Number.isFinite(coords?.lng)) {
      return null;
    }
    const dist = haversineKm(target.lat, target.lng, coords.lat, coords.lng);
    if (dist > CACHE_DISTANCE_THRESHOLD_KM) return null;
    const cached = JSON.parse(cachedDataRaw);
    if (!Array.isArray(cached)) return null;
    const list = sortByDistance(
      cached
        .map((entry) => normaliseCachedHospital(entry, target.lat, target.lng))
        .filter((h): h is Hospital => h !== null)
    );
    if (list.length === 0) return null;
    console.log(`[Hospitals] Cache hit: ${list.length} facilities.`);
    return list;
  } catch {
    return null;
  }
}

export default function HospitalsScreen() {
  const colorScheme = useColorScheme();
  const activeColors = Colors[colorScheme ?? 'light'];

  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [selectedHospitalId, setSelectedHospitalId] = useState<string | null>(
    null
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [userCoords, setUserCoords] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  // Name filter: instantly filters the currently-loaded list
  const [nameFilter, setNameFilter] = useState('');
  // Location search: geocodes the query and fetches new hospitals
  const [locationQuery, setLocationQuery] = useState('');
  const [isGeocoding, setIsGeocoding] = useState(false);
  // Saved hospitals
  const [savedIds, setSavedIds] = useState<string[]>([]);
  // Latest saved list, so toggling never reads a stale render's value.
  const savedIdsRef = useRef<string[]>([]);
  const [showSavedOnly, setShowSavedOnly] = useState(false);
  // Which location the listed results belong to, and a newer search that
  // failed while those earlier results are still on screen.
  const [resultsLabel, setResultsLabel] = useState<string | null>(null);
  const [failedLabel, setFailedLabel] = useState<string | null>(null);

  // Only the most recent request may update the screen. Starting a new one
  // aborts the previous request and its pending retries.
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const searchIdRef = useRef(0);
  // Last location requested (retried by refresh) and last one shown.
  const lastTargetRef = useRef<SearchTarget | null>(null);
  const shownTargetRef = useRef<SearchTarget | null>(null);

  const SAVED_KEY = 'saved_hospital_ids';

  // Cancel any in-flight request when the screen unmounts.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Load saved hospitals from AsyncStorage on mount
  useEffect(() => {
    AsyncStorage.getItem(SAVED_KEY)
      .then((raw) => {
        if (raw) {
          const loaded = JSON.parse(raw);
          savedIdsRef.current = loaded;
          setSavedIds(loaded);
        }
      })
      .catch(() => {});
  }, []);

  const savedIdSet = useMemo(() => new Set(savedIds), [savedIds]);

  // Filter displayed list by name filter and saved filter
  const displayedHospitals = useMemo(() => {
    const q = nameFilter.toLowerCase().trim();
    return hospitals.filter((h) => {
      // 1. Saved-only filter
      if (showSavedOnly && !savedIdSet.has(h.id)) return false;

      // 2. Name/address text filter (instant, client-side)
      if (q) {
        const matchName = h.name?.toLowerCase().includes(q);
        const matchAddr = h.address?.toLowerCase().includes(q);
        const matchCity = h.tags['addr:city']?.toLowerCase().includes(q);
        const matchSuburb = h.tags['addr:suburb']?.toLowerCase().includes(q);
        return matchName || matchAddr || matchCity || matchSuburb;
      }

      return true;
    });
  }, [hospitals, nameFilter, showSavedOnly, savedIdSet]);

  /** Shows a result set together with the location it belongs to. */
  const showResults = useCallback((target: SearchTarget, list: Hospital[]) => {
    setHospitals(list);
    setSelectedHospitalId(list.length > 0 ? list[0].id : null);
    setUserCoords({ lat: target.lat, lng: target.lng });
    setResultsLabel(target.label);
    setFailedLabel(null);
    shownTargetRef.current = target;
  }, []);

  const fetchHospitals = useCallback(
    async (target: SearchTarget, forceRefresh = false) => {
      const requestId = ++requestIdRef.current;
      const isLatest = () => requestId === requestIdRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      lastTargetRef.current = target;

      setLoading(true);
      // With nothing on screen yet, the map can move to the new location
      // straight away; otherwise it moves only together with new results.
      if (!shownTargetRef.current) {
        setUserCoords({ lat: target.lat, lng: target.lng });
      }

      try {
        if (!forceRefresh) {
          const cached = await readCachedHospitals(target);
          if (!isLatest()) return;
          if (cached) {
            showResults(target, cached);
            return;
          }
        }

        const elements = await fetchFacilityElements(target.lat, target.lng, {
          signal: controller.signal,
        });
        if (!isLatest()) return;
        const list = sortByDistance(
          elements
            .map((el) => toHospital(el, target.lat, target.lng))
            .filter((h): h is Hospital => h !== null)
        );
        console.log(`[Hospitals] Loaded ${list.length} facilities.`);
        showResults(target, list);

        // Cache exactly what is shown; entries are rebuilt from tags on read.
        try {
          const coords = JSON.stringify({ lat: target.lat, lng: target.lng });
          await AsyncStorage.setItem(CACHE_KEY_COORDS, coords);
          await AsyncStorage.setItem(CACHE_KEY_HOSPITALS, JSON.stringify(list));
          await AsyncStorage.setItem(CACHE_KEY_HOSPITALS_COORDS, coords);
        } catch {}
      } catch (err) {
        // A newer request (or unmount) superseded this one: stay silent.
        if (!isLatest()) return;
        if (err instanceof FacilityFetchError && err.kind === 'aborted') return;

        const kind = err instanceof FacilityFetchError ? err.kind : 'unknown';
        console.warn(`[Hospitals] Facility fetch failed (${kind}).`);
        const shown = shownTargetRef.current;
        if (shown && !isSameTarget(shown, target)) setFailedLabel(target.label);
        const { title, message } = describeFacilityFetchError(err);
        Alert.alert(title, message);
      } finally {
        if (isLatest()) setLoading(false);
      }
    },
    [showResults]
  );

  // Load user location on mount
  useEffect(() => {
    async function initLocation() {
      try {
        const { status } = await Location.getLastKnownPositionAsync().then(() =>
          Location.getForegroundPermissionsAsync()
        );

        let finalStatus = status;
        if (status !== 'granted') {
          const { status: askStatus } =
            await Location.requestForegroundPermissionsAsync();
          finalStatus = askStatus;
        }

        if (finalStatus !== 'granted') {
          // Try cached coords as fallback
          const cachedCoordsRaw = await AsyncStorage.getItem(CACHE_KEY_COORDS);
          const c = cachedCoordsRaw ? JSON.parse(cachedCoordsRaw) : null;
          if (Number.isFinite(c?.lat) && Number.isFinite(c?.lng)) {
            await fetchHospitals({
              lat: c.lat,
              lng: c.lng,
              label: LAST_VIEWED_AREA_LABEL,
            });
          } else {
            setLoading(false);
            Alert.alert(
              'Location Required',
              'Please allow location access to find nearby hospitals and clinics.'
            );
          }
          return;
        }

        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        await fetchHospitals({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: DEVICE_LOCATION_LABEL,
        });
      } catch (err) {
        console.warn('[Hospitals] Location init failed:', err);
        setLoading(false);
      }
    }
    initLocation();
  }, [fetchHospitals]);

  const handleSelectHospital = useCallback((h: Hospital) => {
    setSelectedHospitalId(h.id);
  }, []);

  // Facility contact only. Emergency calling stays in the explicit
  // Emergency SOS flow on the Home screen and is never a fallback here.
  const handleCallHospital = useCallback((phone: string) => {
    const dialable = getDialablePhone(phone);
    if (!dialable) {
      Alert.alert(
        'No phone listed',
        'This facility has no valid phone number listed. In an emergency, use the Emergency SOS button on the Home screen.'
      );
      return;
    }
    Linking.openURL(`tel:${dialable}`).catch(() =>
      Alert.alert(
        'Unable to call',
        `Could not open the phone app. The listed number is ${dialable}.`
      )
    );
  }, []);

  // Reads the ref rather than the render's savedIds, so rapid taps on
  // several cards are all kept. Persistence stays outside the state update.
  const handleToggleSave = useCallback(async (id: string) => {
    const current = savedIdsRef.current;
    const updated = current.includes(id)
      ? current.filter((x) => x !== id)
      : [...current, id];
    savedIdsRef.current = updated;
    setSavedIds(updated);
    try {
      await AsyncStorage.setItem(SAVED_KEY, JSON.stringify(updated));
    } catch {}
  }, []);

  const renderHospital = useCallback(
    ({ item }: { item: Hospital }) => (
      <HospitalCard
        item={item}
        isSelected={selectedHospitalId === item.id}
        isSaved={savedIdSet.has(item.id)}
        onSelect={handleSelectHospital}
        onToggleSave={handleToggleSave}
        onCall={handleCallHospital}
        activeColors={activeColors}
      />
    ),
    [
      selectedHospitalId,
      savedIdSet,
      handleSelectHospital,
      handleToggleSave,
      handleCallHospital,
      activeColors,
    ]
  );

  // Retries the most recently requested location, which may be a search
  // that failed while earlier results are still shown.
  const handleRefresh = () => {
    if (loading) return;
    const target = lastTargetRef.current;
    if (target) fetchHospitals(target, true);
  };

  /** Geocode a place name via Nominatim, then fetch hospitals for that location */
  const handleLocationSearch = async () => {
    const query = locationQuery.trim();
    if (!query) return;
    const searchId = ++searchIdRef.current;
    const isLatestSearch = () => searchId === searchIdRef.current;
    setIsGeocoding(true);
    try {
      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
        query
      )}&format=json&limit=1`;
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'SheGuardAI/1.0 (maternal health companion; contact: support@sheguard.org)',
        },
      });
      if (!res.ok) throw new Error(`Geocoding HTTP ${res.status}`);
      const data = await res.json();
      // A newer search was started while this one was geocoding.
      if (!isLatestSearch()) return;
      const lat = parseFloat(data?.[0]?.lat);
      const lng = parseFloat(data?.[0]?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        Alert.alert(
          'Place Not Found',
          `"${query}" could not be found. Try a different search.`
        );
        return;
      }
      setIsGeocoding(false);
      // fetchHospitals handles and reports its own errors.
      await fetchHospitals({ lat, lng, label: `“${query}”` }, true);
    } catch {
      if (!isLatestSearch()) return;
      Alert.alert(
        'Search Error',
        'Could not search that location. Check your connection.'
      );
    } finally {
      if (isLatestSearch()) setIsGeocoding(false);
    }
  };

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: activeColors.background }]}
      edges={['top']}
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Ionicons name="medical" size={24} color={activeColors.primary} />
          <Text style={[styles.headerTitle, { color: activeColors.text }]}>
            Hospitals & Clinics
          </Text>
        </View>
        <TouchableOpacity
          onPress={handleRefresh}
          style={[styles.refreshBtn, { borderColor: activeColors.border }]}
          disabled={loading}
          accessibilityRole="button"
          accessibilityLabel="Refresh facilities"
        >
          <Ionicons
            name="refresh"
            size={18}
            color={loading ? activeColors.textMuted : activeColors.primary}
          />
        </TouchableOpacity>
      </View>

      {/* Hospital Cards */}
      <FlatList
        data={displayedHospitals}
        keyExtractor={hospitalKey}
        contentContainerStyle={styles.listContainer}
        ListHeaderComponent={
          <HospitalHeader
            locationQuery={locationQuery}
            setLocationQuery={setLocationQuery}
            onLocationSearch={handleLocationSearch}
            isGeocoding={isGeocoding}
            nameFilter={nameFilter}
            setNameFilter={setNameFilter}
            loading={loading}
            hospitals={hospitals}
            userCoords={userCoords}
            selectedHospitalId={selectedHospitalId}
            resultsLabel={resultsLabel}
            failedLabel={failedLabel}
            showSavedOnly={showSavedOnly}
            setShowSavedOnly={setShowSavedOnly}
            savedCount={savedIds.length}
            activeColors={activeColors}
          />
        }
        ListEmptyComponent={
          !loading ? (
            <View style={styles.emptyContainer}>
              <Ionicons
                name="alert-circle-outline"
                size={48}
                color={activeColors.textMuted}
              />
              <Text
                style={[styles.emptyText, { color: activeColors.textMuted }]}
              >
                No health facilities to show. Try refreshing, or search for an
                area above.
              </Text>
            </View>
          ) : null
        }
        renderItem={renderHospital}
      />
    </SafeAreaView>
  );
}

interface HospitalHeaderProps {
  locationQuery: string;
  setLocationQuery: (q: string) => void;
  onLocationSearch: () => void;
  isGeocoding: boolean;
  nameFilter: string;
  setNameFilter: (f: string) => void;
  loading: boolean;
  hospitals: Hospital[];
  userCoords: { lat: number; lng: number } | null;
  selectedHospitalId: string | null;
  resultsLabel: string | null;
  failedLabel: string | null;
  showSavedOnly: boolean;
  setShowSavedOnly: (s: boolean) => void;
  savedCount: number;
  activeColors: any;
}

function HospitalHeader({
  locationQuery,
  setLocationQuery,
  onLocationSearch,
  isGeocoding,
  nameFilter,
  setNameFilter,
  loading,
  hospitals,
  userCoords,
  selectedHospitalId,
  resultsLabel,
  failedLabel,
  showSavedOnly,
  setShowSavedOnly,
  savedCount,
  activeColors,
}: HospitalHeaderProps) {
  return (
    <View>
      {/* What the results are — and are not */}
      <Text style={[styles.description, { color: activeColors.textMuted }]}>
        Shows hospitals, clinics, doctors&apos; practices, birthing centres and
        midwives within {SEARCH_RADIUS_KM} km, from OpenStreetMap. Maternity
        services appear only where a facility&apos;s record lists them — always
        call ahead to confirm.
      </Text>

      {/* Which place the list belongs to; never pass old results off as new */}
      {failedLabel ? (
        <View
          style={[
            styles.staleBanner,
            {
              backgroundColor: activeColors.surface,
              borderColor: activeColors.border,
            },
          ]}
          accessibilityRole="alert"
        >
          <Ionicons
            name="warning-outline"
            size={16}
            color={activeColors.textMuted}
          />
          <Text style={[styles.staleText, { color: activeColors.text }]}>
            Couldn&apos;t load facilities near {failedLabel}.
            {resultsLabel
              ? ` The list below still shows earlier results near ${resultsLabel}.`
              : ''}{' '}
            Tap refresh to try again.
          </Text>
        </View>
      ) : resultsLabel ? (
        <Text style={[styles.resultsText, { color: activeColors.textMuted }]}>
          Showing results near {resultsLabel}
        </Text>
      ) : null}

      {/* Location Search Bar — geocodes the typed place, fetches new hospitals */}
      <View
        style={[
          styles.searchBarContainer,
          {
            backgroundColor: activeColors.surface,
            borderColor: activeColors.border,
            marginTop: 10,
          },
        ]}
      >
        <Ionicons name="location" size={18} color={activeColors.primary} />
        <TextInput
          placeholder="Search by area e.g. Ikorodu, Surulere..."
          placeholderTextColor={activeColors.textMuted}
          value={locationQuery}
          onChangeText={setLocationQuery}
          onSubmitEditing={onLocationSearch}
          returnKeyType="search"
          style={[styles.searchInput, { color: activeColors.text }]}
          autoCapitalize="words"
          autoCorrect={false}
        />
        {isGeocoding ? (
          <ActivityIndicator size="small" color={activeColors.primary} />
        ) : (
          <TouchableOpacity
            onPress={onLocationSearch}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="search" size={18} color={activeColors.primary} />
          </TouchableOpacity>
        )}
      </View>

      {/* Name Filter Bar — instantly filters the currently-loaded list */}
      <View
        style={[
          styles.searchBarContainer,
          {
            backgroundColor: activeColors.surface,
            borderColor: activeColors.border,
            marginTop: 6,
          },
        ]}
      >
        <Ionicons name="filter" size={18} color={activeColors.textMuted} />
        <TextInput
          placeholder="Filter by name..."
          placeholderTextColor={activeColors.textMuted}
          value={nameFilter}
          onChangeText={setNameFilter}
          style={[styles.searchInput, { color: activeColors.text }]}
          autoCapitalize="none"
          autoCorrect={false}
        />
        {nameFilter.length > 0 && (
          <TouchableOpacity onPress={() => setNameFilter('')}>
            <Ionicons
              name="close-circle"
              size={18}
              color={activeColors.textMuted}
            />
          </TouchableOpacity>
        )}
      </View>

      {/* Map Component */}
      <HospitalMap
        loading={loading}
        hospitals={hospitals}
        userCoords={userCoords}
        selectedHospitalId={selectedHospitalId}
        activeColors={activeColors}
      />

      {/* Facility data attribution (the map credits its own basemap) */}
      <Text style={[styles.sourceText, { color: activeColors.textMuted }]}>
        Facility data © OpenStreetMap contributors. Records may be incomplete or
        out of date.
      </Text>

      {/* Filter Pills — All Nearby + Saved only */}
      <View style={styles.pillsContainer}>
        {/* "All" pill */}
        <TouchableOpacity
          onPress={() => setShowSavedOnly(false)}
          style={[
            styles.pill,
            {
              backgroundColor: !showSavedOnly
                ? activeColors.primary
                : activeColors.surface,
              borderColor: activeColors.border,
            },
          ]}
        >
          <Ionicons
            name="locate"
            size={14}
            color={!showSavedOnly ? '#fff' : activeColors.primary}
            style={{ marginRight: 4 }}
          />
          <Text
            style={[
              styles.pillText,
              { color: !showSavedOnly ? '#fff' : activeColors.textMuted },
            ]}
          >
            All nearby
          </Text>
        </TouchableOpacity>

        {/* Saved pill */}
        <TouchableOpacity
          onPress={() => setShowSavedOnly(true)}
          style={[
            styles.pill,
            {
              backgroundColor: showSavedOnly ? '#C85A46' : activeColors.surface,
              borderColor: showSavedOnly ? '#C85A46' : activeColors.border,
            },
          ]}
        >
          <Ionicons
            name={showSavedOnly ? 'bookmark' : 'bookmark-outline'}
            size={14}
            color={showSavedOnly ? '#fff' : activeColors.textMuted}
            style={{ marginRight: 4 }}
          />
          <Text
            style={[
              styles.pillText,
              { color: showSavedOnly ? '#fff' : activeColors.textMuted },
            ]}
          >
            Saved ({savedCount})
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  searchBarContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 10,
    paddingHorizontal: 12,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
  },
  description: {
    fontSize: 13,
    lineHeight: 18,
    marginHorizontal: 16,
    marginTop: 2,
  },
  sourceText: {
    fontSize: 11,
    lineHeight: 15,
    marginHorizontal: 16,
    marginTop: -4,
  },
  resultsText: {
    fontSize: 12,
    lineHeight: 16,
    marginHorizontal: 16,
    marginTop: 6,
  },
  staleBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  staleText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 8,
    marginLeft: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    letterSpacing: 0.3,
  },
  refreshBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12,
    flexShrink: 0,
    height: 52,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
  },
  pillText: {
    fontSize: 13,
    fontWeight: '600',
  },
  listContainer: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 12,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
    gap: 12,
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    paddingHorizontal: 24,
  },
});
