"use client";

import { ADD_COMPUTER_BUILTIN_PATH, ADD_COMPUTER_TITLE, AddComputerSurface, COMPUTE_NODES_FLAG } from "@matrix-os/ui/compute-onboarding";
import { BringYourSetupSurface, SETUP_IMPORT_BUILTIN_PATH, SETUP_IMPORT_FLAG, SETUP_IMPORT_TITLE } from "@matrix-os/ui/setup-import";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { SectionWindow } from "@/components/studio-sections/SectionWindow";
import "./bind-compute-clients";

/** `__add-computer__` in Web Desktop and Web Canvas (Figma 87.1-87.4). */
export function AddComputerWindow() {
  return <SectionWindow flag={COMPUTE_NODES_FLAG} title={ADD_COMPUTER_TITLE}><AddComputerSurface /></SectionWindow>;
}

/** `__setup-import__` in Web Desktop and Web Canvas (Figma 87.5-87.8). */
export function SetupImportWindow() {
  return <SectionWindow flag={SETUP_IMPORT_FLAG} title={SETUP_IMPORT_TITLE}><BringYourSetupSurface /></SectionWindow>;
}

registerBuiltinSurface(ADD_COMPUTER_BUILTIN_PATH, AddComputerWindow);
registerBuiltinSurface(SETUP_IMPORT_BUILTIN_PATH, SetupImportWindow);
