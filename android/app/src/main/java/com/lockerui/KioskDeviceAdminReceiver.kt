package com.lockerui

import android.app.admin.DeviceAdminReceiver
import android.content.ComponentName
import android.content.Context

// Official Android DeviceAdminReceiver for Kiosk Lock Task Mode.
// Provision once via USB during tablet setup:
//   adb shell dpm set-device-owner com.lockerui/.KioskDeviceAdminReceiver
class KioskDeviceAdminReceiver : DeviceAdminReceiver() {
  companion object {
    @JvmStatic
    fun getComponentName(context: Context): ComponentName {
      return ComponentName(context.applicationContext, KioskDeviceAdminReceiver::class.java)
    }
  }
}
