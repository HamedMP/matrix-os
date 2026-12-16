// Live Control helper for macOS (spec 2798). Electron main starts this once per
// session and talks to it over stdin/stdout, one JSON object per line.
//
// It reads the controls of ONE app's front window through the Accessibility API
// and acts on them. It never reads what a text field contains, never lists or
// types into secure fields, and refuses a short list of system and password
// apps. It has no network access and writes no files.
//
// Requests:  {"id":1,"op":"status"}
//            {"id":2,"op":"apps"}
//            {"id":3,"op":"observe","pid":123}
//            {"id":4,"op":"act","pid":123,"reading":"r7","action":"click","element":4}
// Replies:   {"id":1,"ok":true,...} or {"id":1,"ok":false,"error":"stale"}

import AppKit
import ApplicationServices
import Foundation

let maxElements = 120
let maxVisited = 4000
let maxDepth = 40
let observeBudget: TimeInterval = 0.6
let maxText = 1000

/// Apps this helper will not read or act on, whatever it is asked.
let refusedBundles: Set<String> = [
  "com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.SecurityAgent", "com.apple.loginwindow",
  "com.apple.Passwords", "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop",
  "com.lastpass.LastPass", "com.dashlane.dashlanephonefinal", "org.keepassxc.keepassxc",
]
let interactiveRoles: Set<String> = [
  "AXButton", "AXTextField", "AXTextArea", "AXSearchField", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton",
  "AXLink", "AXComboBox", "AXSlider", "AXDisclosureTriangle", "AXTab", "AXSwitch", "AXCell",
]
let roleNames: [String: String] = [
  "AXButton": "button", "AXTextField": "textbox", "AXTextArea": "textbox", "AXSearchField": "searchbox", "AXCheckBox": "checkbox",
  "AXRadioButton": "radio", "AXPopUpButton": "combobox", "AXMenuButton": "button", "AXLink": "link", "AXComboBox": "combobox",
  "AXSlider": "slider", "AXDisclosureTriangle": "button", "AXTab": "tab", "AXSwitch": "switch", "AXCell": "cell",
]

struct Observed {
  let element: AXUIElement
  let role: String
  let name: String
  let frame: CGRect
}
/// The latest reading per app. A command must name the reading it was planned on.
var readings: [pid_t: (id: String, elements: [Observed])] = [:]
var readingCounter = 0

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func text(_ element: AXUIElement, _ name: String) -> String {
  guard let value = attribute(element, name) as? String else { return "" }
  return String(value.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces).prefix(120))
}
func frame(of element: AXUIElement) -> CGRect? {
  guard let positionValue = attribute(element, kAXPositionAttribute), let sizeValue = attribute(element, kAXSizeAttribute) else { return nil }
  var point = CGPoint.zero
  var size = CGSize.zero
  guard CFGetTypeID(positionValue) == AXValueGetTypeID(), CFGetTypeID(sizeValue) == AXValueGetTypeID() else { return nil }
  AXValueGetValue(positionValue as! AXValue, .cgPoint, &point)
  AXValueGetValue(sizeValue as! AXValue, .cgSize, &size)
  guard size.width > 1, size.height > 1 else { return nil }
  return CGRect(origin: point, size: size)
}
func isSecure(_ element: AXUIElement) -> Bool {
  let role = text(element, kAXRoleAttribute)
  let subrole = text(element, kAXSubroleAttribute)
  return role == "AXSecureTextField" || subrole == "AXSecureTextField"
}
/// A control's label. Never the contents of a text field.
func label(_ element: AXUIElement, role: String) -> String {
  for name in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXHelpAttribute] {
    let value = text(element, name)
    if !value.isEmpty { return value }
  }
  if let titleElement = attribute(element, kAXTitleUIElementAttribute), CFGetTypeID(titleElement) == AXUIElementGetTypeID() {
    let value = text(titleElement as! AXUIElement, kAXValueAttribute)
    if !value.isEmpty { return value }
  }
  // Links and cells are named by their text; fields are not.
  if role == "AXLink" || role == "AXCell" {
    for child in (attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []).prefix(6) where text(child, kAXRoleAttribute) == "AXStaticText" {
      let value = text(child, kAXValueAttribute)
      if !value.isEmpty { return value }
    }
  }
  return ""
}
func state(_ element: AXUIElement, role: String) -> String {
  var parts: [String] = []
  if ["AXCheckBox", "AXRadioButton", "AXSwitch"].contains(role), let value = attribute(element, kAXValueAttribute) as? NSNumber {
    parts.append(value.intValue == 1 ? "checked" : "unchecked")
  }
  if let enabled = attribute(element, kAXEnabledAttribute) as? Bool, !enabled { parts.append("disabled") }
  return parts.joined(separator: " ")
}

