import QtQuick
import qs.Common
import qs.Services
import qs.Modules.Plugins

PluginComponent {
    id: root

    ccWidgetIcon: "monitor"
    ccWidgetPrimaryText: "Display Off"
    ccWidgetSecondaryText: "Sleep screen"
    ccWidgetIsActive: false
    ccWidgetIsToggle: false

    Timer {
        id: powerOffTimer
        interval: 350
        repeat: false
        onTriggered: CompositorService.powerOffMonitors()
    }

    onCcWidgetToggled: {
        PopoutService.closeControlCenter();
        powerOffTimer.restart();
    }
}
