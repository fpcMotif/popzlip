import ApplicationServices
import CoreGraphics
import Foundation

let args = CommandLine.arguments
let src = CGEventSource(stateID: .hidSystemState)

func post(_ type: CGEventType, _ x: Double, _ y: Double, clicks: Int64 = 1) {
    let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)!
    e.setIntegerValueField(.mouseEventClickState, value: clicks)
    e.post(tap: .cghidEventTap)
}

func pause(_ ms: Double) { usleep(useconds_t(ms * 1000)) }

func num(_ i: Int) -> Double { Double(args[i])! }

func attr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, name as CFString, &value) == .success ? value : nil
}

func frontApp() -> AXUIElement? {
    guard let app = NSWorkspaceFrontmostPid() else { return nil }
    return AXUIElementCreateApplication(app)
}

func NSWorkspaceFrontmostPid() -> pid_t? {
    let system = AXUIElementCreateSystemWide()
    guard let app = attr(system, kAXFocusedApplicationAttribute) else { return nil }
    var pid: pid_t = 0
    AXUIElementGetPid(app as! AXUIElement, &pid)
    return pid
}

func findText(_ el: AXUIElement, depth: Int) -> AXUIElement? {
    if let role = attr(el, kAXRoleAttribute) as? String, role == "AXTextArea" || role == "AXWebArea" { return el }
    if depth == 0 { return nil }
    for child in (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
        if let found = findText(child, depth: depth - 1) { return found }
    }
    return nil
}

func frame(_ el: AXUIElement) -> CGRect {
    var origin = CGPoint.zero
    var size = CGSize.zero
    if let p = attr(el, kAXPositionAttribute) { AXValueGetValue(p as! AXValue, .cgPoint, &origin) }
    if let s = attr(el, kAXSizeAttribute) { AXValueGetValue(s as! AXValue, .cgSize, &size) }
    return CGRect(origin: origin, size: size)
}

switch args[1] {
case "drag":
    let (x1, y1, x2, y2) = (num(2), num(3), num(4), num(5))
    post(.mouseMoved, x1, y1)
    pause(30)
    post(.leftMouseDown, x1, y1)
    pause(15)
    for i in 1...12 {
        let t = Double(i) / 12
        post(.leftMouseDragged, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)
        pause(8)
    }
    post(.leftMouseUp, x2, y2)
case "dclick":
    let (x, y) = (num(2), num(3))
    post(.mouseMoved, x, y)
    pause(30)
    for clicks in Int64(1)...2 {
        post(.leftMouseDown, x, y, clicks: clicks)
        pause(20)
        post(.leftMouseUp, x, y, clicks: clicks)
        pause(60)
    }
case "escape":
    for down in [true, false] {
        CGEvent(keyboardEventSource: src, virtualKey: 0x35, keyDown: down)!.post(tap: .cghidEventTap)
        pause(10)
    }
case "trusted":
    print(AXIsProcessTrusted())
case "textframe":
    guard let app = frontApp(), let window = attr(app, kAXFocusedWindowAttribute),
        let text = findText(window as! AXUIElement, depth: 12)
    else {
        print("none")
        exit(1)
    }
    let f = frame(text).intersection(frame(window as! AXUIElement))
    print(Int(f.minX), Int(f.minY), Int(f.width), Int(f.height))
case "sellen":
    guard let app = frontApp(), let focused = attr(app, kAXFocusedUIElementAttribute),
        let selected = attr(focused as! AXUIElement, kAXSelectedTextAttribute) as? String
    else {
        print(0)
        exit(0)
    }
    print((selected as NSString).length)
default:
    print("usage: gesture drag x1 y1 x2 y2 | dclick x y | escape | textframe | sellen")
    exit(2)
}
