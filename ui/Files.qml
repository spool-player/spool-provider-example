// SPDX-License-Identifier: 0BSD
pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Layouts
import Spool

FocusScope {
    id: root

    required property var provider
    readonly property bool saving: root.provider.arguments.download === true
    property bool loading: true
    property bool partial: false
    property string error: ""

    function sizeLabel(bytes: var): string {
        if (!Number.isSafeInteger(bytes) || bytes <= 0)
            return qsTr("Size unknown")
        const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"]
        let value = bytes
        let unit = 0
        while (value >= 1024 && unit < units.length - 1) {
            value /= 1024
            unit += 1
        }
        return qsTr("%1 %2").arg(value.toLocaleString(Qt.locale(), "f", unit > 1 ? 1 : 0)).arg(units[unit])
    }

    function errorMessage(code: string): string {
        if (code === "network_error" || code === "operation_timeout")
            return qsTr("Couldn't reach Blender's download server.")
        if (code === "http_404")
            return qsTr("This file list is no longer available.")
        return qsTr("Couldn't read the file list.")
    }

    function fileDetail(record: var): string {
        const parts = [record.kind, record.quality, sizeLabel(record.size)]
        return parts.filter(part => part).join(" · ")
    }

    function choose(variantId: string) {
        if (list.enabled && !root.provider.closed)
            root.provider.complete({
                                       variantId: variantId
                                   })
    }

    function activate() {
        if (!root.activeFocus || root.provider.closed)
            return
        const choice = list.currentItem as MenuRow
        if (list.activeFocus && choice)
            choice.activated()
        else if (cancelButton.activeFocus)
            root.provider.close()
    }

    function routeKey(key: int, phase: string, repeat: bool): bool {
        if (!root.activeFocus || root.provider.closed || (key !== Qt.Key_Up && key !== Qt.Key_Down))
            return false
        if (phase === "press" && list.enabled) {
            const down = key === Qt.Key_Down
            if (list.activeFocus) {
                const next = list.currentIndex + (down ? 1 : -1)
                if (next >= 0 && next < list.count) {
                    list.currentIndex = next
                    list.positionViewAtIndex(next, ListView.Contain)
                } else if (!repeat) {
                    InputKeys.focus(cancelButton)
                }
            } else if (!repeat) {
                list.currentIndex = down ? 0 : list.count - 1
                list.positionViewAtIndex(list.currentIndex, ListView.Contain)
                InputKeys.focus(list)
            }
        }
        return true
    }

    Keys.onPressed: event => {
        if (InputKeys.isAccept(event.key)) {
            if (!event.isAutoRepeat)
                root.activate()
            event.accepted = true
        } else if (InputKeys.isBack(event.key)) {
            if (!event.isAutoRepeat && !root.provider.closed)
                root.provider.close()
            event.accepted = true
        } else {
            event.accepted = root.routeKey(event.key, "press", event.isAutoRepeat)
        }
    }

    Component.onCompleted: {
        root.provider.requestList("files", {
                                      itemId: root.provider.arguments.itemId
                                  }).then(result => {
                                      if (root.provider.closed)
                                          return
                                      root.loading = false
                                      root.partial = result.partial === true
                                      if (list.enabled) {
                                          list.currentIndex = 0
                                          if (root.activeFocus)
                                              InputKeys.focus(list)
                                      }
                                  }, code => {
                                      if (root.provider.closed)
                                          return
                                      root.loading = false
                                      root.error = root.errorMessage(code)
                                  })
    }

    ColumnLayout {
        anchors.fill: root
        anchors.margins: Metrics.pageMarginPx
        spacing: Metrics.scaled(12)

        AppText {
            Layout.fillWidth: true
            text: String(root.provider.arguments.title || "")
            font.pixelSize: Metrics.titleSizePx
            font.bold: true
            elide: Text.ElideRight
        }

        SecondaryText {
            Layout.fillWidth: true
            wrapMode: Text.WordWrap
            text: {
                if (root.error)
                    return root.error
                if (root.loading)
                    return qsTr("Reading the file list…")
                if (!list.count)
                    return qsTr("No playable files are available.")
                return root.saving ? qsTr("Choose a file to download.") : qsTr("Choose a file to play.")
            }
        }

        SecondaryText {
            Layout.fillWidth: true
            visible: root.partial
            wrapMode: Text.WordWrap
            text: qsTr("Some files couldn't be listed.")
        }

        ListView {
            id: list

            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            enabled: !root.provider.closed && !root.loading && !root.error && list.count > 0
            activeFocusOnTab: enabled
            keyNavigationEnabled: false
            KeyNavigation.tab: cancelButton
            KeyNavigation.backtab: cancelButton
            model: root.provider.rows
            delegate: MenuRow {
                id: choice

                required property var record
                required property int index
                width: list.width
                label: choice.record.title
                detail: root.fileDetail(choice.record)
                iconName: root.saving ? "download" : choice.record.kind === "Trailer" ? "movie" : "play_arrow"
                highlighted: choice.ListView.isCurrentItem && list.activeFocus
                Accessible.role: Accessible.ListItem
                Accessible.name: choice.label
                Accessible.description: choice.detail
                Accessible.onPressAction: root.choose(choice.record.id)
                onHovered: list.currentIndex = choice.index
                onActivated: root.choose(choice.record.id)
            }
        }

        ActionButton {
            id: cancelButton

            Layout.alignment: Qt.AlignRight
            enabled: !root.provider.closed
            KeyNavigation.tab: list.enabled ? list : null
            KeyNavigation.backtab: list.enabled ? list : null
            focus: true
            text: qsTr("Cancel")
            kind: "flat"
            onClicked: root.provider.close()
        }
    }
}
