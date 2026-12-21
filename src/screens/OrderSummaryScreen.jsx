import React from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { COLORS, FONTS } from '../theme';
import { ENV } from '../config/env';

// ==============================================================================
// REACT NATIVE COMPONENT: OrderSummaryScreen
// Step 2C: Pre-Unlock Laundry Order Summary & Confirmation Screen.
// Displays customer details and selected wash preferences before actuating the
// physical solenoid door latch.
// Strictly zero emojis across all UI states and feedback labels.
// ==============================================================================

const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
  android: 'sans-serif',
  ios: 'system-ui',
  default: 'sans-serif',
});

export function OrderSummaryScreen(props) {
  const orderData = props.orderData || {};
  const stationId = props.stationId || ENV.stationId;
  const onConfirmAndUnlock = props.onConfirmAndUnlock;
  const onEditPreferences = props.onEditPreferences;
  const onCancel = props.onCancel;
  const isSubmitting = Boolean(props.isSubmitting);

  // Balanced portrait kiosk sizing (clearly readable at arm's length without oversizing)
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isKioskPortrait = screenWidth >= 540 && screenHeight >= 800;

  const customerName = orderData.customerName || 'Customer';
  const customerEmail = orderData.email || orderData.customerEmail || '';

  // Clean formatting for Philippine mobile number (+639XXXXXXXXX or 09XXXXXXXXX)
  let rawPhone = String(orderData.contactNumber || '').trim();
  let formattedPhone = rawPhone;
  if (rawPhone.length === 13 && rawPhone.startsWith('+63')) {
    formattedPhone = `+63 ${rawPhone.slice(3, 6)} ${rawPhone.slice(6, 9)} ${rawPhone.slice(9)}`;
  } else if (rawPhone.length === 11 && rawPhone.startsWith('09')) {
    formattedPhone = `${rawPhone.slice(0, 4)} ${rawPhone.slice(4, 7)} ${rawPhone.slice(7)}`;
  } else if (!rawPhone) {
    formattedPhone = 'Not provided';
  }

  const serviceTier = orderData.serviceTier || 'Wash, Dry & Fold';
  const serviceSize = orderData.serviceSize || 'Medium';
  const temperature = orderData.temperature || 'Cold';
  const specialInstructions = orderData.specialInstructions || 'Standard care';

  return (
    <View style={styles.container}>
      {/* ------------------------------------------------------------- */}
      {/* 1. TOP BAR: Station Indicator & Exit Action                   */}
      {/* ------------------------------------------------------------- */}
      <View style={[styles.topBar, isKioskPortrait && styles.topBarKiosk]}>
        <View style={styles.stationBadge}>
          <View style={[styles.livePulseDot, isKioskPortrait && styles.livePulseDotKiosk]} />
          <Text style={[styles.stationText, isKioskPortrait && styles.stationTextKiosk]}>
            Smart Locker
          </Text>
        </View>

        <TouchableOpacity
          activeOpacity={0.7}
          onPress={onCancel}
          style={[styles.cancelBtn, isKioskPortrait && styles.cancelBtnKiosk]}
          disabled={isSubmitting}
        >
          <Text style={[styles.cancelBtnText, isKioskPortrait && styles.cancelBtnTextKiosk]}>
            Cancel
          </Text>
        </TouchableOpacity>
      </View>

      {/* ------------------------------------------------------------- */}
      {/* 2. SCROLLABLE SUMMARY CONTENT                                 */}
      {/* ------------------------------------------------------------- */}
      <ScrollView
        style={styles.scrollArea}
        contentContainerStyle={[
          styles.scrollContent,
          isKioskPortrait && styles.scrollContentKiosk,
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Headline */}
        <View style={[styles.headerBlock, isKioskPortrait && styles.headerBlockKiosk]}>
          <Text style={[styles.headline, isKioskPortrait && styles.headlineKiosk]}>
            Review Order Summary
          </Text>
          <Text style={[styles.subline, isKioskPortrait && styles.sublineKiosk]}>
            Please verify your laundry preferences before opening the locker compartment.
          </Text>
        </View>

        {/* Customer Information Card */}
        <View style={[styles.card, isKioskPortrait && styles.cardKiosk]}>
          <View style={[styles.cardHeader, isKioskPortrait && styles.cardHeaderKiosk]}>
            <Text style={[styles.cardTitle, isKioskPortrait && styles.cardTitleKiosk]}>
              Customer Information
            </Text>
          </View>
          <View style={[styles.cardRow, isKioskPortrait && styles.cardRowKiosk]}>
            <Text style={[styles.label, isKioskPortrait && styles.labelKiosk]}>Full Name</Text>
            <Text style={[styles.value, isKioskPortrait && styles.valueKiosk]}>{customerName}</Text>
          </View>
          <View
            style={[
              styles.cardRow,
              isKioskPortrait && styles.cardRowKiosk,
              !customerEmail && styles.noBorder,
            ]}
          >
            <Text style={[styles.label, isKioskPortrait && styles.labelKiosk]}>Mobile Number</Text>
            <Text style={[styles.valueHighlight, isKioskPortrait && styles.valueHighlightKiosk]}>
              {formattedPhone}
            </Text>
          </View>
          {Boolean(customerEmail) && (
            <View
              style={[
                styles.cardRow,
                isKioskPortrait && styles.cardRowKiosk,
                styles.noBorder,
              ]}
            >
              <Text style={[styles.label, isKioskPortrait && styles.labelKiosk]}>Email Address</Text>
              <Text style={[styles.value, isKioskPortrait && styles.valueKiosk]}>{customerEmail}</Text>
            </View>
          )}
        </View>

        {/* Laundry Service & Wash Preferences Card */}
        <View style={[styles.card, isKioskPortrait && styles.cardKiosk]}>
          <View style={[styles.cardHeader, isKioskPortrait && styles.cardHeaderKiosk]}>
            <Text style={[styles.cardTitle, isKioskPortrait && styles.cardTitleKiosk]}>
              Selected Laundry Service
            </Text>
            <View style={[styles.badgeOrange, isKioskPortrait && styles.badgeOrangeKiosk]}>
              <Text style={[styles.badgeOrangeText, isKioskPortrait && styles.badgeOrangeTextKiosk]}>
                {serviceTier}
              </Text>
            </View>
          </View>

          <View style={[styles.cardRow, isKioskPortrait && styles.cardRowKiosk]}>
            <Text style={[styles.label, isKioskPortrait && styles.labelKiosk]}>
              Compartment / Load Size
            </Text>
            <Text style={[styles.valueBold, isKioskPortrait && styles.valueBoldKiosk]}>
              {serviceSize}
            </Text>
          </View>

          <View style={[styles.cardRow, isKioskPortrait && styles.cardRowKiosk]}>
            <Text style={[styles.label, isKioskPortrait && styles.labelKiosk]}>
              Water Temperature
            </Text>
            <Text style={[styles.value, isKioskPortrait && styles.valueKiosk]}>
              {temperature} Wash
            </Text>
          </View>

          {Array.isArray(orderData.selectedAddons) && orderData.selectedAddons.length > 0 && (
            <View style={[styles.cardRow, isKioskPortrait && styles.cardRowKiosk]}>
              <Text style={[styles.label, isKioskPortrait && styles.labelKiosk]}>
                Selected Add-ons
              </Text>
              <Text style={[styles.value, isKioskPortrait && styles.valueKiosk, styles.valueWrapRight]}>
                {orderData.selectedAddons.map(function (a) {
                  const qty = Number(a.quantity || 1);
                  return qty + 'x ' + a.label;
                }).join(', ')}
              </Text>
            </View>
          )}

          <View
            style={[
              styles.cardRow,
              isKioskPortrait && styles.cardRowKiosk,
              styles.noBorder,
            ]}
          >
            <Text style={[styles.label, isKioskPortrait && styles.labelKiosk]}>
              Special Instructions
            </Text>
            <Text style={[styles.valueItalic, isKioskPortrait && styles.valueItalicKiosk]}>
              {specialInstructions}
            </Text>
          </View>
        </View>

        {/* Facility Notice Card */}
        <View style={[styles.noticeCard, isKioskPortrait && styles.noticeCardKiosk]}>
          <View style={styles.noticeHeader}>
            <View style={styles.noticeDot} />
            <Text style={[styles.noticeTitle, isKioskPortrait && styles.noticeTitleKiosk]}>
              Billing & Drop-off Notice
            </Text>
          </View>
          <Text style={[styles.noticeText, isKioskPortrait && styles.noticeTextKiosk]}>
            Your laundry bag will be weighed and billed accurately upon arrival at our central facility. An SMS with your tracking receipt and claim PIN will be transmitted to {formattedPhone}.{Boolean(customerEmail) ? ` Order status updates will also be emailed to ${customerEmail}.` : ''}
          </Text>
        </View>
      </ScrollView>

      {/* ------------------------------------------------------------- */}
      {/* 3. FIXED BOTTOM ACTIONS (CTA BUTTONS)                         */}
      {/* ------------------------------------------------------------- */}
      <View style={[styles.footer, isKioskPortrait && styles.footerKiosk]}>
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={onConfirmAndUnlock}
          disabled={isSubmitting}
          style={[
            styles.confirmBtn,
            isKioskPortrait && styles.confirmBtnKiosk,
            isSubmitting && styles.confirmBtnDisabled,
          ]}
        >
          {isSubmitting ? (
            <View style={styles.btnRow}>
              <ActivityIndicator color={COLORS.white} size="small" />
              <Text style={[styles.confirmBtnText, isKioskPortrait && styles.confirmBtnTextKiosk]}>
                Allocating & Opening Locker Door...
              </Text>
            </View>
          ) : (
            <View style={styles.btnRow}>
              <Text style={[styles.confirmBtnText, isKioskPortrait && styles.confirmBtnTextKiosk]}>
                Open Locker Door & Deposit
              </Text>
              <Text style={[styles.btnArrow, isKioskPortrait && styles.btnArrowKiosk]}>→</Text>
            </View>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.7}
          onPress={onEditPreferences}
          disabled={isSubmitting}
          style={[styles.editBtn, isKioskPortrait && styles.editBtnKiosk]}
        >
          <Text style={[styles.editBtnText, isKioskPortrait && styles.editBtnTextKiosk]}>
            ← Change Preferences
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f8fafc',
    justifyContent: 'space-between',
  },

  // -------------------------------------------------------------
  // TOP BAR
  // -------------------------------------------------------------
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 12,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  stationBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  livePulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#22c55e',
  },
  stationText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
  },
  cancelBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
    backgroundColor: '#f1f5f9',
  },
  cancelBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },

  // -------------------------------------------------------------
  // CONTENT AREA
  // -------------------------------------------------------------
  scrollArea: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 24,
    paddingVertical: 20,
    gap: 16,
  },
  headerBlock: {
    marginBottom: 4,
  },
  headline: {
    fontFamily: FONT_FAMILY,
    fontSize: 24,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: -0.5,
    marginBottom: 6,
  },
  subline: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    color: '#64748b',
    lineHeight: 18,
  },

  // Cards
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 6,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000000',
    shadowOpacity: 0.04,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 6,
    elevation: 2,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 12,
    marginBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  cardTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  badgeOrange: {
    backgroundColor: '#fff7ed',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#ffedd5',
  },
  badgeOrangeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.orange,
  },
  cardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#f8fafc',
  },
  noBorder: {
    borderBottomWidth: 0,
    paddingBottom: 0,
  },
  label: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    color: '#64748b',
    fontWeight: '500',
  },
  value: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
  },
  valueBold: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: '#0f172a',
  },
  valueHighlight: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.orange,
  },
  valueItalic: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '500',
    fontStyle: 'italic',
    color: '#475569',
    maxWidth: '55%',
    textAlign: 'right',
  },

  // Notice card
  noticeCard: {
    backgroundColor: '#eff6ff',
    borderRadius: 6,
    padding: 16,
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  noticeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  noticeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#2563eb',
  },
  noticeTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '700',
    color: '#1d4ed8',
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  noticeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: '#334155',
    lineHeight: 17,
  },

  // -------------------------------------------------------------
  // FOOTER ACTIONS
  // -------------------------------------------------------------
  footer: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 24,
    paddingTop: 14,
    paddingBottom: 24,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    gap: 10,
  },
  confirmBtn: {
    backgroundColor: COLORS.orange,
    borderRadius: 6,
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    shadowColor: COLORS.orange,
    shadowOpacity: 0.25,
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 8,
    elevation: 3,
  },
  confirmBtnDisabled: {
    opacity: 0.65,
  },
  btnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  confirmBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: '#ffffff',
    letterSpacing: -0.2,
  },
  btnArrow: {
    fontSize: 18,
    color: '#ffffff',
    fontWeight: '700',
  },
  editBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
  editBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '600',
    color: '#64748b',
  },
  valueWrapRight: {
    maxWidth: '58%',
    textAlign: 'right',
  },

  // Balanced Portrait Kiosk Tablet Scale (readable without oversizing)
  topBarKiosk: {
    paddingHorizontal: 30,
    paddingTop: 24,
    paddingBottom: 16,
  },
  livePulseDotKiosk: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  stationTextKiosk: {
    fontSize: 16,
  },
  cancelBtnKiosk: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 6,
  },
  cancelBtnTextKiosk: {
    fontSize: 15,
  },
  scrollContentKiosk: {
    paddingHorizontal: 30,
    paddingVertical: 24,
    gap: 20,
  },
  headerBlockKiosk: {
    marginBottom: 6,
  },
  headlineKiosk: {
    fontSize: 30,
    marginBottom: 8,
  },
  sublineKiosk: {
    fontSize: 16,
    lineHeight: 23,
  },
  cardKiosk: {
    borderRadius: 10,
    padding: 24,
  },
  cardHeaderKiosk: {
    paddingBottom: 14,
    marginBottom: 14,
  },
  cardTitleKiosk: {
    fontSize: 16,
    letterSpacing: 0.6,
  },
  badgeOrangeKiosk: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
  },
  badgeOrangeTextKiosk: {
    fontSize: 14,
  },
  cardRowKiosk: {
    paddingVertical: 14,
  },
  labelKiosk: {
    fontSize: 16,
  },
  valueKiosk: {
    fontSize: 17,
  },
  valueBoldKiosk: {
    fontSize: 17,
  },
  valueHighlightKiosk: {
    fontSize: 17,
  },
  valueItalicKiosk: {
    fontSize: 15,
    lineHeight: 21,
  },
  noticeCardKiosk: {
    borderRadius: 10,
    padding: 20,
  },
  noticeTitleKiosk: {
    fontSize: 15,
  },
  noticeTextKiosk: {
    fontSize: 15,
    lineHeight: 22,
  },
  footerKiosk: {
    paddingHorizontal: 30,
    paddingTop: 16,
    paddingBottom: 26,
    gap: 12,
  },
  confirmBtnKiosk: {
    minHeight: 64,
    borderRadius: 8,
  },
  confirmBtnTextKiosk: {
    fontSize: 19,
  },
  btnArrowKiosk: {
    fontSize: 21,
  },
  editBtnKiosk: {
    paddingVertical: 12,
  },
  editBtnTextKiosk: {
    fontSize: 16,
  },
});
