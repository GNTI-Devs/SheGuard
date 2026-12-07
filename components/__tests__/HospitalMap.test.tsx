import React from 'react';
import { Linking, TouchableOpacity } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
// jsdom ships with jest-environment-jsdom (part of jest-expo); used here only
// to run the map page's inline script without a browser.
import { JSDOM } from 'jsdom';
import {
  HospitalMap,
  handleShouldStartLoad,
  mapHtml,
  toMapMarkers,
  type Hospital,
} from '../HospitalMap';

const mockPostMessage = jest.fn();
let mockWebViewProps: Record<string, any> = {};

jest.mock('react-native-webview', () => {
  const ReactActual = jest.requireActual('react');
  const WebView = ReactActual.forwardRef((props: any, ref: any) => {
    mockWebViewProps = props;
    ReactActual.useImperativeHandle(ref, () => ({
      postMessage: mockPostMessage,
    }));
    return null;
  });
  return { WebView };
});

const colors = {
  background: '#000',
  surface: '#111',
  border: '#222',
  primary: '#c85a46',
  text: '#fff',
  textMuted: '#aaa',
};

const hospital: Hospital = {
  id: '1',
  name: 'Test Hospital',
  address: '1 Broad Street',
  phone: '+2348031234567',
  website: 'https://example.org',
  lat: 6.45,
  lng: 3.39,
  distanceKm: 1.2,
  tags: { amenity: 'hospital', phone: '+2348031234567' },
};

describe('map WebView navigation policy', () => {
  it('allows only the initial inline document', () => {
    expect(handleShouldStartLoad({ url: 'about:blank' } as any)).toBe(true);
    for (const url of [
      'https://www.openstreetmap.org/copyright',
      'https://evil.example/',
      'javascript:alert(1)',
      'tel:112',
      'intent://x#Intent;end',
    ]) {
      expect(handleShouldStartLoad({ url } as any)).toBe(false);
    }
  });
});

describe('toMapMarkers (WebView bridge)', () => {
  it('sends only name, address, coordinates and distance', () => {
    expect(toMapMarkers([hospital])).toEqual([
      {
        name: 'Test Hospital',
        address: '1 Broad Street',
        lat: 6.45,
        lng: 3.39,
        distanceKm: 1.2,
      },
    ]);
  });

  it('drops entries without finite coordinates', () => {
    expect(toMapMarkers([{ ...hospital, lat: NaN }])).toEqual([]);
  });
});

describe('mapHtml', () => {
  it('pins MapLibre 5.24.1 with subresource integrity', () => {
    expect(mapHtml).toContain(
      'https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js'
    );
    expect(mapHtml).toContain(
      'integrity="sha384-nXMl9YiLoSG5KBPTFgvxVuIqQQcqIvo0bFrvoEaGJC6r7IibIzF1S36Zbf/sKBtL"'
    );
    expect(mapHtml).toContain(
      'integrity="sha384-uTttxo/aOKbdE5RlD/SPzSDoDmNvGlUYPjONi2MN/b7c9HPSvW07OIuyP7uL6jxK"'
    );
    expect(mapHtml).toContain('.maplibregl-popup-content');
  });

  it('never parses facility data as HTML', () => {
    expect(mapHtml).not.toMatch(/setHTML|innerHTML|insertAdjacentHTML/);
    expect(mapHtml).toContain('setDOMContent');
    expect(mapHtml).not.toMatch(/<a\s/i);
  });
});

