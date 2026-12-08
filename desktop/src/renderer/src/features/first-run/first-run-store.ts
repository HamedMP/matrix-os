import { create } from "zustand";
import { DEFAULT_FIRST_RUN_STATE, FirstRunStateV1Schema, type FirstRunStateV1 } from "@matrix-os/contracts/studio";
import { invoke } from "../../lib/operator";

type Choice = NonNullable<FirstRunStateV1["choice"]>;
type Fact = FirstRunStateV1["facts"][number];

interface FirstRunStore {
  hydrated: boolean;
  state: FirstRunStateV1;
  load(): Promise<void>;
  /** Welcome choice. Use this Mac and SSH complete the first run; a Matrix computer goes through sign-in. */
  choose(choice: Choice): void;
  /** Checklist facts are recorded only from observed events (R38), never from a click on the item. */
  observe(fact: Fact): void;
  reset(): void;
}

function persist(state: FirstRunStateV1): void {
  void invoke("state:set", { key: "firstRun", value: state }).catch((error: unknown) => {
    console.warn("[first-run] persist failed:", error instanceof Error ? error.name : "UnknownError");
  });
}

export const useFirstRun = create<FirstRunStore>()((set, get) => ({
  hydrated: false,
  state: DEFAULT_FIRST_RUN_STATE,
  load: async () => {
    try {
      const result = await invoke("state:get", { key: "firstRun" });
      const parsed = FirstRunStateV1Schema.safeParse(result.value);
      set({ hydrated: true, state: parsed.success ? parsed.data : DEFAULT_FIRST_RUN_STATE });
    } catch (error: unknown) {
      console.warn("[first-run] load failed:", error instanceof Error ? error.name : "UnknownError");
      set({ hydrated: true });
    }
  },
  choose: (choice) => {
    const state: FirstRunStateV1 = { ...get().state, choice, completed: choice !== "matrix" || get().state.completed };
    set({ state });
    persist(state);
  },
  observe: (fact) => {
    const current = get().state;
    if (current.facts.includes(fact)) return;
    const state = { ...current, facts: [...current.facts, fact] };
    set({ state });
    persist(state);
  },
  reset: () => {
    set({ state: DEFAULT_FIRST_RUN_STATE });
    persist(DEFAULT_FIRST_RUN_STATE);
  },
}));
