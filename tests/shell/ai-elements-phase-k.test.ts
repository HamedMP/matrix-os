import { describe, it, expect } from "vitest";

// T2102: Reasoning / Chain-of-thought
describe("T2102: reasoning display", () => {
  it("extractThinking extracts thinking block from content", async () => {
    const { extractThinking } = await import(
      "../../shell/src/components/ai-elements/reasoning-utils"
    );

    const result = extractThinking(
      "<thinking>\nI need to analyze this.\n</thinking>\nHere is the answer.",
    );
    expect(result.thinking).toBe("I need to analyze this.");
    expect(result.rest).toBe("Here is the answer.");
  });

  it("extractThinking returns empty thinking for no block", async () => {
    const { extractThinking } = await import(
      "../../shell/src/components/ai-elements/reasoning-utils"
    );

    const result = extractThinking("Just a regular message.");
    expect(result.thinking).toBe("");
    expect(result.rest).toBe("Just a regular message.");
  });

  it("extractThinking handles multi-line thinking", async () => {
    const { extractThinking } = await import(
      "../../shell/src/components/ai-elements/reasoning-utils"
    );

    const content = `<thinking>
Line one.
Line two.
Line three.
</thinking>
The final answer.`;
    const result = extractThinking(content);
    expect(result.thinking).toContain("Line one.");
    expect(result.thinking).toContain("Line three.");
    expect(result.rest).toBe("The final answer.");
  });

  it("extractThinking only matches at the start of content", async () => {
    const { extractThinking } = await import(
      "../../shell/src/components/ai-elements/reasoning-utils"
    );

    const result = extractThinking(
      "Some text <thinking>not at start</thinking> rest",
    );
    expect(result.thinking).toBe("");
    expect(result.rest).toBe(
      "Some text <thinking>not at start</thinking> rest",
    );
  });
});

// T2103: Suggestion chips
describe("T2103: suggestion chips", () => {
  it("DEFAULT_SUGGESTIONS has 3 items", async () => {
    const { DEFAULT_SUGGESTIONS } = await import(
      "../../shell/src/components/ai-elements/suggestions-utils"
    );
    expect(DEFAULT_SUGGESTIONS).toHaveLength(3);
    expect(DEFAULT_SUGGESTIONS).toContain("What can you do?");
    expect(DEFAULT_SUGGESTIONS).toContain("Build me an app");
    expect(DEFAULT_SUGGESTIONS).toContain("Show my files");
  });

  it("parseSuggestions extracts suggestions from comment", async () => {
    const { parseSuggestions } = await import(
      "../../shell/src/components/ai-elements/suggestions-utils"
    );

    const content =
      'Here is my response.\n<!-- suggestions: ["Show code", "Run tests", "Deploy"] -->';
    const result = parseSuggestions(content);
    expect(result).toEqual(["Show code", "Run tests", "Deploy"]);
  });

  it("parseSuggestions returns empty array for no comment", async () => {
    const { parseSuggestions } = await import(
      "../../shell/src/components/ai-elements/suggestions-utils"
    );

    const result = parseSuggestions("Just a message.");
    expect(result).toEqual([]);
  });

  it("parseSuggestions handles malformed JSON gracefully", async () => {
    const { parseSuggestions } = await import(
      "../../shell/src/components/ai-elements/suggestions-utils"
    );

    const result = parseSuggestions("<!-- suggestions: not-json -->");
    expect(result).toEqual([]);
  });

  it("parseSuggestions filters non-string values", async () => {
    const { parseSuggestions } = await import(
      "../../shell/src/components/ai-elements/suggestions-utils"
    );

    const result = parseSuggestions(
      '<!-- suggestions: ["valid", 123, null, "also valid"] -->',
    );
    expect(result).toEqual(["valid", "also valid"]);
  });
});

// T2104: Plan + Task components
describe("T2104: plan component", () => {
  it("parsePlan extracts plan steps from code block", async () => {
    const { parsePlan } = await import(
      "../../shell/src/components/ai-elements/plan-utils"
    );

    const content = `Here is the plan:
\`\`\`plan
[
  {"title": "Create file", "completed": true},
  {"title": "Write tests", "description": "Unit tests for all functions"},
  {"title": "Deploy"}
]
\`\`\`
Let me start.`;

    const result = parsePlan(content);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(3);
    expect(result![0].title).toBe("Create file");
    expect(result![0].completed).toBe(true);
    expect(result![1].description).toBe("Unit tests for all functions");
    expect(result![2].completed).toBeUndefined();
  });

  it("parsePlan returns null for no plan block", async () => {
    const { parsePlan } = await import(
      "../../shell/src/components/ai-elements/plan-utils"
    );
    expect(parsePlan("No plan here.")).toBeNull();
  });

  it("parsePlan returns null for invalid JSON", async () => {
    const { parsePlan } = await import(
      "../../shell/src/components/ai-elements/plan-utils"
    );
    expect(parsePlan("```plan\nnot json\n```")).toBeNull();
  });

  it("parsePlan filters invalid step objects", async () => {
    const { parsePlan } = await import(
      "../../shell/src/components/ai-elements/plan-utils"
    );

    const content =
      '```plan\n[{"title":"Valid"},{"noTitle":true},{"title":"Also valid"}]\n```';
    const result = parsePlan(content);
    expect(result).toHaveLength(2);
    expect(result![0].title).toBe("Valid");
    expect(result![1].title).toBe("Also valid");
  });
});

describe("T2104: task component", () => {
  it("parseTask extracts task from code block", async () => {
    const { parseTask } = await import(
      "../../shell/src/components/ai-elements/task-utils"
    );

    const content = `Working on it:
\`\`\`task
{"title": "Build calculator", "status": "in-progress", "description": "Creating the app"}
\`\`\``;
    const result = parseTask(content);
    expect(result).not.toBeNull();
    expect(result!.title).toBe("Build calculator");
    expect(result!.status).toBe("in-progress");
    expect(result!.description).toBe("Creating the app");
  });

  it("parseTask returns null for no task block", async () => {
    const { parseTask } = await import(
      "../../shell/src/components/ai-elements/task-utils"
    );
    expect(parseTask("No task here.")).toBeNull();
  });

  it("parseTask returns null for invalid JSON", async () => {
    const { parseTask } = await import(
      "../../shell/src/components/ai-elements/task-utils"
    );
    expect(parseTask("```task\nnot json\n```")).toBeNull();
  });

  it("parseTask returns null for missing required fields", async () => {
    const { parseTask } = await import(
      "../../shell/src/components/ai-elements/task-utils"
    );
    expect(parseTask('```task\n{"title":"Only title"}\n```')).toBeNull();
    expect(parseTask('```task\n{"status":"pending"}\n```')).toBeNull();
  });
});
