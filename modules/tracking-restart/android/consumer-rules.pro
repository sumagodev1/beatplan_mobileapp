# RestartReceiver reaches these by name (see ExpoLocationBridge in RestartReceiver.kt).
-keep class expo.modules.location.AppForegroundedSingleton { *; }
-keep class expo.modules.taskmanager.TaskService { public <init>(android.content.Context); }
-keepnames class expo.modules.location.services.LocationTaskService
