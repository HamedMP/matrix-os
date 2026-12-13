/**
 * Wheel behaviour shared by Web and Electron terminals. Herdr parity (Hamed 2026-12-13): Herdr moves 3 lines
 * per wheel step (`mouse_scroll_lines = 3`) with no glide, so scrolling never trails the gesture. xterm also
 * scales precise trackpad deltas by 0.3 for mouse-reporting apps, which made agent TUIs feel slowest.
 * Smoothing is an owner opt-in on Web only.
 */
export function terminalScrollOptions(smooth = false) {
  return {
    scrollSensitivity: 3,
    fastScrollSensitivity: 5,
    smoothScrollDuration: smooth ? 125 : 0,
    scrollOnUserInput: true,
  };
}
