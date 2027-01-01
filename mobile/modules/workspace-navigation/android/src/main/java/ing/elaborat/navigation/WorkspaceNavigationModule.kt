package ing.elaborat.navigation

import android.view.View
import android.view.ViewTreeObserver
import androidx.core.content.ContextCompat
import androidx.core.util.Consumer
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.window.java.layout.WindowInfoTrackerCallbackAdapter
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WorkspaceNavigationModule : Module() {
  private var immersive = false
  private var root: View? = null
  private var tracker: WindowInfoTrackerCallbackAdapter? = null
  private var divisions: List<Map<String, Any>> = emptyList()
  private var previous: Map<String, Any>? = null
  private val layout = ViewTreeObserver.OnGlobalLayoutListener { reportGeometry() }
  private val foldListener = Consumer<WindowLayoutInfo> { info ->
    val density = root?.resources?.displayMetrics?.density ?: 1f
    divisions = info.displayFeatures.filterIsInstance<FoldingFeature>().filter { it.isSeparating }.map {
      mapOf("kind" to "division", "x" to it.bounds.left / density, "y" to it.bounds.top / density,
        "width" to it.bounds.width() / density, "height" to it.bounds.height() / density)
    }
    reportGeometry()
  }
  private fun reportGeometry() {
    val view = root ?: return
    val raw = view.rootWindowInsets ?: return
    val insets = WindowInsetsCompat.toWindowInsetsCompat(raw, view)
    val density = view.resources.displayMetrics.density
    val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val edges = mapOf("top" to safe.top / density, "bottom" to safe.bottom / density,
      "left" to safe.left / density, "right" to safe.right / density)
    val cameras = insets.displayCutout?.boundingRects?.map {
      mapOf("kind" to "occlusion", "x" to it.left / density, "y" to it.top / density,
        "width" to it.width() / density, "height" to it.height() / density)
    } ?: emptyList()
    val values = edges + mapOf("safe" to edges, "width" to view.width / density, "height" to view.height / density, "regions" to cameras + divisions)
    if (values == previous) return
    previous = values
    sendEvent("onGeometry", values)
  }
  private fun stopGeometry() {
    root?.viewTreeObserver?.removeOnGlobalLayoutListener(layout)
    tracker?.removeWindowLayoutInfoListener(foldListener)
    tracker = null; root = null; previous = null
  }
  private fun observeGeometry() {
    val activity = appContext.currentActivity ?: return
    activity.runOnUiThread {
      if (root !== activity.window.decorView) {
        stopGeometry()
        root = activity.window.decorView
        root?.viewTreeObserver?.addOnGlobalLayoutListener(layout)
        tracker = WindowInfoTrackerCallbackAdapter(WindowInfoTracker.getOrCreate(activity))
        tracker?.addWindowLayoutInfoListener(activity, ContextCompat.getMainExecutor(activity), foldListener)
      }
      previous = null
      reportGeometry()
    }
  }
  private fun updateBars() {
    val activity = appContext.currentActivity ?: return
    activity.runOnUiThread {
      val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if (immersive) controller.hide(WindowInsetsCompat.Type.systemBars())
      else controller.show(WindowInsetsCompat.Type.systemBars())
      reportGeometry()
    }
  }
  override fun definition() = ModuleDefinition {
    Name("WorkspaceNavigation")
    Events("onGeometry")
    AsyncFunction("observeGeometry") { observeGeometry() }
    AsyncFunction("setImmersive") { value: Boolean -> immersive = value; updateBars() }
    OnActivityEntersForeground { updateBars(); observeGeometry() }
    OnActivityEntersBackground { appContext.currentActivity?.runOnUiThread { stopGeometry() } }
    OnDestroy {
      immersive = false
      updateBars()
      appContext.currentActivity?.runOnUiThread { stopGeometry() }
    }
  }
}
