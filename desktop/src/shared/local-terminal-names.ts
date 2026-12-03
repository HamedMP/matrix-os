// The names local terminals and their machines go by. In a module of their own
// so the Herdr layout schemas and the IPC contract that carries them both use
// these without importing each other.
import { z } from "zod/v4";
import { HC_TERMINAL_ADDRESS_PATTERN } from "@matrix-os/herdr-core-client/terminal";

/**
 * A terminal this core reports, here (`t7`) or on a machine it added
 * (`vps/t7`); machine names follow herdr-core's terminal-name rules.
 */
export const LOCAL_TERMINAL_ADDRESS_PATTERN = HC_TERMINAL_ADDRESS_PATTERN;
export const LocalTerminalAddressSchema = z.string().regex(LOCAL_TERMINAL_ADDRESS_PATTERN);

export const LOCAL_MACHINE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
export const LocalMachineNameSchema = z.string().regex(LOCAL_MACHINE_NAME_PATTERN);
