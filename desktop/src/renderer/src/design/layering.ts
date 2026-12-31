export const DESKTOP_Z_INDEX = {
  nativeDesktopBackground: 0,
  nativeDesktopIcons: 1,
  nativeDesktopTabSurface: 2,
  nativeDesktopTabStrip: 4,
  nativeDesktopWindowStart: 10,
  nativeDesktopWindowMax: 40,
  nativeDesktopDrawerBackdrop: 41,
  nativeDesktopDrawer: 42,
  nativeDesktopLaunchpad: 44,
  nativeDesktopTaskbar: 45,
  dialog: 50,
  // Get started wizard (spec 635): covers windows, taskbar and dialogs until finished or skipped.
  getStarted: 60,
  // Matrix agent rabbit, peek and overlay (WS-14): above windows and the taskbar, below dialogs (Settings) and Get started.
  matrixAgent: 48,
  chrome: 2,
  popover: 100,
} as const;

export const NATIVE_DESKTOP_LAYOUT = {
  tabStripHeight: 38,
  taskbarReservedHeight: 86,
  resizeHandleSize: 24,
} as const;
