import React from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
} from 'react-native';
import { COLORS } from '../theme/colors';
import { isNativeFaceScanSupported } from '../native/FaceScanBridge';

const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, sans-serif",
  default: 'sans-serif',
});

export function DropoffMethodModal(props) {
  const visible = props.visible;
  const stationId = props.stationId || 'STATION';
  const onSelectFaceScan = props.onSelectFaceScan;
  const onSelectManual = props.onSelectManual;
  const onClose = props.onClose;
  const faceScanSupported = isNativeFaceScanSupported();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.headerRow}>
            <View style={styles.stationPill}>
              <View style={styles.stationDot} />
              <Text style={styles.stationText}>{stationId}</Text>
            </View>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Text style={styles.closeText}>✕</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.title}>Drop Off Laundry</Text>
          <Text style={styles.subtitle}>
            Choose how you want to check in for your laundry drop-off.
          </Text>

          {/* Primary Option: Face Scan (only shown when native Android camera module is available) */}
          {faceScanSupported && (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={onSelectFaceScan}
              style={styles.faceScanBtn}
            >
              <Text style={styles.faceScanBtnTitle}>Face Scan</Text>
              <Text style={styles.faceScanBtnSub}>
                Quick camera scan, then enter your contact number
              </Text>
            </TouchableOpacity>
          )}

          {/* Secondary Option Below: Manual Input Contact Details */}
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={onSelectManual}
            style={styles.manualBtn}
          >
            <Text style={styles.manualBtnTitle}>Enter Contact Details Manually</Text>
            <Text style={styles.manualBtnSub}>
              Type your full name and contact number instead
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: COLORS.white,
    borderRadius: 10,
    padding: 24,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  stationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.emeraldSubtle,
    borderWidth: 1,
    borderColor: COLORS.emeraldBorder,
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  stationDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: COLORS.emerald,
  },
  stationText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.emeraldDark,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 6,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  title: {
    fontFamily: FONT_FAMILY,
    fontSize: 22,
    fontWeight: '900',
    color: COLORS.slate900,
    marginBottom: 4,
  },
  subtitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    color: COLORS.slate500,
    marginBottom: 20,
  },
  faceScanBtn: {
    backgroundColor: COLORS.orange,
    borderWidth: 1,
    borderColor: COLORS.orangeHover,
    borderRadius: 8,
    paddingVertical: 18,
    paddingHorizontal: 18,
    marginBottom: 12,
  },
  faceScanBtnTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 17,
    fontWeight: '900',
    color: COLORS.white,
    marginBottom: 3,
  },
  faceScanBtnSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '600',
    color: '#ffedd5',
  },
  manualBtn: {
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate300,
    borderRadius: 8,
    paddingVertical: 16,
    paddingHorizontal: 18,
  },
  manualBtnTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.slate900,
    marginBottom: 3,
  },
  manualBtnSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '500',
    color: COLORS.slate500,
  },
});
