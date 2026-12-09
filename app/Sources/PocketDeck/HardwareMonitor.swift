import Foundation
import IOKit

/// Tracks whether a Stream Deck+ (USB 0x0FD9:0x0084) is plugged in, via IOKit matching notifications.
@MainActor
final class HardwareMonitor {
    var onChange: (() -> Void)?

    var connected: Bool { deviceCount > 0 }

    private var deviceCount = 0
    private var started = false
    private var port: IONotificationPortRef?
    private var matchedIterator: io_iterator_t = 0
    private var terminatedIterator: io_iterator_t = 0

    func start() {
        guard port == nil, let port = IONotificationPortCreate(kIOMainPortDefault) else { return }
        self.port = port
        CFRunLoopAddSource(CFRunLoopGetMain(), IONotificationPortGetRunLoopSource(port).takeUnretainedValue(), .defaultMode)

        let refcon = Unmanaged.passUnretained(self).toOpaque()
        // Each call consumes its matching dictionary, so build one per notification.
        var status = IOServiceAddMatchingNotification(port, kIOFirstMatchNotification, Self.matching(), deviceMatched, refcon, &matchedIterator)
        if status != KERN_SUCCESS { Log.write("USB match notification failed: \(status)") }
        status = IOServiceAddMatchingNotification(port, kIOTerminatedNotification, Self.matching(), deviceTerminated, refcon, &terminatedIterator)
        if status != KERN_SUCCESS { Log.write("USB termination notification failed: \(status)") }

        // Draining arms the notifications; the first pass counts devices already plugged in.
        drain(matchedIterator, delta: 1)
        drain(terminatedIterator, delta: -1)
        started = true
    }

    /// Stops watching (remote role); `connected` reads false until the next start.
    func stop() {
        guard let port else { return }
        started = false
        for iterator in [matchedIterator, terminatedIterator] where iterator != 0 {
            IOObjectRelease(iterator)
        }
        matchedIterator = 0
        terminatedIterator = 0
        CFRunLoopRemoveSource(CFRunLoopGetMain(), IONotificationPortGetRunLoopSource(port).takeUnretainedValue(), .defaultMode)
        IONotificationPortDestroy(port)
        self.port = nil
        deviceCount = 0
    }

    fileprivate func drain(_ iterator: io_iterator_t, delta: Int) {
        let before = connected
        while case let service = IOIteratorNext(iterator), service != 0 {
            IOObjectRelease(service)
            deviceCount = max(0, deviceCount + delta)
        }
        if started, connected != before { onChange?() }
    }

    private static func matching() -> CFDictionary {
        let dictionary = IOServiceMatching("IOUSBHostDevice") as NSMutableDictionary
        dictionary["idVendor"] = 0x0FD9
        dictionary["idProduct"] = 0x0084
        return dictionary
    }
}

private func deviceMatched(_ refcon: UnsafeMutableRawPointer?, _ iterator: io_iterator_t) {
    guard let refcon else { return }
    let monitor = Unmanaged<HardwareMonitor>.fromOpaque(refcon).takeUnretainedValue()
    MainActor.assumeIsolated { monitor.drain(iterator, delta: 1) }
}

private func deviceTerminated(_ refcon: UnsafeMutableRawPointer?, _ iterator: io_iterator_t) {
    guard let refcon else { return }
    let monitor = Unmanaged<HardwareMonitor>.fromOpaque(refcon).takeUnretainedValue()
    MainActor.assumeIsolated { monitor.drain(iterator, delta: -1) }
}
