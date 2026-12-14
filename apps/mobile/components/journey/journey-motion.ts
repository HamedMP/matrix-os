import { FadeIn, FadeOut } from "react-native-reanimated";

import { motion } from "@/lib/theme-v2";

// Reanimated skips these with Reduce Motion on, as it does every layout animation.

/** How a setup screen arrives when the phase moves on. */
export const journeyScreenEnter = FadeIn.duration(motion.duration.base);

/** How the screen it replaces leaves, at the same time, so the two cross-fade. */
export const journeyScreenExit = FadeOut.duration(motion.duration.base);