func refusal(for pid: pid_t) -> String? {
  guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return "no_app" }
  if pid == ProcessInfo.processInfo.processIdentifier || pid == getppid() { return "refused_app" }
  if let bundle = app.bundleIdentifier, refusedBundles.contains(bundle) { return "refused_app" }
  return nil
}

func observe(pid: pid_t) -> [String: Any] {
  if let reason = refusal(for: pid) { return ["ok": false, "error": reason] }
  guard AXIsProcessTrusted() else { return ["ok": false, "error": "needs_accessibility"] }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.5)
  guard let window = (attribute(app, kAXFocusedWindowAttribute) ?? attribute(app, kAXMainWindowAttribute)), CFGetTypeID(window) == AXUIElementGetTypeID() else {
    return ["ok": false, "error": "no_window"]
  }
  let root = window as! AXUIElement
  let deadline = Date().addingTimeInterval(observeBudget)
  var found: [Observed] = []
  var queue: [(AXUIElement, Int)] = [(root, 0)]
  var visited = 0
  var sawSecure = false
  while !queue.isEmpty, found.count < maxElements, visited < maxVisited, Date() < deadline {
    let (element, depth) = queue.removeFirst()
    visited += 1
    if isSecure(element) { sawSecure = true; continue }
    let role = text(element, kAXRoleAttribute)
    if interactiveRoles.contains(role), let box = frame(of: element) {
      found.append(Observed(element: element, role: role, name: label(element, role: role), frame: box))
    }
    if depth < maxDepth, let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
      for child in children.prefix(400) { queue.append((child, depth + 1)) }
    }
  }
  readingCounter += 1
  let id = "r\(readingCounter)"
  readings[pid] = (id, found)
  let windowFrame = frame(of: root) ?? .zero
  return [
    "ok": true, "reading": id, "title": text(root, kAXTitleAttribute),
    "app": NSRunningApplication(processIdentifier: pid)?.localizedName ?? "",
    "window": [windowFrame.origin.x, windowFrame.origin.y, windowFrame.width, windowFrame.height],
    // The owner must type credentials themselves; the client pauses while one is on screen.
    "secureFieldVisible": sawSecure,
    "elements": found.enumerated().map { index, item -> [String: Any] in
      var entry: [String: Any] = ["index": index, "role": roleNames[item.role] ?? "control", "name": item.name,
        "frame": [item.frame.origin.x, item.frame.origin.y, item.frame.width, item.frame.height]]
      let value = state(item.element, role: item.role)
      if !value.isEmpty { entry["state"] = value }
      return entry
    },
  ]
}

let keyCodes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
  "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38,
  "k": 40, "n": 45, "m": 46,
  "enter": 36, "tab": 48, "space": 49, "backspace": 51, "escape": 53, "delete": 117, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
  "arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
]
/// Chords that leave the target app or end it. Never posted.
let refusedChords: Set<String> = ["meta+q", "meta+tab", "meta+space", "meta+h", "meta+m", "ctrl+meta+q", "alt+meta+escape", "meta+w"]
let source = CGEventSource(stateID: .privateState)

func post(_ event: CGEvent?, to pid: pid_t) { event?.postToPid(pid) }

func pressKey(_ key: String, modifiers: [String], pid: pid_t) -> String? {
  let chord = (modifiers.sorted() + [key]).joined(separator: "+")
  if refusedChords.contains(chord) { return "refused_chord" }
  guard let code = keyCodes[key] else { return "unsupported" }
  var flags: CGEventFlags = []
  for modifier in modifiers {
    switch modifier {
    case "meta": flags.insert(.maskCommand)
    case "ctrl": flags.insert(.maskControl)
    case "alt": flags.insert(.maskAlternate)
    case "shift": flags.insert(.maskShift)
    default: return "unsupported"
    }
  }
  // Down and up in one call, so a lost connection cannot leave a key held.
  for down in [true, false] {
    let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    event?.flags = flags
    post(event, to: pid)
  }
  return nil
}
func typeText(_ value: String, pid: pid_t) {
  for chunk in stride(from: 0, to: value.utf16.count, by: 20) {
    let units = Array(value.utf16.dropFirst(chunk).prefix(20))
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
      event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      post(event, to: pid)
    }
  }
}

