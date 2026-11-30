/**
 * Employee identity helpers shared by Slack, Linear and Control Tower (spec
 * 2730 "Employees"): magic-byte image checks, the Linear signature and the
 * generated avatar.
 */
import { describe, expect, it } from "vitest";
import {
  SetGithubLinkBodySchema, UpdateEmployeeIdentityBodySchema, employeeAvatarHue, employeeInitials, employeeRoleLabel, employeeSignature,
  sniffAvatarType,
} from "@matrix-os/contracts/factory";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("employee identity contracts", () => {
  // Fault detected: an SVG or HTML upload named .png passed as an image because only the declared type was checked.
  it("recognizes PNG, JPEG and WebP by their first bytes only", () => {
    expect(sniffAvatarType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("png");
    expect(sniffAvatarType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("jpeg");
    expect(sniffAvatarType(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50))).toBe("webp");
    expect(sniffAvatarType(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffAvatarType(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x41, 0x56, 0x49, 0x20))).toBeNull();
    expect(sniffAvatarType(bytes(0x89, 0x50))).toBeNull();
  });

  it("signs as name and role by default, with the title or the name alone when chosen", () => {
    const roles = [{ roleId: "code-reviewer" }];
    expect(employeeSignature({ name: "Rex", roles })).toBe("Rex · Code reviewer");
    expect(employeeSignature({ name: "Rex", roles, title: "Staff reviewer", signatureStyle: "name_title" })).toBe("Rex · Staff reviewer");
    expect(employeeSignature({ name: "Rex", roles, title: null, signatureStyle: "name_title" })).toBe("Rex · Code reviewer");
    expect(employeeSignature({ name: "Rex", roles, signatureStyle: "name" })).toBe("Rex");
    expect(employeeRoleLabel(undefined)).toBe("Employee");
  });

  it("derives stable initials and hue for the generated avatar", () => {
    expect(employeeInitials("Ada Lovelace")).toBe("AL");
    expect(employeeInitials("  rex ")).toBe("R");
    expect(employeeInitials("")).toBe("?");
    expect(employeeAvatarHue("Ada")).toBe(employeeAvatarHue(" ada "));
    expect(employeeAvatarHue("Ada")).toBeGreaterThanOrEqual(0);
    expect(employeeAvatarHue("Ada")).toBeLessThan(360);
  });

  it("bounds identity edits and refuses bot logins as personal GitHub links", () => {
    expect(UpdateEmployeeIdentityBodySchema.safeParse({ baseRevision: 1 }).success).toBe(false);
    expect(UpdateEmployeeIdentityBodySchema.safeParse({ baseRevision: 1, title: "t".repeat(61) }).success).toBe(false);
    expect(UpdateEmployeeIdentityBodySchema.safeParse({ baseRevision: 1, title: null }).success).toBe(true);
    expect(SetGithubLinkBodySchema.safeParse({ login: "matrix-factory[bot]" }).success).toBe(false);
    expect(SetGithubLinkBodySchema.safeParse({ login: "nima-gh" }).success).toBe(true);
  });
});
