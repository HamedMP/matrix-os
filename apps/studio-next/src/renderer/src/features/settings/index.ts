import { Settings } from "lucide-react";
import { placeholderDestination } from "@/platform/placeholder-feature";

// SCAFFOLD PLACEHOLDER. Owner: Settings journey (Agents & providers, Accounts, usage).
export default placeholderDestination({ id: "settings", label: "Settings", icon: Settings, order: 100, position: "bottom", frames: "Settings sections" });
