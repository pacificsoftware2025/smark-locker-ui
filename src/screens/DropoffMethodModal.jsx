import React from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { COLORS } from '../theme/colors';
import { isNativeFaceScanSupported } from '../native/FaceScanBridge';

const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, sans-serif",
  default: 'sans-serif',
});

export function DropoffMethodModal(props) {
  const visible = props.visible;
  const onSelectFaceScan = props.onSelectFaceScan;
  const onSelectManual = props.onSelectManual;
  const onClose = props.onClose;
  const faceScanSupported = isNativeFaceScanSupported();

  // Detect tall portrait kiosk tablets to scale modal spacing and touch targets comfortably
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isKioskPortrait = screenWidth >= 540 && screenHeight >= 800;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={[styles.card, isKioskPortrait && styles.cardKiosk]}>
          {/* Top bar kept empty on the left; only close button on the right */}
          <View style={styles.headerRow}>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={onClose}
              style={[styles.closeBtn, isKioskPortrait && styles.closeBtnKiosk]}
            >
              <Text style={[styles.closeText, isKioskPortrait && styles.closeTextKiosk]}>✕</Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.title, isKioskPortrait && styles.titleKiosk]}>
            Drop Off Laundry
          </Text>
          <Text style={[styles.subtitle, isKioskPortrait && styles.subtitleKiosk]}>
            Choose how you want to check in for your laundry drop-off.
          </Text>

          {/* Primary Option: Face Scan (only shown when native Android camera module is available) */}
          {faceScanSupported && (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={onSelectFaceScan}
              style={[styles.faceScanBtn, isKioskPortrait && styles.faceScanBtnKiosk]}
            >
              <Text style={[styles.faceScanBtnTitle, isKioskPortrait && styles.faceScanBtnTitleKiosk]}>
                Face Scan
              </Text>
              <Text style={[styles.faceScanBtnSub, isKioskPortrait && styles.faceScanBtnSubKiosk]}>
                Quick camera scan, then enter your contact number
              </Text>
            </TouchableOpacity>
          )}

          {/* Secondary Option Below: Manual Input Contact Details */}
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={onSelectManual}
            style={[styles.manualBtn, isKioskPortrait && styles.manualBtnKiosk]}
          >
            <Text style={[styles.manualBtnTitle, isKioskPortrait && styles.manualBtnTitleKiosk]}>
              Enter Contact Details Manually
            </Text>
            <Text style={[styles.manualBtnSub, isKioskPortrait && styles.manualBtnSubKiosk]}>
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
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 560,
    backgroundColor: COLORS.white,
    borderRadius: 14,
    padding: 28,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  cardKiosk: {
    maxWidth: 640,
    padding: 36,
    borderRadius: 18,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginBottom: 12,
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 8,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnKiosk: {
    width: 50,
    height: 50,
    borderRadius: 10,
  },
  closeText: {
    fontSize: 19,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  closeTextKiosk: {
    fontSize: 22,
  },
  title: {
    fontFamily: FONT_FAMILY,
    fontSize: 27,
    fontWeight: '900',
    color: COLORS.slate900,
    marginBottom: 6,
  },
  titleKiosk: {
    fontSize: 33,
    marginBottom: 8,
  },
  subtitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    color: COLORS.slate500,
    marginBottom: 24,
  },
  subtitleKiosk: {
    fontSize: 18,
    marginBottom: 30,
  },
  faceScanBtn: {
    backgroundColor: COLORS.orange,
    borderWidth: 1,
    borderColor: COLORS.orangeHover,
    borderRadius: 12,
    paddingVertical: 24,
    paddingHorizontal: 24,
    marginBottom: 16,
  },
  faceScanBtnKiosk: {
    paddingVertical: 30,
    paddingHorizontal: 28,
    borderRadius: 14,
    marginBottom: 18,
  },
  faceScanBtnTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 21,
    fontWeight: '900',
    color: COLORS.white,
    marginBottom: 5,
  },
  faceScanBtnTitleKiosk: {
    fontSize: 25,
    marginBottom: 6,
  },
  faceScanBtnSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '600',
    color: '#ffedd5',
  },
  faceScanBtnSubKiosk: {
    fontSize: 17,
  },
  manualBtn: {
    backgroundColor: COLORS.slate50,
    borderWidth: 1.5,
    borderColor: COLORS.slate300,
    borderRadius: 12,
    paddingVertical: 22,
    paddingHorizontal: 24,
  },
  manualBtnKiosk: {
    paddingVertical: 28,
    paddingHorizontal: 28,
    borderRadius: 14,
  },
  manualBtnTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 19,
    fontWeight: '800',
    color: COLORS.slate900,
    marginBottom: 5,
  },
  manualBtnTitleKiosk: {
    fontSize: 22,
    marginBottom: 6,
  },
  manualBtnSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '500',
    color: COLORS.slate500,
  },
  manualBtnSubKiosk: {
    fontSize: 16,
  },
});
