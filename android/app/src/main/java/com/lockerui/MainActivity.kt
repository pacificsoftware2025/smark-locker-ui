package com.lockerui

import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  companion object {
    const val PREFS_NAME = "SmartLockerPrefs"
    const val KEY_SCREEN_BRIGHTNESS = "kioskScreenBrightness"
  }

  // Temporarily pauses Lock Task / immersive lock while a technician opens
  // Android WiFi/Flight/Display settings or exits to the tablet home screen.
  @Volatile
  private var kioskLockSuspended = false

  override fun getMainComponentName(): String = "LockerUI"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    applySavedBrightness()
    setupImmersiveRehideListener()
    hideSystemUI()
    enableKioskLockTaskIfPermitted()
  }

  override fun onResume() {
    super.onResume()
    // Re-engage kiosk lock automatically whenever returning to the kiosk app
    kioskLockSuspended = false
    applySavedBrightness()
    hideSystemUI()
    enableKioskLockTaskIfPermitted()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && !kioskLockSuspended) {
      hideSystemUI()
    }
  }

  // Block hardware/gesture Back button so customers cannot exit the kiosk app
  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    // Intentionally blocked in kiosk mode; technicians exit via Admin Settings -> System -> Exit.
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_APP_SWITCH) {
      return true
    }
    return super.onKeyDown(keyCode, event)
  }

  fun applySavedBrightness() {
    try {
      val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val savedPercent = prefs.getInt(KEY_SCREEN_BRIGHTNESS, -1)
      applyWindowBrightnessPercent(savedPercent)
    } catch (_: Exception) {
      // Ignore preference read errors
    }
  }

  fun applyWindowBrightnessPercent(percent: Int) {
    val lp = window.attributes
    if (percent < 0) {
      lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
    } else {
      val clamped = percent.coerceIn(5, 100)
      lp.screenBrightness = clamped / 100.0f
    }
    window.attributes = lp
  }

  // Temporarily releases Lock Task Mode & re-enables status/nav bars so an authenticated
  // technician can open WiFi/Flight/Display Settings or return to the tablet Home screen.
  fun suspendKioskLockForAdmin() {
    kioskLockSuspended = true
    try {
      val dpm = getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
      val admin = KioskDeviceAdminReceiver.getComponentName(this)
      if (dpm != null && dpm.isDeviceOwnerApp(packageName)) {
        try {
          dpm.setStatusBarDisabled(admin, false)
        } catch (_: Exception) {
        }
      }
    } catch (_: Exception) {
    }

    try {
      val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val isLocked = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && am != null) {
        am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
      } else {
        false
      }
      if (isLocked) {
        stopLockTask()
      }
    } catch (_: Exception) {
    }

    showSystemUI()
  }

  // Enters strict Android Lock Task Mode whenever this app is Device Owner
  // or permitted in lock task packages. Disables status bar, notifications,
  // Home, Back, and Task Manager completely on Android 9+.
  private fun enableKioskLockTaskIfPermitted() {
    if (kioskLockSuspended) return
    try {
      val dpm = getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager ?: return
      val pkg = packageName
      val isDeviceOwner = dpm.isDeviceOwnerApp(pkg)

      if (isDeviceOwner) {
        val admin = KioskDeviceAdminReceiver.getComponentName(this)
        try {
          dpm.setLockTaskPackages(admin, arrayOf(pkg))
        } catch (_: Exception) {
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
          try {
            dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE)
          } catch (_: Exception) {
          }
        }
        try {
          dpm.setStatusBarDisabled(admin, true)
        } catch (_: Exception) {
        }
      }

      val permitted = isDeviceOwner || dpm.isLockTaskPermitted(pkg)
      if (!permitted) return

      val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val alreadyLocked = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && am != null) {
        am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
      } else {
        false
      }

      if (!alreadyLocked) {
        startLockTask()
      }
    } catch (_: Exception) {
      // Ignore on non-provisioned / dev tablets where Lock Task Mode is not enabled
    }
  }

  @Suppress("DEPRECATION")
  private fun setupImmersiveRehideListener() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      window.decorView.setOnSystemUiVisibilityChangeListener { visibility ->
        if (!kioskLockSuspended && (visibility and View.SYSTEM_UI_FLAG_FULLSCREEN) == 0) {
          hideSystemUI()
        }
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun hideSystemUI() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      // Keep default decorFitsSystemWindows = true so android:windowSoftInputMode="adjustResize"
      // still shrinks the React Native viewport when the soft keyboard opens, while
      // WindowInsetsController hides status & navigation bars cleanly in immersive kiosk mode.
      val controller = window.insetsController
      if (controller != null) {
        controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
        controller.systemBarsBehavior =
            WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      }
    } else {
      window.decorView.systemUiVisibility = (
          View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
              or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
              or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
              or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
              or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
              or View.SYSTEM_UI_FLAG_FULLSCREEN
          )
    }
  }

  @Suppress("DEPRECATION")
  private fun showSystemUI() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val controller = window.insetsController
      if (controller != null) {
        controller.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
      }
    } else {
      window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
    }
  }
}