func act(_ request: [String: Any]) -> [String: Any] {
  guard let pidNumber = request["pid"] as? Int, let action = request["action"] as? String else { return ["ok": false, "error": "invalid"] }
  let pid = pid_t(pidNumber)
  if let reason = refusal(for: pid) { return ["ok": false, "error": reason] }
  guard AXIsProcessTrusted() else { return ["ok": false, "error": "needs_accessibility"] }
  guard let reading = readings[pid], reading.id == request["reading"] as? String else { return ["ok": false, "error": "stale"] }
  // One command per reading, as on every other Live Control screen.
  readings[pid] = nil

  var target: Observed?
  if let index = request["element"] as? Int {
    guard index >= 0, index < reading.elements.count else { return ["ok": false, "error": "stale"] }
    let candidate = reading.elements[index]
    // The control must still be the one that was read: same role, label and place.
    let roleNow = text(candidate.element, kAXRoleAttribute)
    guard roleNow == candidate.role, label(candidate.element, role: roleNow) == candidate.name, let now = frame(of: candidate.element),
      abs(now.origin.x - candidate.frame.origin.x) <= 2, abs(now.origin.y - candidate.frame.origin.y) <= 2, !isSecure(candidate.element)
    else { return ["ok": false, "error": "stale"] }
    if let enabled = attribute(candidate.element, kAXEnabledAttribute) as? Bool, !enabled { return ["ok": false, "error": "disabled"] }
    target = candidate
  }

  switch action {
  case "click":
    guard let target else { return ["ok": false, "error": "invalid"] }
    if AXUIElementPerformAction(target.element, kAXPressAction as CFString) == .success { return ["ok": true] }
    if AXUIElementSetAttributeValue(target.element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success, ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(target.role) {
      return ["ok": true]
    }
    // Last resort: a click posted to the app itself, so the owner's pointer does not move.
    let point = CGPoint(x: target.frame.midX, y: target.frame.midY)
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
      post(CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left), to: pid)
    }
    return ["ok": true]
  case "type":
    guard let value = request["text"] as? String, value.count <= maxText else { return ["ok": false, "error": "invalid"] }
    if let target {
      guard ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(target.role) else { return ["ok": false, "error": "unsupported"] }
      if AXUIElementSetAttributeValue(target.element, kAXValueAttribute as CFString, value as CFString) == .success { return ["ok": true] }
      _ = AXUIElementSetAttributeValue(target.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    } else if let focused = attribute(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID(), isSecure(focused as! AXUIElement) {
      return ["ok": false, "error": "secure_field"]
    }
    typeText(value, pid: pid)
    return ["ok": true]
  case "select":
    guard let target, let option = request["option"] as? String else { return ["ok": false, "error": "invalid"] }
    guard AXUIElementPerformAction(target.element, kAXPressAction as CFString) == .success else { return ["ok": false, "error": "unsupported"] }
    usleep(150_000)
    for item in (attribute(target.element, kAXChildrenAttribute) as? [AXUIElement] ?? []).flatMap({ attribute($0, kAXChildrenAttribute) as? [AXUIElement] ?? [$0] }).prefix(200)
    where text(item, kAXTitleAttribute).caseInsensitiveCompare(option) == .orderedSame {
      return AXUIElementPerformAction(item, kAXPressAction as CFString) == .success ? ["ok": true] : ["ok": false, "error": "unsupported"]
    }
    _ = pressKey("escape", modifiers: [], pid: pid)
    return ["ok": false, "error": "no_option"]
  case "press":
    guard let key = request["key"] as? String else { return ["ok": false, "error": "invalid"] }
    if let error = pressKey(key, modifiers: request["modifiers"] as? [String] ?? [], pid: pid) { return ["ok": false, "error": error] }
    return ["ok": true]
  case "scroll":
    guard let direction = request["direction"] as? String, let steps = request["steps"] as? Int, (1...20).contains(steps) else { return ["ok": false, "error": "invalid"] }
    post(CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: Int32(direction == "down" ? -steps * 3 : steps * 3), wheel2: 0, wheel3: 0), to: pid)
    return ["ok": true]
  default:
    return ["ok": false, "error": "unsupported"]
  }
}

func handle(_ request: [String: Any]) -> [String: Any] {
  switch request["op"] as? String {
  case "status":
    return ["ok": true, "accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess()]
  case "apps":
    let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isTerminated }.prefix(60).map { app -> [String: Any] in
      ["pid": Int(app.processIdentifier), "name": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "",
       "active": app.isActive, "refused": refusal(for: app.processIdentifier) != nil]
    }
    return ["ok": true, "apps": Array(apps)]
  case "observe":
    guard let pid = request["pid"] as? Int else { return ["ok": false, "error": "invalid"] }
    return observe(pid: pid_t(pid))
  case "act":
    return act(request)
  default:
    return ["ok": false, "error": "unknown_op"]
  }
}

setvbuf(stdout, nil, _IOLBF, 0)
while let line = readLine(strippingNewline: true) {
  guard line.utf8.count <= 16_384, let data = line.data(using: .utf8), let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
    print("{\"ok\":false,\"error\":\"invalid\"}")
    continue
  }
  var reply = handle(request)
  if let id = request["id"] { reply["id"] = id }
  if let encoded = try? JSONSerialization.data(withJSONObject: reply), let output = String(data: encoded, encoding: .utf8) {
    print(output)
  } else {
    print("{\"ok\":false,\"error\":\"internal\"}")
  }
}
