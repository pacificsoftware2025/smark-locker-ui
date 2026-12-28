import React, { useState, useEffect } from 'react';
import { 
  View, 
  Text, 
  TouchableOpacity, 
  TextInput, 
  ScrollView, 
  StyleSheet,
  ActivityIndicator,
  Alert,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { COLORS } from '../theme';
import { LOAD_SIZES } from '../constants/laundry';
import { fetchStationPricing } from '../services/api';

// Same Plus Jakarta Sans font family used in OrderSummaryScreen
const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
  android: 'sans-serif',
  ios: 'system-ui',
  default: 'sans-serif',
});

// ==============================================================================
// REACT NATIVE COMPONENT: ServicePreferenceModal
// Step 2B: Laundry preferences sheet matching Image 1.
//
// In Vanilla JS:
//   function renderPreferences(stationData) {
//     let selectedTier = 'Wash, Dry & Fold';
//     let size = 'Medium';
//     saveButton.addEventListener('click', onUnlockClick);
//   }
// ==============================================================================
export function ServicePreferenceModal(props) {
  const visible = props.visible;
  const onClose = props.onClose;
  const onUserInteraction = props.onUserInteraction;
  const onSaveAndUnlock = props.onSaveAndUnlock;
  const stationId = props.stationId || 'SETUP REQUIRED';
  const assignedBox = props.assignedBox || '';
  const sizeAvailability = props.sizeAvailability || { small: 0, medium: 0, large: 0 };
  const initialPreferences = props.initialPreferences || {};

  // Detect tall portrait kiosk tablets (same responsive threshold as HomeScreen/FaceScan)
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isKioskPortrait = screenWidth >= 540 && screenHeight >= 800;

  // Helper to verify if compartments exist for a size
  function isSizeAvailable(sizeName) {
    const key = (sizeName || '').toLowerCase();
    return Number(sizeAvailability[key] || 0) > 0;
  }

  // Selected Service Options States
  const [selectedService, setSelectedService] = useState(initialPreferences.serviceTier || '');
  const [selectedSize, setSelectedSize] = useState(function () {
    if (initialPreferences.serviceSize && isSizeAvailable(initialPreferences.serviceSize)) {
      return initialPreferences.serviceSize;
    }
    if (isSizeAvailable('Medium')) return 'Medium';
    if (isSizeAvailable('Small')) return 'Small';
    if (isSizeAvailable('Large')) return 'Large';
    return 'Medium';
  });
  const [temperature, setTemperature] = useState(initialPreferences.temperature || 'Cold'); // 'Cold' | 'Warm'
  const [specialInstructions, setSpecialInstructions] = useState(initialPreferences.specialInstructions || '');
  
  // Dynamic operator service pricing & compartment kg capacities fetched from PostgreSQL
  // Starts empty (no pre-filled defaults) and loads live from GET /api/pricing/station/:stationId
  const [serviceOptions, setServiceOptions] = useState([]);
  const [addonOptions, setAddonOptions] = useState([]);
  const [addonQuantities, setAddonQuantities] = useState(initialPreferences.addonQuantities || {});
  const [isLoadingPricing, setIsLoadingPricing] = useState(false);
  const [loadSizeOptions, setLoadSizeOptions] = useState(LOAD_SIZES);

  // Solenoid door actuation spinner state
  const [isUnlocking, setIsUnlocking] = useState(false);

  // Fetch live operator service rates, compartment max kg, and softener price when modal opens
  useEffect(function () {
    if (!visible || !stationId || stationId === 'SETUP REQUIRED') {
      return;
    }

    let isMounted = true;
    setIsLoadingPricing(true);

    fetchStationPricing(stationId)
      .then(function (pricing) {
        if (!isMounted) {
          return;
        }

        if (!pricing) {
          setServiceOptions([]);
          setAddonOptions([]);
          setSelectedService('');
          return;
        }

        if (Array.isArray(pricing.services)) {
          const activeList = pricing.services
            .filter(function (s) {
              return s.active !== false;
            })
            .map(function (s) {
              const svcPrice = s.price !== undefined ? Number(s.price) : Number(s.ratePerKg || 0);
              const cleanPrice = isNaN(svcPrice) ? 0 : svcPrice;
              const rawMaxKg = s.maxKg !== undefined ? Number(s.maxKg) : Number(s.max_kg || 0);
              const cleanMaxKg = isNaN(rawMaxKg) || rawMaxKg < 0 ? 0 : rawMaxKg;
              let priceLabel = '₱' + cleanPrice;
              let maxKgLabel = '';
              if (cleanMaxKg > 0) {
                priceLabel = '₱' + cleanPrice + ' / load';
                maxKgLabel = 'Max ' + cleanMaxKg + ' kg per load';
              }
              return {
                id: s.id,
                label: s.label,
                basePrice: priceLabel,
                maxKg: cleanMaxKg,
                maxKgLabel: maxKgLabel,
                description: s.description || '',
              };
            });

          setServiceOptions(activeList);
          if (activeList.length > 0) {
            setSelectedService(function (prev) {
              const exists = activeList.some(function (item) {
                return item.label === prev;
              });
              if (exists) {
                return prev;
              }
              return activeList[0].label;
            });
          } else {
            setSelectedService('');
          }
        } else {
          setServiceOptions([]);
          setSelectedService('');
        }

        if (Array.isArray(pricing.addons)) {
          const activeAddons = pricing.addons
            .filter(function (a) {
              return a.active !== false;
            })
            .map(function (a) {
              return {
                id: a.id,
                label: a.label,
                category: a.category || '',
                price: Number(a.price) || 0,
                autoApply: Boolean(a.autoApply),
              };
            });
          setAddonOptions(activeAddons);
        } else {
          setAddonOptions([]);
        }

        if (pricing.weightRules) {
          const wr = pricing.weightRules;
          const smallVal = Number(wr.smallMaxKg) || 0;
          const mediumVal = Number(wr.mediumMaxKg) || 0;
          const largeVal = Number(wr.largeMaxKg) || 0;
          setLoadSizeOptions([
            { id: 'Small', label: 'Small', maxKg: smallVal > 0 ? 'Max ' + smallVal + 'kg' : '0 kg' },
            { id: 'Medium', label: 'Medium', maxKg: mediumVal > 0 ? 'Max ' + mediumVal + 'kg' : '0 kg', default: true },
            { id: 'Large', label: 'Large', maxKg: largeVal > 0 ? 'Max ' + largeVal + 'kg' : '0 kg' },
          ]);
        }
      })
      .finally(function () {
        if (isMounted) {
          setIsLoadingPricing(false);
        }
      });

    return function () {
      isMounted = false;
    };
  }, [visible, stationId]);

  // Sync initialPreferences when modal opens/changes
  useEffect(function () {
    if (visible && props.initialPreferences) {
      if (props.initialPreferences.serviceTier) setSelectedService(props.initialPreferences.serviceTier);
      if (props.initialPreferences.serviceSize) setSelectedSize(props.initialPreferences.serviceSize);
      if (props.initialPreferences.temperature) setTemperature(props.initialPreferences.temperature);
      if (props.initialPreferences.addonQuantities) setAddonQuantities(props.initialPreferences.addonQuantities);
      if (props.initialPreferences.specialInstructions !== undefined) setSpecialInstructions(props.initialPreferences.specialInstructions);
    }
  }, [visible, props.initialPreferences]);

  // Auto-switch to an available size if the currently selected size becomes full
  useEffect(function () {
    if (!isSizeAvailable(selectedSize)) {
      const firstAvailable = LOAD_SIZES.find(function (s) {
        return isSizeAvailable(s.label);
      });
      if (firstAvailable) {
        setSelectedSize(firstAvailable.label);
      }
    }
  }, [sizeAvailability]);

  function handleAddonQuantityChange(addonId, nextQty) {
    let parsed = parseInt(String(nextQty || '0'), 10);
    if (isNaN(parsed) || parsed < 0) {
      parsed = 0;
    }
    // Cap add-on quantity at 50 to match the Express.js backend validation limit
    // so customers cannot submit an order that the server will reject.
    if (parsed > 50) {
      parsed = 50;
    }
    setAddonQuantities(function (prev) {
      const updated = { ...prev };
      if (parsed === 0) {
        delete updated[addonId];
      } else {
        updated[addonId] = parsed;
      }
      return updated;
    });
  }

  function handleAddonStep(addonId, delta) {
    const currentQty = Number(addonQuantities[addonId] || 0);
    handleAddonQuantityChange(addonId, currentQty + delta);
  }

  // Triggered when user taps "Continue to Order Summary"
  function handleUnlockPress() {
    if (serviceOptions.length === 0 || !selectedService) {
      Alert.alert(
        'No Laundry Service Available',
        'No laundry services are configured for this station yet. Please add a laundry service in the Operator Dashboard.',
        [{ text: 'OK' }]
      );
      return;
    }

    if (!isSizeAvailable(selectedSize)) {
      Alert.alert(
        'Compartment Size Full',
        `All ${selectedSize} locker compartments are currently occupied. Please choose another size.`,
        [{ text: 'OK' }]
      );
      return;
    }

    const chosenAddons = [];
    for (let i = 0; i < addonOptions.length; i += 1) {
      const item = addonOptions[i];
      if (item.autoApply) {
        chosenAddons.push({ ...item, quantity: 1 });
      } else {
        const qty = Number(addonQuantities[item.id] || 0);
        if (qty > 0) {
          chosenAddons.push({ ...item, quantity: qty });
        }
      }
    }

    // Prepare complete order payload
    const orderPreferences = {
      serviceTier: selectedService,
      serviceSize: selectedSize,
      temperature: temperature,
      addonQuantities: addonQuantities,
      selectedAddons: chosenAddons,
      specialInstructions: specialInstructions.trim() || 'Standard care',
      compartmentNumber: assignedBox, // Explicit locker compartment number
      boxNumber: assignedBox,
      assignedBox: assignedBox,
      stationId: stationId,
    };

    onSaveAndUnlock(orderPreferences);
  }

  if (!visible) {
    return null;
  }

  const hasAnyAvailableLocker =
    isSizeAvailable('small') || isSizeAvailable('medium') || isSizeAvailable('large');
  const isSelectedSizeFull = !isSizeAvailable(selectedSize);
  const isContinueDisabled =
    isLoadingPricing ||
    serviceOptions.length === 0 ||
    !selectedService ||
    !hasAnyAvailableLocker ||
    isSelectedSizeFull;

  let continueButtonLabel = 'Continue to Order Summary';
  if (!hasAnyAvailableLocker) {
    continueButtonLabel = 'No Available Lockers';
  } else if (isSelectedSizeFull) {
    continueButtonLabel = 'Selected Size Full';
  }

  return (
    <View
      style={styles.pageContainer}
      onTouchStart={onUserInteraction}
      onMouseDown={onUserInteraction}
    >
      {/* ----------------------------------------------------------- */}
      {/* FULL-PAGE HEADER: Station Pill, Box Pill, Close Button      */}
      {/* ----------------------------------------------------------- */}
      <View style={[styles.header, isKioskPortrait && styles.headerKiosk]}>
        <View style={styles.headerLeft}>
          <View style={styles.badgeRow}>
            <View style={[styles.stationBadge, isKioskPortrait && styles.stationBadgeKiosk]}>
              <View style={[styles.livePulseDot, isKioskPortrait && styles.livePulseDotKiosk]} />
              <Text style={[styles.stationText, isKioskPortrait && styles.stationTextKiosk]}>Online</Text>
            </View>
            
            <View style={[styles.boxBadge, isKioskPortrait && styles.boxBadgeKiosk]}>
              <Text style={[styles.boxText, isKioskPortrait && styles.boxTextKiosk]}>
                {selectedSize} Compartment
              </Text>
            </View>
          </View>

          <Text style={[styles.modalTitle, isKioskPortrait && styles.modalTitleKiosk]}>
            Select Service & Drop Off
          </Text>
          <Text style={[styles.modalSub, isKioskPortrait && styles.modalSubKiosk]}>
            Configure wash preferences before door unlocks.
          </Text>
        </View>

        <TouchableOpacity
          activeOpacity={0.7}
          onPress={onClose}
          disabled={isUnlocking}
          style={[styles.closeBtn, isKioskPortrait && styles.closeBtnKiosk]}
          accessibilityLabel="Cancel and return home"
        >
          <Text style={[styles.closeBtnText, isKioskPortrait && styles.closeBtnTextKiosk]}>✕</Text>
        </TouchableOpacity>
      </View>

      {/* ----------------------------------------------------------- */}
      {/* FULL-HEIGHT SCROLLABLE FORM BODY                            */}
      {/* ----------------------------------------------------------- */}
      <ScrollView 
        style={styles.scrollArea}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scrollContent,
          isKioskPortrait && styles.scrollContentKiosk,
        ]}
      >
            
            {/* 1. LAUNDRY SERVICE TIER */}
            <View style={[styles.sectionBlock, isKioskPortrait && styles.sectionBlockKiosk]}>
              <View style={styles.labelRow}>
                <Text style={[styles.sectionLabel, isKioskPortrait && styles.sectionLabelKiosk]}>
                  LAUNDRY SERVICE TIER
                </Text>
                <Text style={[styles.weighedTag, isKioskPortrait && styles.weighedTagKiosk]}>
                  Weighed at Laundry Shop
                </Text>
              </View>

              <View style={[styles.serviceStack, isKioskPortrait && styles.serviceStackKiosk]}>
                {isLoadingPricing ? (
                  <View style={styles.loadingServicesBox}>
                    <ActivityIndicator size="small" color={COLORS.orange} />
                    <Text style={[styles.loadingServicesText, isKioskPortrait && styles.loadingServicesTextKiosk]}>
                      Loading laundry services...
                    </Text>
                  </View>
                ) : serviceOptions.length === 0 ? (
                  <View style={styles.emptyServicesCard}>
                    <Text style={styles.emptyServicesTitle}>Add Laundry Service</Text>
                    <Text style={styles.emptyServicesSub}>
                      No laundry services are configured for this station yet. Please add services in the Operator Dashboard.
                    </Text>
                  </View>
                ) : (
                  serviceOptions.map(function (service) {
                    const isSelected = selectedService === service.label;
                    return (
                      <TouchableOpacity
                        key={service.id}
                        activeOpacity={0.8}
                        onPress={function () { setSelectedService(service.label); }}
                        style={[
                          styles.serviceTile,
                          isKioskPortrait && styles.serviceTileKiosk,
                          isSelected && styles.serviceTileSelected,
                        ]}
                      >
                        <View style={styles.tileLeft}>
                          <View
                            style={[
                              styles.radioCircle,
                              isKioskPortrait && styles.radioCircleKiosk,
                              isSelected && styles.radioCircleActive,
                            ]}
                          >
                            {isSelected && <Text style={styles.radioCheckmark}>✓</Text>}
                          </View>
                          <View style={styles.tileInfo}>
                            <Text style={[styles.tileName, isKioskPortrait && styles.tileNameKiosk]}>
                              {service.label}
                            </Text>
                            {Boolean(service.description) && (
                              <Text style={[styles.tileDesc, isKioskPortrait && styles.tileDescKiosk]}>
                                {service.description}
                              </Text>
                            )}
                            {Boolean(service.maxKgLabel) && (
                              <Text style={[styles.tileLimit, isKioskPortrait && styles.tileLimitKiosk]}>
                                {service.maxKgLabel}
                              </Text>
                            )}
                          </View>
                        </View>

                        <View
                          style={[
                            styles.priceChip,
                            isKioskPortrait && styles.priceChipKiosk,
                            isSelected && styles.priceChipSelected,
                          ]}
                        >
                          <Text
                            style={[
                              styles.priceText,
                              isKioskPortrait && styles.priceTextKiosk,
                              isSelected && styles.priceTextSelected,
                            ]}
                          >
                            {service.basePrice}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    );
                  })
                )}
              </View>

              {serviceOptions.some(function (svc) { return svc.maxKg > 0; }) && (
                <View style={[styles.weightRateNoteBox, isKioskPortrait && styles.weightRateNoteBoxKiosk]}>
                  <Text style={[styles.weightRateNoteText, isKioskPortrait && styles.weightRateNoteTextKiosk]}>
                    Final load count is confirmed when weighed at the laundry shop. Extra weight beyond the max kg is billed as an additional load.
                  </Text>
                </View>
              )}
            </View>

            {/* 2. SELECT LOCKER COMPARTMENT SIZE */}
            <View style={[styles.sectionBlock, isKioskPortrait && styles.sectionBlockKiosk]}>
              <Text style={[styles.sectionLabel, isKioskPortrait && styles.sectionLabelKiosk]}>
                SELECT LOCKER COMPARTMENT SIZE
              </Text>
              <View style={[styles.sizeGrid, isKioskPortrait && styles.sizeGridKiosk]}>
                {loadSizeOptions.map(function (size) {
                  const isSizeActive = selectedSize === size.label;
                  const available = isSizeAvailable(size.label);

                  return (
                    <TouchableOpacity
                      key={size.id}
                      activeOpacity={available ? 0.8 : 1}
                      onPress={function () {
                        if (!available) {
                          Alert.alert(
                            'Size Occupied',
                            `All ${size.label} locker compartments are currently occupied. Please choose another available size.`,
                            [{ text: 'OK' }]
                          );
                          return;
                        }
                        setSelectedSize(size.label);
                      }}
                      style={[
                        styles.sizeBtn,
                        isKioskPortrait && styles.sizeBtnKiosk,
                        isSizeActive && styles.sizeBtnActive,
                        !available && styles.sizeBtnDisabled,
                      ]}
                    >
                      <View style={styles.sizeTitleRow}>
                        <Text style={[
                          styles.sizeLabel,
                          isKioskPortrait && styles.sizeLabelKiosk,
                          isSizeActive && styles.sizeLabelActive,
                          !available && styles.sizeLabelDisabled
                        ]}>
                          {size.label}
                        </Text>
                        {!available && (
                          <View style={styles.sizeFullBadge}>
                            <Text style={styles.sizeFullBadgeText}>FULL</Text>
                          </View>
                        )}
                      </View>
                      {!available && (
                        <Text style={[styles.sizeKg, styles.sizeKgDisabled]}>
                          0 Available
                        </Text>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* 2B. ADD-ONS (DYNAMIC FROM OPERATOR SERVICE & PRICING) */}
            <View style={[styles.sectionBlock, isKioskPortrait && styles.sectionBlockKiosk]}>
              <Text style={[styles.sectionLabel, isKioskPortrait && styles.sectionLabelKiosk]}>
                ADD-ONS
              </Text>
              {isLoadingPricing && (
                <View style={styles.addonEmptyBox}>
                  <Text style={[styles.addonEmptyText, isKioskPortrait && styles.addonEmptyTextKiosk]}>
                    Loading add-ons...
                  </Text>
                </View>
              )}
              {!isLoadingPricing && addonOptions.length === 0 && (
                <View style={styles.addonEmptyBox}>
                  <Text style={[styles.addonEmptyText, isKioskPortrait && styles.addonEmptyTextKiosk]}>
                    No add-ons available
                  </Text>
                </View>
              )}
              {!isLoadingPricing && addonOptions.length > 0 && (
                <View style={[styles.addonsList, isKioskPortrait && styles.addonsListKiosk]}>
                  {addonOptions.map(function (addon) {
                    const qty = addon.autoApply ? 1 : Number(addonQuantities[addon.id] || 0);
                    const isSelected = qty > 0;
                    let priceLabel = '+₱' + addon.price;
                    if (addon.autoApply) {
                      priceLabel = addon.price > 0 ? '+₱' + addon.price + ' (Included)' : 'Included';
                    } else if (qty > 1) {
                      priceLabel = '+₱' + (addon.price * qty);
                    }

                    return (
                      <View
                        key={addon.id}
                        style={[
                          styles.addonTile,
                          isKioskPortrait && styles.addonTileKiosk,
                          isSelected && styles.addonTileSelected,
                        ]}
                      >
                        <TouchableOpacity
                          activeOpacity={addon.autoApply ? 1 : 0.8}
                          onPress={function () {
                            if (!addon.autoApply && qty === 0) {
                              handleAddonStep(addon.id, 1);
                            }
                          }}
                          style={styles.addonTileInfo}
                        >
                          <Text
                            style={[
                              styles.addonTileName,
                              isKioskPortrait && styles.addonTileNameKiosk,
                              isSelected && styles.addonTileNameSelected,
                            ]}
                          >
                            {addon.label}
                          </Text>
                          {Boolean(addon.category) && (
                            <Text style={[styles.addonCategoryText, isKioskPortrait && styles.addonCategoryTextKiosk]}>
                              {addon.category} • ₱{addon.price} each
                            </Text>
                          )}
                        </TouchableOpacity>

                        {!addon.autoApply && (
                          <View style={styles.addonQtyBox}>
                            <TouchableOpacity
                              activeOpacity={0.75}
                              onPress={function () { handleAddonStep(addon.id, -1); }}
                              style={[styles.addonQtyBtn, isKioskPortrait && styles.addonQtyBtnKiosk]}
                            >
                              <Text style={[styles.addonQtyBtnText, isKioskPortrait && styles.addonQtyBtnTextKiosk]}>
                                -
                              </Text>
                            </TouchableOpacity>

                            <TextInput
                              value={String(qty)}
                              onChangeText={function (txt) {
                                handleAddonQuantityChange(addon.id, txt.replace(/[^0-9]/g, ''));
                              }}
                              keyboardType="numeric"
                              maxLength={2}
                              style={[styles.addonQtyInput, isKioskPortrait && styles.addonQtyInputKiosk]}
                            />

                            <TouchableOpacity
                              activeOpacity={0.75}
                              onPress={function () { handleAddonStep(addon.id, 1); }}
                              style={[styles.addonQtyBtn, isKioskPortrait && styles.addonQtyBtnKiosk]}
                            >
                              <Text style={[styles.addonQtyBtnText, isKioskPortrait && styles.addonQtyBtnTextKiosk]}>
                                +
                              </Text>
                            </TouchableOpacity>
                          </View>
                        )}

                        <View
                          style={[
                            styles.priceChip,
                            isKioskPortrait && styles.priceChipKiosk,
                            isSelected && styles.priceChipSelected,
                          ]}
                        >
                          <Text
                            style={[
                              styles.priceText,
                              isKioskPortrait && styles.priceTextKiosk,
                              isSelected && styles.priceTextSelected,
                            ]}
                          >
                            {priceLabel}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>

            {/* 3. WATER TEMPERATURE */}
            <View style={[styles.sectionBlock, isKioskPortrait && styles.sectionBlockKiosk]}>
              <Text style={[styles.sectionLabel, isKioskPortrait && styles.sectionLabelKiosk]}>
                WATER TEMPERATURE
              </Text>
              <View style={styles.segmentedGroup}>
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={function () { setTemperature('Cold'); }}
                  style={[
                    styles.segmentBtn,
                    isKioskPortrait && styles.segmentBtnKiosk,
                    temperature === 'Cold' && styles.segmentBtnSlateActive,
                  ]}
                >
                  <Text style={[
                    styles.segmentText,
                    isKioskPortrait && styles.segmentTextKiosk,
                    temperature === 'Cold' && styles.segmentTextActive,
                  ]}>
                    Cold
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={function () { setTemperature('Warm'); }}
                  style={[
                    styles.segmentBtn,
                    isKioskPortrait && styles.segmentBtnKiosk,
                    temperature === 'Warm' && styles.segmentBtnOrangeActive,
                  ]}
                >
                  <Text style={[
                    styles.segmentText,
                    isKioskPortrait && styles.segmentTextKiosk,
                    temperature === 'Warm' && styles.segmentTextActive,
                  ]}>
                    Warm
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* 4. SPECIAL INSTRUCTIONS */}
            <View style={[styles.sectionBlock, isKioskPortrait && styles.sectionBlockKiosk]}>
              <Text style={[styles.sectionLabel, isKioskPortrait && styles.sectionLabelKiosk]}>
                SPECIAL INSTRUCTIONS
              </Text>
              <TextInput
                value={specialInstructions}
                onChangeText={setSpecialInstructions}
                multiline={true}
                numberOfLines={3}
                placeholder="Special instructions (e.g. delicate fabrics, separate whites, baby hypoallergenic detergent)..."
                placeholderTextColor={COLORS.slate400}
                style={[styles.instructionInput, isKioskPortrait && styles.instructionInputKiosk]}
              />
            </View>

            {/* 5. PRICING NOTICE BANNER */}
            <View style={[styles.noticeCard, isKioskPortrait && styles.noticeCardKiosk]}>
              <View style={styles.noticeDot} />
              <View style={styles.noticeTextCol}>
                <Text style={[styles.noticeTitle, isKioskPortrait && styles.noticeTitleKiosk]}>
                  No payment due right now
                </Text>
                <Text style={[styles.noticeSub, isKioskPortrait && styles.noticeSubKiosk]}>
                  Final invoice will be calculated and sent after verified scale weighing at the laundry shop.
                </Text>
              </View>
            </View>

      </ScrollView>

      {/* ----------------------------------------------------------- */}
      {/* FIXED BOTTOM CTA FOOTER                                     */}
      {/* ----------------------------------------------------------- */}
      <View style={[styles.modalFooter, isKioskPortrait && styles.modalFooterKiosk]}>
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={handleUnlockPress}
          disabled={isContinueDisabled}
          style={[
            styles.unlockBtn,
            isKioskPortrait && styles.unlockBtnKiosk,
            isContinueDisabled && styles.unlockBtnDisabled,
          ]}
        >
          <View style={styles.unlockingRow}>
            <Text style={[styles.unlockBtnText, isKioskPortrait && styles.unlockBtnTextKiosk]}>
              {continueButtonLabel}
            </Text>
            {!isContinueDisabled && <Text style={styles.unlockBtnArrow}>→</Text>}
          </View>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pageContainer: {
    flex: 1,
    width: '100%',
    backgroundColor: COLORS.white,
    justifyContent: 'space-between',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 14,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate200,
  },
  headerKiosk: {
    paddingHorizontal: 30,
    paddingTop: 24,
    paddingBottom: 18,
  },
  scrollArea: {
    flex: 1,
    backgroundColor: '#f8fafc',
  },
  headerLeft: {
    flex: 1,
    gap: 4,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  stationBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.emeraldSubtle,
    borderWidth: 1,
    borderColor: COLORS.emeraldBorder,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 4,
  },
  livePulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.emerald,
    marginRight: 6,
  },
  stationText: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.emeraldDark,
  },
  boxBadge: {
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 4,
  },
  boxText: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.slate800,
  },
  modalTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 20,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: -0.5,
  },
  modalSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    color: COLORS.slate600,
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 6,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
  closeBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  scrollContent: {
    paddingHorizontal: 22,
    paddingVertical: 18,
    gap: 18,
  },
  scrollContentKiosk: {
    paddingHorizontal: 30,
    paddingVertical: 22,
    gap: 22,
  },
  sectionBlock: {
    gap: 8,
  },
  sectionBlockKiosk: {
    gap: 10,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.slate800,
    letterSpacing: 0.5,
  },
  weighedTag: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.orange,
    backgroundColor: COLORS.orangeSubtle,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  serviceStack: {
    gap: 10,
  },
  loadingServicesBox: {
    minHeight: 72,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    backgroundColor: COLORS.slate50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 16,
  },
  loadingServicesText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  emptyServicesCard: {
    borderRadius: 6,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: COLORS.orangeBorder,
    backgroundColor: COLORS.orangeSubtle,
    paddingHorizontal: 18,
    paddingVertical: 18,
    alignItems: 'center',
    gap: 4,
  },
  emptyServicesTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.orangeHover,
  },
  emptyServicesSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 12.5,
    fontWeight: '500',
    color: COLORS.slate600,
    textAlign: 'center',
    lineHeight: 18,
  },
  serviceTile: {
    minHeight: 64, // Touch target >= 44px
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  serviceTileSelected: {
    backgroundColor: COLORS.orangeSubtle,
    borderColor: COLORS.orange,
    borderWidth: 2,
  },
  tileLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  radioCircle: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: COLORS.slate300,
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioCircleActive: {
    backgroundColor: COLORS.orange,
    borderColor: COLORS.orange,
  },
  radioCheckmark: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: '900',
  },
  tileInfo: {
    flex: 1,
    gap: 2,
  },
  tileName: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  tileDesc: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: COLORS.slate600,
    lineHeight: 16,
  },
  tileLimit: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.orange,
    marginTop: 2,
  },
  priceChip: {
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
    marginLeft: 8,
  },
  priceChipSelected: {
    backgroundColor: COLORS.white,
    borderColor: COLORS.orangeBorder,
  },
  priceText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  priceTextSelected: {
    color: COLORS.orange,
  },
  addonsList: {
    gap: 8,
  },
  addonTile: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  addonTileSelected: {
    backgroundColor: COLORS.orangeSubtle,
    borderColor: COLORS.orange,
  },
  addonTileInfo: {
    flex: 1,
    gap: 2,
  },
  addonTileName: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.slate900,
  },
  addonTileNameSelected: {
    color: COLORS.orange,
  },
  addonCategoryText: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.slate500,
  },
  addonQtyBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 4,
    marginLeft: 8,
    overflow: 'hidden',
  },
  addonQtyBtn: {
    width: 30,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.slate100,
  },
  addonQtyBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  addonQtyInput: {
    width: 34,
    height: 32,
    textAlign: 'center',
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate900,
    padding: 0,
  },
  addonEmptyBox: {
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  addonEmptyText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12.5,
    fontWeight: '600',
    color: COLORS.slate500,
  },
  sizeGrid: {
    flexDirection: 'row',
    gap: 10,
  },
  sizeBtn: {
    flex: 1,
    minHeight: 58,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    gap: 2,
  },
  sizeBtnActive: {
    backgroundColor: COLORS.orangeSubtle,
    borderColor: COLORS.orange,
    borderWidth: 2,
  },
  sizeBtnDisabled: {
    backgroundColor: '#f1f5f9',
    borderColor: '#cbd5e1',
    opacity: 0.55,
  },
  sizeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sizeFullBadge: {
    backgroundColor: '#ef4444',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  sizeFullBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 9,
    fontWeight: '900',
    color: '#ffffff',
    letterSpacing: 0.5,
  },
  sizeLabelDisabled: {
    color: '#94a3b8',
  },
  sizeKgDisabled: {
    color: '#94a3b8',
  },
  sizeLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  sizeLabelActive: {
    color: COLORS.orange,
  },
  sizeKg: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.slate500,
  },
  sizeKgActive: {
    color: COLORS.slate900,
    fontWeight: '700',
  },
  optionsTwoCol: {
    flexDirection: 'row',
    gap: 12,
  },
  optionCol: {
    flex: 1,
    gap: 6,
  },
  segmentedGroup: {
    flexDirection: 'row',
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    padding: 3,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 46, // Touch target >= 44px
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnSlateActive: {
    backgroundColor: COLORS.slate900,
  },
  segmentBtnOrangeActive: {
    backgroundColor: COLORS.orange,
  },
  segmentBtnEmeraldActive: {
    backgroundColor: COLORS.emerald,
  },
  segmentText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  segmentTextActive: {
    color: COLORS.white,
    fontWeight: '800',
  },
  instructionInput: {
    fontFamily: FONT_FAMILY,
    minHeight: 80,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.slate900,
    textAlignVertical: 'top',
  },
  noticeCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    padding: 12,
    gap: 10,
  },
  noticeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.slate400,
    marginTop: 5,
  },
  noticeTextCol: {
    flex: 1,
    gap: 2,
  },
  noticeTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  noticeSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: COLORS.slate600,
    lineHeight: 16,
  },
  modalFooter: {
    paddingHorizontal: 22,
    paddingTop: 14,
    paddingBottom: 20,
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.slate200,
  },
  modalFooterKiosk: {
    paddingHorizontal: 30,
    paddingTop: 16,
    paddingBottom: 24,
  },
  unlockBtn: {
    minHeight: 58,
    borderRadius: 6,
    backgroundColor: COLORS.orange,
    borderWidth: 1,
    borderColor: COLORS.orangeHover,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: COLORS.orange,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 10,
    elevation: 4,
  },
  unlockBtnDisabled: {
    backgroundColor: '#94a3b8',
    borderColor: '#94a3b8',
    shadowOpacity: 0,
    elevation: 0,
    opacity: 0.85,
  },
  unlockingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  unlockBtnArrow: {
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '900',
    color: COLORS.white,
  },
  unlockBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '900',
    color: COLORS.white,
    letterSpacing: 0.3,
  },
  weightRateNoteBox: {
    marginTop: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  weightRateNoteText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
    lineHeight: 17,
  },

  // Balanced Portrait Kiosk Tablet Scale (clean light font bump for effortless reading)
  stationBadgeKiosk: {
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  livePulseDotKiosk: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  stationTextKiosk: {
    fontSize: 15,
  },
  boxBadgeKiosk: {
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  boxTextKiosk: {
    fontSize: 15,
  },
  modalTitleKiosk: {
    fontSize: 30,
  },
  modalSubKiosk: {
    fontSize: 17.5,
  },
  closeBtnKiosk: {
    width: 52,
    height: 52,
    borderRadius: 8,
  },
  closeBtnTextKiosk: {
    fontSize: 22,
  },
  sectionLabelKiosk: {
    fontSize: 15,
    letterSpacing: 0.6,
  },
  weighedTagKiosk: {
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  serviceStackKiosk: {
    gap: 14,
  },
  loadingServicesTextKiosk: {
    fontSize: 17,
  },
  serviceTileKiosk: {
    minHeight: 84,
    borderRadius: 10,
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  radioCircleKiosk: {
    width: 28,
    height: 28,
    borderRadius: 6,
  },
  tileNameKiosk: {
    fontSize: 20,
  },
  tileDescKiosk: {
    fontSize: 16,
    lineHeight: 22,
  },
  tileLimitKiosk: {
    fontSize: 15,
  },
  priceChipKiosk: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 6,
  },
  priceTextKiosk: {
    fontSize: 18,
  },
  weightRateNoteBoxKiosk: {
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  weightRateNoteTextKiosk: {
    fontSize: 16,
    lineHeight: 23,
  },
  sizeGridKiosk: {
    gap: 14,
  },
  sizeBtnKiosk: {
    minHeight: 74,
    borderRadius: 10,
  },
  sizeLabelKiosk: {
    fontSize: 20,
  },
  addonsListKiosk: {
    gap: 12,
  },
  addonTileKiosk: {
    borderRadius: 10,
    paddingHorizontal: 18,
    paddingVertical: 15,
  },
  addonTileNameKiosk: {
    fontSize: 18.5,
  },
  addonCategoryTextKiosk: {
    fontSize: 15,
  },
  addonQtyBtnKiosk: {
    width: 42,
    height: 42,
  },
  addonQtyBtnTextKiosk: {
    fontSize: 20,
  },
  addonQtyInputKiosk: {
    width: 44,
    height: 42,
    fontSize: 17,
  },
  addonEmptyTextKiosk: {
    fontSize: 16,
  },
  segmentBtnKiosk: {
    minHeight: 62,
    borderRadius: 8,
  },
  segmentTextKiosk: {
    fontSize: 19,
  },
  instructionInputKiosk: {
    minHeight: 108,
    borderRadius: 10,
    paddingHorizontal: 18,
    paddingVertical: 14,
    fontSize: 18,
    backgroundColor: COLORS.white,
  },
  noticeCardKiosk: {
    padding: 18,
    borderRadius: 10,
  },
  noticeTitleKiosk: {
    fontSize: 17.5,
  },
  noticeSubKiosk: {
    fontSize: 16,
    lineHeight: 23,
  },
  unlockBtnKiosk: {
    minHeight: 70,
    borderRadius: 10,
  },
  unlockBtnTextKiosk: {
    fontSize: 21,
  },
});
