export function terminalScrollOptions(smooth = true) {
  return {
    scrollSensitivity: 1,
    fastScrollSensitivity: 5,
    smoothScrollDuration: smooth ? 125 : 0,
    scrollOnUserInput: true,
  };
}
