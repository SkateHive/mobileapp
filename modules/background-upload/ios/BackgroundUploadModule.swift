import ExpoModulesCore
import UserNotifications
#if compiler(>=6.2)
import BackgroundTasks
#endif

// One BGContinuedProcessingTask per upload attempt (iOS 26+). Below iOS 26, or
// built with an SDK older than Xcode 26, every function is a no-op and the
// upload behaves as before. On expiration (time out or the user cancels from
// the system UI) the task just ends: iOS then suspends the app, the request
// dies, and the upload's existing foreground retry takes over.
public class BackgroundUploadModule: Module {
  // BGContinuedProcessingTask, typed Any so the class still loads below iOS 26.
  private var task: Any?
  private var taskId: String?
  private var pendingProgress: Int64 = 0

  public func definition() -> ModuleDefinition {
    Name("BackgroundUpload")

    Function("start") { (title: String, subtitle: String) in
      #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        DispatchQueue.main.async { self.start(title: title, subtitle: subtitle) }
      }
      #endif
    }

    Function("setProgress") { (percent: Double) in
      DispatchQueue.main.async { self.setProgress(Int64(max(0, min(100, percent)))) }
    }

    Function("finish") { (success: Bool) in
      DispatchQueue.main.async { self.finish(success: success) }
    }

    // Local notifications only: no remote push, so no aps-environment entitlement.
    // iOS shows the system prompt once; later calls just return the stored answer.
    AsyncFunction("requestNotificationPermission") { (promise: Promise) in
      // Below iOS 26 the upload stops in the background, so the notification
      // could never fire; asking would spend the one prompt iOS allows.
      guard #available(iOS 26.0, *) else {
        promise.resolve(false)
        return
      }
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
        promise.resolve(granted)
      }
    }

    // Shown right away. Without a notification-center delegate iOS does not
    // display it while the app is in the foreground.
    Function("notify") { (title: String, body: String) in
      guard #available(iOS 26.0, *) else { return }
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      content.sound = .default
      let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
      UNUserNotificationCenter.current().add(request)
    }
  }

  private func setProgress(_ value: Int64) {
    pendingProgress = value
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), let task = task as? BGContinuedProcessingTask {
      task.progress.completedUnitCount = value
    }
    #endif
  }

  private func finish(success: Bool) {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      if let task = task as? BGContinuedProcessingTask {
        task.setTaskCompleted(success: success)
      } else if let taskId {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskId)
      }
    }
    #endif
    // If the system launches a request anyway, its handler sees a different
    // (nil) taskId and completes it at once.
    task = nil
    taskId = nil
  }

  #if compiler(>=6.2)
  @available(iOS 26.0, *)
  private func start(title: String, subtitle: String) {
    finish(success: false) // a previous attempt that was never finished
    guard let bundleId = Bundle.main.bundleIdentifier else { return }
    // Matches "$(PRODUCT_BUNDLE_IDENTIFIER).upload.*" in BGTaskSchedulerPermittedIdentifiers.
    // Unique per attempt: registering the same identifier twice raises.
    let id = "\(bundleId).upload.\(UUID().uuidString)"
    taskId = id
    pendingProgress = 0

    let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: .main) { [weak self] bgTask in
      guard let self, let bgTask = bgTask as? BGContinuedProcessingTask else {
        bgTask.setTaskCompleted(success: false)
        return
      }
      guard self.taskId == id else {
        bgTask.setTaskCompleted(success: true) // the upload already ended
        return
      }
      bgTask.progress.totalUnitCount = 100
      bgTask.progress.completedUnitCount = self.pendingProgress
      bgTask.expirationHandler = { [weak self] in
        DispatchQueue.main.async {
          guard let self, self.taskId == id else { return }
          self.finish(success: false)
        }
      }
      self.task = bgTask
    }
    guard registered else {
      taskId = nil
      return
    }

    let request = BGContinuedProcessingTaskRequest(identifier: id, title: title, subtitle: subtitle)
    request.strategy = .fail // only useful if it starts now, while the user is watching
    do {
      try BGTaskScheduler.shared.submit(request)
    } catch {
      // Not permitted, or the system refused: the upload runs as before.
      taskId = nil
    }
  }
  #endif
}
