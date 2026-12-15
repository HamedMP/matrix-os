// Spec 2797 → Themes, Design rules (contrast), Component registry (status).
// Faults caught: a built-in theme that ships unreadable text or invisible
// marks, a translucent surface skipping the contrast check, an owner override
// that silently breaks readability, and status colours drifting from tokens.
import { describe, expect, it } from "vitest";
import {
  BLACKBOARD_PRESETS,
  BLACKBOARD_TOKEN_NAMES,
  BLACKBOARD_STATUS_STATES,
  checkBlackboardContrast,
  resolveBlackboardTheme,
  type BlackboardTokens,
} from "@matrix-os/brand/themes/blackboard/index";

describe("built-in blackboard themes", () => {
  it.each(BLACKBOARD_PRESETS)("%s defines every token", (preset) => {
    const { vars } = resolveBlackboardTheme({ preset });
    for (const name of BLACKBOARD_TOKEN_NAMES) expect(vars[`--${name}`], name).toMatch(/\S/);
  });

  it.each(BLACKBOARD_PRESETS)("%s passes every contrast pair", (preset) => {
    expect(resolveBlackboardTheme({ preset }).issues).toEqual([]);
  });

  it("keeps Night as designed: warm black, ivory text, ember accent", () => {
    const { vars } = resolveBlackboardTheme({ preset: "night" });
    expect(vars["--bg"]).toBe("#0B0B0A");
    expect(vars["--tx"]).toBe("#F2EEE8");
    expect(vars["--ac"]).toBe("#E8805C");
  });

  it("keeps Studio's orange and makes text on it dark enough to read", () => {
    const { vars } = resolveBlackboardTheme({ preset: "studio" });
    expect(vars["--ac"]).toBe("#E8590C");
    expect(vars["--onac"]).toBe("#171717");
  });
});

describe("composer orb", () => {
  it.each(BLACKBOARD_PRESETS)("%s draws the same ember orb, as designed for every theme", (preset) => {
    const { vars } = resolveBlackboardTheme({ preset });
    expect([vars["--orbhi"], vars["--orb"], vars["--orblo"]]).toEqual(["#F6CFA0", "#E8805C", "#B9503A"]);
  });

  it("keeps the orb when the owner changes the accent", () => {
    const { vars } = resolveBlackboardTheme({ preset: "night", overrides: { accent: "#8FB8DE" } });
    expect(vars["--orb"]).toBe("#E8805C");
  });
});

describe("status tokens", () => {
  it("maps the five fixed states to theme colours and default words", () => {
    const { vars, statusWords } = resolveBlackboardTheme({ preset: "night" });
    expect(BLACKBOARD_STATUS_STATES).toEqual(["working", "needs-you", "done", "failed", "idle"]);
    expect(vars["--status-working"]).toBe(vars["--in"]);
    expect(vars["--status-needs-you"]).toBe(vars["--ac"]);
    expect(vars["--status-done"]).toBe(vars["--ok"]);
    expect(vars["--status-failed"]).toBe(vars["--er"]);
    expect(vars["--status-idle"]).toBe(vars["--fa"]);
    expect(statusWords["needs-you"]).toBe("needs you");
  });

  it("lets the owner rename and recolour states without adding new ones", () => {
    const { vars, statusWords } = resolveBlackboardTheme({
      preset: "night",
      status: { words: { "needs-you": "your turn" }, colors: { done: "#7FD1B9" } },
    });
    expect(statusWords["needs-you"]).toBe("your turn");
    expect(vars["--status-done"]).toBe("#7FD1B9");
    expect(Object.keys(statusWords)).toHaveLength(5);
  });
});

describe("owner overrides", () => {
  it("applies an accent and derives its soft and text forms", () => {
    const { vars, issues } = resolveBlackboardTheme({ preset: "night", overrides: { accent: "#8FB8DE" } });
    expect(vars["--ac"]).toBe("#8FB8DE");
    expect(vars["--acs"]).toBe("rgba(143, 184, 222, 0.16)");
    expect(issues).toEqual([]);
  });

  it("maps radius, density, motion and type to tokens", () => {
    const soft = resolveBlackboardTheme({ preset: "night" }).vars;
    const { vars } = resolveBlackboardTheme({
      preset: "night",
      overrides: { radius: "sharp", density: "compact", motion: "none", type: "serif", ground: "grain" },
    });
    expect(Number.parseInt(vars["--r3"]!, 10)).toBeLessThan(Number.parseInt(soft["--r3"]!, 10));
    expect(Number.parseInt(vars["--space"]!, 10)).toBeLessThan(Number.parseInt(soft["--space"]!, 10));
    expect(vars["--motion"]).toBe("0ms");
    expect(vars["--font"]).toContain("serif");
    expect(vars["--ground"]).toBe("grain");
  });

  it("names the failing pair when an accent makes text on it unreadable", () => {
    const { issues } = resolveBlackboardTheme({ preset: "paper", overrides: { accent: "#F6F1EA" } });
    expect(issues).toContainEqual(expect.objectContaining({ pair: "onac/ac", required: 4.5 }));
  });
});

describe("contrast check", () => {
  it("composites translucent surfaces instead of skipping them", () => {
    const night = resolveBlackboardTheme({ preset: "night" }).tokens;
    const washed: BlackboardTokens = { ...night, bg: "#F2F2F2", s1: "rgba(255, 255, 255, 0.6)", tx: "#C8C8C8" };
    expect(checkBlackboardContrast(washed).map((issue) => issue.pair)).toContain("tx/s1");
  });

  it("refuses colours it cannot parse rather than passing them", () => {
    const night = resolveBlackboardTheme({ preset: "night" }).tokens;
    expect(checkBlackboardContrast({ ...night, tx: "tomato" }).map((issue) => issue.pair)).toContain("tx/bg");
  });
});

describe("contract alignment", () => {
  it("resolves every theme value the contracts ThemeSchema accepts", async () => {
    const { ThemeSchema } = await import("@matrix-os/contracts/blackboard");
    const overrides = ThemeSchema.shape.overrides.unwrap().shape;
    for (const key of ["radius", "density", "type", "ground", "motion"] as const) {
      for (const value of overrides[key].unwrap().options) {
        const { vars } = resolveBlackboardTheme({ preset: "night", overrides: { [key]: value } });
        expect(Object.values(vars).every((token) => typeof token === "string" && token.length > 0), `${key}=${value}`).toBe(true);
      }
    }
    expect([...ThemeSchema.shape.preset.options].sort()).toEqual([...BLACKBOARD_PRESETS].sort());
  });
});
