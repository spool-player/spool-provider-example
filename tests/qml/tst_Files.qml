// SPDX-License-Identifier: 0BSD
pragma ComponentBehavior: Bound

import QtQuick
import QtTest
import "../../ui" as Provider

TestCase {
    id: testCase

    name: "OpenMoviesPicker"
    visible: true
    width: 640
    height: 480
    when: windowShown

    property var request
    readonly property Provider.Files picker: loader.item as Provider.Files

    ListModel {
        id: mockRows
    }

    QtObject {
        id: provider

        readonly property var arguments: ({
                                              itemId: "sintel",
                                              title: "Sintel",
                                              download: true
                                          })
        readonly property var rows: mockRows
        property bool closed: false
        property var choice: null

        function requestList(operation: string, args: var): var {
            testCase.compare(operation, "files")
            testCase.compare(args.itemId, "sintel")
            return new Promise((resolve, reject) => {
                testCase.request = {
                    resolve: resolve,
                    reject: reject
                }
            })
        }

        function complete(answer: var) {
            provider.choice = answer
            provider.close()
        }

        function close() {
            provider.closed = true
        }
    }

    Loader {
        id: loader

        anchors.fill: testCase
        focus: true
        onLoaded: testCase.picker.forceActiveFocus()
    }

    function populate() {
        mockRows.append({
                            record: {
                                id: "movie",
                                title: "Movie",
                                quality: "1080p",
                                kind: "Film",
                                size: 4096
                            }
                        })
        mockRows.append({
                            record: {
                                id: "trailer",
                                title: "Trailer",
                                quality: "720p",
                                kind: "Trailer",
                                size: null
                            }
                        })
        testCase.request.resolve({
                                     partial: true
                                 })
        tryCompare(testCase.picker, "loading", false)
    }

    function init() {
        failOnWarning(/.*/)
        provider.closed = false
        provider.choice = null
        testCase.request = null
        mockRows.clear()
        loader.setSource(Qt.resolvedUrl("../../ui/Files.qml"), {
                             provider: provider
                         })
        tryCompare(loader, "status", Loader.Ready)
        tryVerify(() => Boolean(testCase.request) && testCase.picker.activeFocus)
    }

    function cleanup() {
        loader.source = ""
    }

    function test_remoteSelectionAndPartialResults() {
        populate()
        compare(testCase.picker.partial, true)
        verify(testCase.picker.routeKey(Qt.Key_Down, "press", false))
        verify(testCase.picker.routeKey(Qt.Key_Down, "release", false))
        testCase.picker.activate()
        compare(provider.choice.variantId, "trailer")
        compare(provider.closed, true)
        verify(!testCase.picker.routeKey(Qt.Key_Down, "press", false))
    }

    function test_fileDetailDistinguishesExactAndUnknownSizes() {
        const known = testCase.picker.fileDetail({
                                                     kind: "Film",
                                                     quality: "1080p",
                                                     size: 4096
                                                 })
        compare(known, "Film · 1080p · 4 KiB")
        const unknown = testCase.picker.fileDetail({
                                                       kind: "Trailer",
                                                       quality: "",
                                                       size: null
                                                   })
        compare(unknown, "Trailer · Size unknown")
    }

    function test_untrustedErrorIsNotDisplayed() {
        testCase.request.reject("https://user:secret@example.invalid/")
        tryCompare(testCase.picker, "loading", false)
        compare(testCase.picker.error, "Couldn't read the file list.")
    }

    function test_keyboardCanReachCancelAndReturnToList() {
        populate()
        keyClick(Qt.Key_Up)
        keyClick(Qt.Key_Down)
        keyClick(Qt.Key_Return)
        compare(provider.choice.variantId, "movie")
    }

    function test_tabReachesCancel() {
        populate()
        keyClick(Qt.Key_Tab)
        keyClick(Qt.Key_Return)
        compare(provider.closed, true)
        compare(provider.choice, null)
    }

    function test_emptyAndFailedListsCanBeCancelled_data() {
        return [
                    {
                        tag: "empty",
                        error: ""
                    },
                    {
                        tag: "failed",
                        error: "network_error"
                    }
                ]
    }

    function test_emptyAndFailedListsCanBeCancelled(data) {
        if (data.error)
            testCase.request.reject(data.error)
        else
            testCase.request.resolve({
                                         partial: false
                                     })
        tryCompare(testCase.picker, "loading", false)
        compare(testCase.picker.error.length > 0, Boolean(data.error))
        testCase.picker.activate()
        compare(provider.closed, true)
        compare(provider.choice, null)
    }

    function test_pendingListDoesNotUpdateClosedPicker() {
        keyClick(Qt.Key_Escape)
        compare(provider.closed, true)
        testCase.request.resolve({
                                     partial: true
                                 })
        wait(0)
        compare(testCase.picker.loading, true)
        compare(testCase.picker.partial, false)
        compare(provider.choice, null)
    }
}
