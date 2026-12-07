import React, { useRef, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ActivityIndicator,
  Linking,
  TouchableOpacity,
} from 'react-native';
import { WebView, type WebViewNavigation } from 'react-native-webview';

export interface Hospital {
  id: string;
  name: string;
  address: string;
  phone: string;
  website?: string;
  openingHours?: string;
  operatorType?: string;
  lat: number;
  lng: number;
  distanceKm?: number;
  tags: Record<string, string>;
}

/**
 * The only facility fields sent across the WebView bridge. Raw OSM tags,
 * phone numbers and websites stay on the React Native side.
 */
interface MapMarker {
  name: string;
  address: string;
  lat: number;
  lng: number;
  distanceKm: number | null;
}

export function toMapMarkers(hospitals: Hospital[]): MapMarker[] {
  return hospitals
    .filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lng))
    .map((h) => ({
      name: typeof h.name === 'string' ? h.name : '',
      address: typeof h.address === 'string' ? h.address : '',
      lat: h.lat,
      lng: h.lng,
      distanceKm:
        typeof h.distanceKm === 'number' && Number.isFinite(h.distanceKm)
          ? h.distanceKm
          : null,
    }));
}

/**
 * Navigation policy for the map WebView: nothing inside the page may navigate.
 *
 * The map page is an inline HTML document. iOS reports its initial load as
 * `about:blank` (react-native-webview's default baseURL); Android does not
 * route the initial `loadDataWithBaseURL` through this callback at all. Map
 * tiles, styles and scripts are subresource fetches, not navigations, so
 * they are unaffected by this policy.
 *
 * Every other navigation is refused and nothing is opened externally. The
 * page contains no links: map attribution is rendered natively below, so
 * there is no legitimate navigation to allow.
 */
const INITIAL_DOCUMENT_URL = 'about:blank';

export function handleShouldStartLoad(request: WebViewNavigation): boolean {
  return request.url === INITIAL_DOCUMENT_URL;
}

/**
 * Attribution for the CARTO basemap, which is built from OpenStreetMap data.
 * Rendered natively (not by MapLibre inside the WebView) so the links are
 * fixed constants opened by the app, never URLs taken from the page.
 * Keep in sync with the `attribution` of the CARTO style used in mapHtml.
 */
const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
const CARTO_ATTRIBUTION_URL = 'https://carto.com/about-carto/';

function openAttributionLink(url: string) {
  Linking.openURL(url).catch(() => {});
}

interface HospitalMapProps {
  loading: boolean;
  hospitals: Hospital[];
  userCoords: { lat: number; lng: number } | null;
  selectedHospitalId: string | null;
  activeColors: {
    background: string;
    surface: string;
    border: string;
    primary: string;
    text: string;
    textMuted: string;
  };
}

