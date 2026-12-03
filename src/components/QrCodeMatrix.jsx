import React, { useMemo } from 'react';
import { View, StyleSheet } from 'react-native';
import qrcode from 'qrcode-generator';
import { COLORS } from '../theme';

// ==============================================================================
// REACT NATIVE COMPONENT: QrCodeMatrix
// Generates a scannable QR code locally using pure JS (no external QR image API)
// and renders it as crisp React Native <View> cells for both Android APK & Web.
//
// In Vanilla JS:
//   Creates an N x N grid of <div> squares colored dark or white.
// ==============================================================================
export function QrCodeMatrix(props) {
  const value = String(props.value || '');
  const size = Number(props.size || 210);

  const matrix = useMemo(function () {
    if (!value) {
      return [];
    }
    try {
      const qr = qrcode(0, 'M');
      qr.addData(value);
      qr.make();
      const count = qr.getModuleCount();
      const rows = [];
      for (let r = 0; r < count; r += 1) {
        const cols = [];
        for (let c = 0; c < count; c += 1) {
          cols.push(qr.isDark(r, c));
        }
        rows.push(cols);
      }
      return rows;
    } catch (err) {
      console.error('[QrCodeMatrix] Failed to build QR matrix:', err);
      return [];
    }
  }, [value]);

  if (matrix.length === 0) {
    return null;
  }

  const moduleCount = matrix.length;
  const cellSize = Math.max(3, Math.floor(size / moduleCount));
  const actualSize = cellSize * moduleCount;

  return (
    <View style={styles.frame}>
      <View style={[styles.grid, { width: actualSize, height: actualSize }]}>
        {matrix.map(function (row, rowIndex) {
          return (
            <View key={rowIndex} style={styles.row}>
              {row.map(function (isDark, colIndex) {
                return (
                  <View
                    key={colIndex}
                    style={{
                      width: cellSize,
                      height: cellSize,
                      backgroundColor: isDark ? COLORS.slate900 : COLORS.white,
                    }}
                  />
                );
              })}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    padding: 14,
    backgroundColor: COLORS.white,
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grid: {
    flexDirection: 'column',
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
  },
});