describe('map page script (jsdom)', () => {
  function loadPage() {
    const dom = new JSDOM(mapHtml, { runScripts: 'outside-only' });
    const win = dom.window as any;
    const posted: string[] = [];
    const markers: any[] = [];
    const maps: any[] = [];
    win.ReactNativeWebView = { postMessage: (m: string) => posted.push(m) };
    win.maplibregl = {
      Map: class {
        handlers: Record<string, () => void> = {};
        constructor(public options: any) {
          maps.push(this);
        }
        on(event: string, cb: () => void) {
          this.handlers[event] = cb;
        }
        setCenter() {}
        flyTo() {}
      },
      Marker: class {
        popup: any;
        constructor(public el: any) {}
        setLngLat() {
          return this;
        }
        setPopup(p: any) {
          this.popup = p;
          return this;
        }
        addTo() {
          markers.push(this);
          return this;
        }
        remove() {}
      },
      Popup: class {
        content: any;
        setDOMContent(node: any) {
          this.content = node;
          return this;
        }
        setHTML() {
          throw new Error('setHTML must not be used');
        }
      },
    };
    const inline = Array.from(
      dom.window.document.querySelectorAll('script:not([src])')
    ) as HTMLScriptElement[];
    inline.forEach((s) => win.eval(s.textContent));
    const send = (data: object) =>
      win.dispatchEvent(
        new win.MessageEvent('message', { data: JSON.stringify(data) })
      );
    return { win, posted, markers, maps, send };
  }

  it('disables the in-page attribution control', () => {
    const { maps } = loadPage();
    expect(maps[0].options.attributionControl).toBe(false);
  });

  it('inserts OSM names and addresses only as text', () => {
    const { markers, send } = loadPage();
    send({
      type: 'render_markers',
      list: [
        {
          name: '<img src=x onerror="window.pwned=1">',
          address: '<b>bold</b>',
          lat: 6.45,
          lng: 3.39,
          distanceKm: 1.2,
        },
        { name: 'No coords', lat: 'x', lng: 3 },
      ],
      userCoords: null,
    });
    const facilityMarkers = markers.filter((m) => m.popup);
    expect(facilityMarkers).toHaveLength(1);
    const content = facilityMarkers[0].popup.content as HTMLElement;
    expect(content.querySelector('img')).toBeNull();
    expect(content.querySelector('b')).toBeNull();
    expect(content.textContent).toContain(
      '<img src=x onerror="window.pwned=1">'
    );
    expect(content.textContent).toContain('<b>bold</b>');
    expect(content.textContent).toContain('1.2 km away');
  });
});

describe('HospitalMap component', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    mockWebViewProps = {};
  });

  function renderMap(
    props: Partial<React.ComponentProps<typeof HospitalMap>> = {}
  ) {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <HospitalMap
          loading={false}
          hospitals={[hospital]}
          userCoords={{ lat: 6.45, lng: 3.39 }}
          selectedHospitalId={null}
          activeColors={colors}
          {...props}
        />
      );
    });
    return tree;
  }

  it('wires the navigation policy and blocks new windows', () => {
    renderMap();
    expect(mockWebViewProps.originWhitelist).toEqual(['*']);
    expect(mockWebViewProps.onShouldStartLoadWithRequest).toBe(
      handleShouldStartLoad
    );
    expect(mockWebViewProps.source).toEqual({ html: mapHtml });
    expect(typeof mockWebViewProps.onOpenWindow).toBe('function');
  });

  it('sends only marker fields once the map is ready', () => {
    renderMap();
    act(() =>
      mockWebViewProps.onMessage({
        nativeEvent: { data: JSON.stringify({ type: 'map_ready' }) },
      })
    );
    const sent = mockPostMessage.mock.calls.map(([m]) => JSON.parse(m));
    const render = sent.find((m) => m.type === 'render_markers');
    expect(render.list).toEqual(toMapMarkers([hospital]));
    const raw = JSON.stringify(sent);
    expect(raw).not.toContain('2348031234567');
    expect(raw).not.toContain('example.org');
  });

  it('opens only fixed attribution URLs', () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const tree = renderMap();
    const links = tree.root.findAll(
      (n) => n.type === TouchableOpacity && n.props.accessibilityRole === 'link'
    );
    links.forEach((l) => act(() => l.props.onPress()));
    expect(open.mock.calls.map(([u]) => u)).toEqual([
      'https://www.openstreetmap.org/copyright',
      'https://carto.com/about-carto/',
    ]);
    open.mockRestore();
  });
});