// MapLibre is pinned to an exact release. 5.24.1 is the newest 5.x release
// (npm dist-tag `latest-5`); 6.x ships only ES modules and no longer provides
// dist/maplibre-gl.js or the global `maplibregl` this page relies on.
// The integrity hashes were computed from the exact unpkg files below and
// match the files inside the npm tarball (verified against npm's sha512).
export const mapHtml = `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8" />
    <title>Maternity Map</title>
    <meta name="viewport" content="initial-scale=1,maximum-scale=1,user-scalable=no" />
    <link
      href="https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css"
      rel="stylesheet"
      integrity="sha384-uTttxo/aOKbdE5RlD/SPzSDoDmNvGlUYPjONi2MN/b7c9HPSvW07OIuyP7uL6jxK"
      crossorigin="anonymous"
    />
    <script
      src="https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js"
      integrity="sha384-nXMl9YiLoSG5KBPTFgvxVuIqQQcqIvo0bFrvoEaGJC6r7IibIzF1S36Zbf/sKBtL"
      crossorigin="anonymous"
    ></script>
    <style>
      body { margin: 0; padding: 0; background: #1E1412; }
      #map { position: absolute; top: 0; bottom: 0; width: 100%; height: 100%; }
      .maplibregl-popup-content {
        background: #2E1E1B !important;
        color: #F4EFEB !important;
        font-family: system-ui, sans-serif;
        border-radius: 12px;
        border: 1px solid #4A2E2A;
        padding: 10px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.5);
        max-width: 180px;
      }
      .maplibregl-popup-anchor-bottom .maplibregl-popup-tip,
      .maplibregl-popup-anchor-bottom-left .maplibregl-popup-tip,
      .maplibregl-popup-anchor-bottom-right .maplibregl-popup-tip { border-top-color: #2E1E1B !important; }
      .maplibregl-popup-anchor-top .maplibregl-popup-tip,
      .maplibregl-popup-anchor-top-left .maplibregl-popup-tip,
      .maplibregl-popup-anchor-top-right .maplibregl-popup-tip { border-bottom-color: #2E1E1B !important; }
      .maplibregl-popup-anchor-left .maplibregl-popup-tip { border-right-color: #2E1E1B !important; }
      .maplibregl-popup-anchor-right .maplibregl-popup-tip { border-left-color: #2E1E1B !important; }
      .maplibregl-popup-close-button { color: #F4EFEB; font-size: 16px; padding: 0 6px; }
      .popup-title {
        display: block;
        font-size: 13px;
        color: #C85A46;
        padding-right: 16px;
        overflow-wrap: anywhere;
      }
      .popup-distance { margin: 3px 0 0; font-size: 11px; color: #AAA; }
      .popup-address { margin: 3px 0 0; font-size: 11px; color: #BCAEAA; overflow-wrap: anywhere; }
      .custom-marker {
        width: 28px; height: 28px;
        background: #C85A46;
        border: 3px solid #F4EFEB;
        border-radius: 50%;
        cursor: pointer;
        box-shadow: 0 0 10px rgba(200,90,70,0.6);
        display: flex; align-items: center; justify-content: center;
        font-size: 13px;
        transition: transform 0.2s;
      }
      .custom-marker:hover { transform: scale(1.2); }
      .user-marker {
        width: 16px; height: 16px;
        background: #3b82f6;
        border: 3px solid #fff;
        border-radius: 50%;
        box-shadow: 0 0 12px rgba(59,130,246,0.8);
      }
    </style>
  </head>
  <body>
    <div id="map"></div>
    <script>
      var map = new maplibregl.Map({
        container: 'map',
        style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
        center: [3.4008, 6.4528],
        zoom: 11,
        // Attribution is rendered natively by HospitalMap so the page holds
        // no links. Do not re-enable this without revisiting the WebView
        // navigation policy.
        attributionControl: false
      });

      var activeMarkers = [];
      var userMarker = null;

      function log(msg) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'log', message: msg }));
      }

      function isFiniteNumber(value) {
        return typeof value === 'number' && isFinite(value);
      }

      // Facility names and addresses come from OpenStreetMap, which anyone can
      // edit. They are only ever inserted as text nodes, never parsed as HTML.
      function buildPopupContent(item) {
        var root = document.createElement('div');

        var title = document.createElement('strong');
        title.className = 'popup-title';
        title.textContent = String(item.name || '');
        root.appendChild(title);

        if (isFiniteNumber(item.distanceKm)) {
          var distance = document.createElement('p');
          distance.className = 'popup-distance';
          distance.textContent = item.distanceKm + ' km away';
          root.appendChild(distance);
        }

        if (item.address) {
          var address = document.createElement('p');
          address.className = 'popup-address';
          address.textContent = String(item.address);
          root.appendChild(address);
        }

        return root;
      }

      map.on('load', function() {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'map_ready' }));
      });

      document.addEventListener('message', handleMsg);
      window.addEventListener('message', handleMsg);

      function handleMsg(event) {
        try {
          var data = JSON.parse(event.data);
          if (data.type === 'setUserLocation') {
            map.setCenter([data.lng, data.lat]);
            if (userMarker) userMarker.remove();
            var el = document.createElement('div');
            el.className = 'user-marker';
            userMarker = new maplibregl.Marker(el).setLngLat([data.lng, data.lat]).addTo(map);
          } else if (data.type === 'centerMap') {
            map.flyTo({ center: [data.lng, data.lat], zoom: 15, essential: true });
          } else if (data.type === 'render_markers') {
            activeMarkers.forEach(function(m) { m.remove(); });
            activeMarkers = [];
            (data.list || []).forEach(function(item) {
              if (!item || !isFiniteNumber(item.lat) || !isFiniteNumber(item.lng)) return;
              var markerEl = document.createElement('div');
              markerEl.className = 'custom-marker';
              markerEl.textContent = '🏥';
              var popup = new maplibregl.Popup({ offset: 25 })
                .setDOMContent(buildPopupContent(item));
              var marker = new maplibregl.Marker(markerEl).setLngLat([item.lng, item.lat]).setPopup(popup).addTo(map);
              activeMarkers.push(marker);
            });
            if (data.userCoords) {
              if (userMarker) userMarker.remove();
              var uEl = document.createElement('div');
              uEl.className = 'user-marker';
              userMarker = new maplibregl.Marker(uEl).setLngLat([data.userCoords.lng, data.userCoords.lat]).addTo(map);
              map.flyTo({ center: [data.userCoords.lng, data.userCoords.lat], zoom: 12 });
            }
          }
        } catch(e) { log('Parse error: ' + e.message); }
      }
    </script>
  </body>
  </html>
`;

