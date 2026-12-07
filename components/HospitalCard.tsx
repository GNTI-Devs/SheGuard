import React from 'react';
import { StyleSheet, View, Text, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Hospital } from './HospitalMap';
import {
  MATERNITY_NOT_CONFIRMED,
  buildApproximateArea,
  describeFacility,
  getDialablePhone,
} from '../utils/facilityTags';

interface HospitalCardProps {
  item: Hospital;
  isSelected: boolean;
  isSaved: boolean;
  onSelect: (h: Hospital) => void;
  onToggleSave: (id: string) => void;
  onCall: (phone: string) => void;
  activeColors: {
    surface: string;
    border: string;
    primary: string;
    primaryMuted: string;
    surface2: string;
    text: string;
    textMuted: string;
  };
}

// Memoised: the list passes stable callbacks and a module-level colour
// object, so only cards whose selection or saved state changed re-render.
export const HospitalCard = React.memo(function HospitalCard({
  item,
  isSelected,
  isSaved,
  onSelect,
  onToggleSave,
  onCall,
  activeColors,
}: HospitalCardProps) {
  const tags = item.tags ?? {};
  const { badges, hasMaternityInfo, otherSpecialities } =
    describeFacility(tags);
  const dialablePhone = getDialablePhone(item.phone);
  const approximateArea = item.address ? '' : buildApproximateArea(tags);

  return (
    <TouchableOpacity
      onPress={() => onSelect(item)}
      style={[
        styles.hospitalCard,
        {
          backgroundColor: activeColors.surface,
          borderColor: isSelected ? activeColors.primary : activeColors.border,
          borderWidth: isSelected ? 2 : 1,
        },
      ]}
      activeOpacity={0.8}
    >
      <View style={styles.cardHeader}>
        <View style={styles.cardTitleRow}>
          <Text
            style={[styles.hospitalName, { color: activeColors.text }]}
            numberOfLines={2}
          >
            {item.name}
          </Text>
          {item.distanceKm != null && (
            <View
              style={[
                styles.distanceBadge,
                { backgroundColor: activeColors.primaryMuted },
              ]}
            >
              <Text
                style={[styles.distanceText, { color: activeColors.primary }]}
              >
                {item.distanceKm} km
              </Text>
            </View>
          )}
        </View>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          {/* Bookmark/Save button */}
          <TouchableOpacity
            onPress={() => onToggleSave(item.id)}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={styles.bookmarkBtn}
          >
            <Ionicons
              name={isSaved ? 'bookmark' : 'bookmark-outline'}
              size={18}
              color={isSaved ? '#C85A46' : activeColors.textMuted}
            />
          </TouchableOpacity>
          {/* Call button — only when the facility lists a valid number.
              As the innermost touchable it takes the touch, so the card's
              own onPress (selection) does not fire. */}
          {dialablePhone ? (
            <TouchableOpacity
              onPress={() => onCall(dialablePhone)}
              accessibilityRole="button"
              accessibilityLabel={`Call ${item.name}`}
              style={[
                styles.callButton,
                { backgroundColor: activeColors.primary },
              ]}
            >
              <Ionicons name="call" size={16} color="#FFFFFF" />
            </TouchableOpacity>
          ) : (
            <View
              style={[styles.noPhone, { borderColor: activeColors.border }]}
              accessible
              accessibilityLabel="No phone listed"
            >
              <Text
                style={[styles.noPhoneText, { color: activeColors.textMuted }]}
              >
                No phone listed
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Address detail */}
      <View style={styles.addressRow}>
        <Ionicons
          name="location-outline"
          size={13}
          color={activeColors.textMuted}
        />
        <Text
          style={[styles.hospitalAddress, { color: activeColors.textMuted }]}
          numberOfLines={2}
        >
          {item.address || 'Address not listed'}
        </Text>
      </View>
      {approximateArea ? (
        <Text
          style={[styles.approximateArea, { color: activeColors.textMuted }]}
          numberOfLines={1}
        >
          Approximate area: {approximateArea}
        </Text>
      ) : null}

      {item.openingHours ? (
        <View style={styles.hoursRow}>
          <Ionicons
            name="time-outline"
            size={13}
            color={activeColors.textMuted}
          />
          <Text
            style={[styles.hoursText, { color: activeColors.textMuted }]}
            numberOfLines={1}
          >
            {item.openingHours}
          </Text>
        </View>
      ) : null}

      <View style={styles.badgeContainer}>
        {badges.map((badge) => (
          <View
            key={badge.label}
            style={[
              styles.badge,
              {
                backgroundColor: badge.highlight
                  ? activeColors.primaryMuted
                  : activeColors.surface2,
              },
            ]}
          >
            <Text
              style={[
                styles.badgeText,
                {
                  color: badge.highlight
                    ? activeColors.primary
                    : activeColors.textMuted,
                },
              ]}
            >
              {badge.label}
            </Text>
          </View>
        ))}
      </View>

      {otherSpecialities.length > 0 ? (
        <Text
          style={[styles.specialitiesText, { color: activeColors.textMuted }]}
        >
          Other specialities listed: {otherSpecialities.join(', ')}
        </Text>
      ) : null}

      {!hasMaternityInfo ? (
        <View style={styles.noteRow}>
          <Ionicons
            name="information-circle-outline"
            size={13}
            color={activeColors.textMuted}
          />
          <Text style={[styles.noteText, { color: activeColors.textMuted }]}>
            {MATERNITY_NOT_CONFIRMED}
          </Text>
        </View>
      ) : null}
    </TouchableOpacity>
  );
});

const styles = StyleSheet.create({
  hospitalCard: {
    borderRadius: 16,
    padding: 16,
    gap: 8,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitleRow: {
    flex: 1,
    gap: 4,
  },
  hospitalName: {
    fontSize: 16,
    fontWeight: '700',
    lineHeight: 22,
  },
  distanceBadge: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  distanceText: {
    fontSize: 11,
    fontWeight: '600',
  },
  callButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  noPhone: {
    maxWidth: 76,
    minHeight: 38,
    paddingHorizontal: 8,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  noPhoneText: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
  bookmarkBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  addressRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
  },
  hospitalAddress: {
    fontSize: 13,
    lineHeight: 18,
    flex: 1,
  },
  approximateArea: {
    fontSize: 12,
    lineHeight: 17,
    marginLeft: 18,
  },
  hoursRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  hoursText: {
    fontSize: 13,
  },
  badgeContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  badge: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
  },
  noteText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },
  specialitiesText: {
    fontSize: 12,
    lineHeight: 17,
  },
});
