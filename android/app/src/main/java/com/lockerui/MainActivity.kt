package com.lockerui

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.view.View

class MainActivity : ReactActivity() {

  override fun getMainComponentName(): String = "LockerUI"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Hide navigation bar and status bar for Kiosk Fullscreen Mode
    hideSystemUI()
    enableKioskLockTaskIfPermitted()
  }

  override fun onResume() {
    super.onResume()
    enableKioskLockTaskIfPermitted()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      hideSystemUI()
    }
  }

  // Enters Android Lock Task Mode (pinning the tablet to this kiosk app)
  // whenever the app is provisioned as Device Owner or permitted in lock task packages.
  private fun enableKioskLockTaskIfPermitted() {
    try {
      val dpm = getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager ?: return
      val pkg = packageName
      val permitted = dpm.isDeviceOwnerApp(pkg) || dpm.isLockTaskPermitted(pkg)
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
      // Ignore on non-provisioned / dev tablets where lock task is unavailable
    }
  }

  private fun hideSystemUI() {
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
