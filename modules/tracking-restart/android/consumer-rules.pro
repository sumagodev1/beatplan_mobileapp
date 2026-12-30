# RestartReceiver reaches these by name (see ExpoLocationBridge in RestartReceiver.kt).
-keep class expo.modules.location.AppForegroundedSingleton { *; }
-keep class expo.modules.taskmanager.TaskService { public <init>(android.content.Context); *** mTasksAndEventsRepository; }
-keep class expo.modules.taskmanager.repository.TasksAndEventsRepository { *** getTasks(java.lang.String); }
-keep class expo.modules.taskmanager.Task { *** getConsumer(); *** getOptions(); }
-keep class expo.modules.location.taskConsumers.LocationTaskConsumer { void setOptions(java.util.Map); }
-keepnames class expo.modules.location.services.LocationTaskService
