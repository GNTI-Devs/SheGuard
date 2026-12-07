import React from 'react';
import { Text, TouchableOpacity } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { HospitalCard } from '../HospitalCard';
import type { Hospital } from '../HospitalMap';
import { toHospital } from '../../utils/facilityTags';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const colors = {
  surface: '#fff',
  border: '#ddd',
  primary: '#c85a46',
  primaryMuted: '#fde',
  surface2: '#eee',
  text: '#000',
  textMuted: '#666',
};

function facility(tags: Record<string, string>): Hospital {
  const h = toHospital({ id: 42, lat: 6.5, lon: 3.35, tags }, 6.5, 3.35);
  if (!h) throw new Error('fixture did not convert');
  return h;
}

function renderCard(item: Hospital, onCall = jest.fn()) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <HospitalCard
        item={item}
        isSelected={false}
        isSaved={false}
        onSelect={jest.fn()}
        onToggleSave={jest.fn()}
        onCall={onCall}
        activeColors={colors}
      />
    );
  });
  const texts = tree.root
    .findAllByType(Text)
    .map((node) => React.Children.toArray(node.props.children).join(''));
  return { tree, texts, onCall };
}

describe('HospitalCard', () => {
  it('shows a listed address, phone call action and listed maternity services', () => {
    const { tree, texts, onCall } = renderCard(
      facility({
        'amenity': 'hospital',
        'name': 'Island Maternity Hospital',
        'addr:street': 'Broad Street',
        'addr:city': 'Lagos',
        'phone': '+234 1 234 5678 ext. 12',
        'healthcare:speciality': 'obstetrics',
        'emergency': 'yes',
      })
    );
    expect(texts).toContain('Broad Street, Lagos');
    expect(texts).toContain('Obstetrics (listed)');
    expect(texts).toContain('Emergency (listed)');
    expect(texts.join(' ')).not.toMatch(/not confirmed|Approximate area/);

    const call = tree.root.findAll(
      (n) =>
        n.type === TouchableOpacity &&
        n.props.accessibilityLabel === 'Call Island Maternity Hospital'
    );
    expect(call).toHaveLength(1);
    act(() => call[0].props.onPress());
    // The extension is never dialled.
    expect(onCall).toHaveBeenCalledWith('+23412345678');
  });

  it('shows "Address not listed" with the approximate area separately', () => {
    const { texts } = renderCard(
      facility({
        'amenity': 'clinic',
        'name': 'Yaba Clinic',
        'addr:suburb': 'Yaba',
        'addr:city': 'Lagos',
        'description': 'Behind the market',
      })
    );
    expect(texts).toContain('Address not listed');
    expect(texts).toContain('Approximate area: Yaba, Lagos');
    expect(texts.join(' ')).not.toMatch(/Behind the market/);
  });

  it('shows "No phone listed" and no call action without a valid number', () => {
    const { tree, texts } = renderCard(
      facility({ amenity: 'clinic', name: 'No Phone Clinic', phone: '112' })
    );
    expect(texts).toContain('No phone listed');
    expect(
      tree.root.findAll(
        (n) =>
          n.type === TouchableOpacity &&
          typeof n.props.accessibilityLabel === 'string' &&
          n.props.accessibilityLabel.startsWith('Call ')
      )
    ).toHaveLength(0);
  });

  it('says maternity is not confirmed, and treats gynaecology separately', () => {
    const { texts } = renderCard(
      facility({
        'amenity': 'clinic',
        'name': 'Women Clinic',
        'healthcare:speciality': 'gynaecology',
        'emergency': 'no',
      })
    );
    expect(texts).toContain('Gynaecology (listed)');
    expect(texts).toContain('Emergency care not listed (OSM)');
    expect(texts).toContain(
      'Maternity services not confirmed in available data. Call the facility to confirm.'
    );
  });

  it('renders markup in OSM names as plain text', () => {
    const name = '<img src=x onerror=alert(1)>';
    const { texts } = renderCard(facility({ amenity: 'clinic', name }));
    expect(texts).toContain(name);
  });
});