export function HospitalMap({
  loading,
  hospitals,
  userCoords,
  selectedHospitalId,
  activeColors,
}: HospitalMapProps) {
  const webViewRef = useRef<WebView>(null);
  const mapReadyRef = useRef(false);
  const pendingMarkersRef = useRef<MapMarker[] | null>(null);
  const pendingCoordsRef = useRef<{ lat: number; lng: number } | null>(null);

  const postToWebView = (payload: object) => {
    if (webViewRef.current) {
      webViewRef.current.postMessage(JSON.stringify(payload));
    }
  };

  // Re-center map or update markers whenever dependencies change
  useEffect(() => {
    const markers = toMapMarkers(hospitals);
    if (mapReadyRef.current && userCoords) {
      postToWebView({
        type: 'render_markers',
        list: markers,
        userCoords,
      });
    } else {
      pendingMarkersRef.current = markers;
      pendingCoordsRef.current = userCoords;
    }
  }, [hospitals, userCoords]);

  // Center on selected hospital
  useEffect(() => {
    if (selectedHospitalId) {
      const selected = hospitals.find((h) => h.id === selectedHospitalId);
      if (selected) {
        postToWebView({
          type: 'centerMap',
          lat: selected.lat,
          lng: selected.lng,
        });
      }
    }
  }, [selectedHospitalId, hospitals]);

  const handleMessage = (event: any) => {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if (data.type === 'map_ready') {
        mapReadyRef.current = true;
        if (pendingMarkersRef.current && pendingCoordsRef.current) {
          postToWebView({
            type: 'render_markers',
            list: pendingMarkersRef.current,
            userCoords: pendingCoordsRef.current,
          });
          pendingMarkersRef.current = null;
          pendingCoordsRef.current = null;
        } else if (userCoords) {
          postToWebView({
            type: 'setUserLocation',
            lat: userCoords.lat,
            lng: userCoords.lng,
          });
        }
      } else if (data.type === 'log') {
        console.log('[Map]', data.message);
      } else if (data.type === 'error') {
        console.error('[Map Error]', data.message);
      }
    } catch {}
  };

  return (
    <View style={[styles.mapContainer, { borderColor: activeColors.border }]}>
      <WebView
        ref={webViewRef}
        // '*' routes every navigation to handleShouldStartLoad, which applies
        // the real policy. A narrower whitelist would make react-native-webview
        // hand non-matching URLs straight to Linking.openURL instead.
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={handleShouldStartLoad}
        setSupportMultipleWindows={true}
        onOpenWindow={() => {
          // Intentionally block page-requested new windows.
        }}
        source={{ html: mapHtml }}
        style={styles.mapWebView}
        javaScriptEnabled={true}
        domStorageEnabled={true}
        scalesPageToFit={false}
        scrollEnabled={false}
        onMessage={handleMessage}
      />
      {/* Basemap attribution, always visible in the map corner. */}
      <View style={styles.attribution}>
        <TouchableOpacity
          onPress={() => openAttributionLink(OSM_COPYRIGHT_URL)}
          accessibilityRole="link"
          accessibilityLabel="OpenStreetMap contributors copyright and licence"
          hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
        >
          <Text style={[styles.attributionText, styles.attributionLink]}>
            © OpenStreetMap contributors
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => openAttributionLink(CARTO_ATTRIBUTION_URL)}
          accessibilityRole="link"
          accessibilityLabel="CARTO basemap attribution"
          hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
        >
          <Text style={[styles.attributionText, styles.attributionLink]}>
            © CARTO
          </Text>
        </TouchableOpacity>
        <Text style={styles.attributionText}>MapLibre</Text>
      </View>
      {loading && (
        <View
          style={[
            styles.loadingOverlay,
            { backgroundColor: activeColors.background + 'CC' },
          ]}
        >
          <ActivityIndicator size="large" color={activeColors.primary} />
          <Text style={[styles.loadingText, { color: activeColors.text }]}>
            Finding nearby health facilities...
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  mapContainer: {
    height: 220,
    marginHorizontal: 16,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    position: 'relative',
    marginBottom: 10,
  },
  mapWebView: {
    flex: 1,
    backgroundColor: '#1E1412',
  },
  // The map is always the dark CARTO style, so the strip matches the map
  // rather than the app theme.
  attribution: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    paddingVertical: 2,
    paddingLeft: 6,
    paddingRight: 10,
    borderTopLeftRadius: 6,
    backgroundColor: 'rgba(30, 20, 18, 0.85)',
  },
  attributionText: {
    fontSize: 10,
    lineHeight: 14,
    color: '#F4EFEB',
  },
  attributionLink: {
    textDecorationLine: 'underline',
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 14,
    fontWeight: '500',
  },
});
