# React Native rules
-keep public class com.facebook.react.** { *; }
-keep class com.facebook.react.bridge.** { *; }
-keep class com.lockerui.** { *; }

# RS485 JNI SerialPort rules
-keep class android_serialport_api.** { *; }
-keepclassmembers class android_serialport_api.** { *; }
-keepclasseswithmembernames class * {
    native <methods>;
}

# Google ML Kit Face Detection rules
-keep class com.google.mlkit.** { *; }
-keepclassmembers class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_face.** { *; }
-keep class com.google.android.gms.vision.face.** { *; }
-dontwarn com.google.mlkit.**

# TensorFlow Lite (MobileFaceNet) rules
-keep class org.tensorflow.lite.** { *; }
-keepclassmembers class org.tensorflow.lite.** { *; }
-keepnames class org.tensorflow.lite.**
-dontwarn org.tensorflow.lite.**

# USB UVC Camera (UVCAndroid + libuvccamera) rules
-keep class com.herohan.uvcapp.** { *; }
-keepclassmembers class com.herohan.uvcapp.** { *; }
-keep class com.serenegiant.** { *; }
-keepclassmembers class com.serenegiant.** { *; }
-dontwarn com.herohan.uvcapp.**
-dontwarn com.serenegiant.**
