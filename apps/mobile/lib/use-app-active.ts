import { useEffect, useState } from "react";
import { AppState } from "react-native";

/** Whether the app is in front: false in the background and while the system covers it. */
export function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => subscription.remove();
  }, []);
  return active;
}
