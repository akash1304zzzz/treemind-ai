# ProGuard / R8 rules for TreeMind AI release builds

# Preserve Capacitor Bridge and Plugin classes
-keep public class * extends com.getcapacitor.Plugin
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod public *;
}
-keep class com.getcapacitor.** { *; }

# Preserve SendIntent plugin
-keep class com.mindlib.** { *; }
-keep class * implements com.getcapacitor.Plugin { *; }

# Preserve Google Play Billing Library
-keep class com.android.billingclient.** { *; }
-keep class com.android.vending.billing.** { *; }

# Preserve Google Play Integrity API
-keep class com.google.android.play.core.integrity.** { *; }
-keep class com.google.android.gms.tasks.** { *; }

# Keep stack trace line numbers for crash diagnostics
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
