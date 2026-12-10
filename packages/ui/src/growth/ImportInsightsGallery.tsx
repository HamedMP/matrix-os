"use client";

import { useRef, useState } from "react";
import { Button } from "../Button.js";
import { ChatImportOnboardingGallery } from "./ChatImportOnboardingGallery.js";
import { ImportInsightsStep, type ImportInsightsClient, type ImportInsightsReview } from "./ImportInsightsStep.js";

const review: ImportInsightsReview = {
  chatCount: 1240,
  facts: [
    { id: "newsletter", text: "You run a newsletter about plants every Friday", basis: "Asked for help 31 times" },
    { id: "typescript", text: "You work in TypeScript and Postgres", basis: "From 220 coding chats" },
    { id: "lisbon", text: "You are planning a trip to Lisbon in March", basis: "8 chats in November" },
    { id: "examples", text: "You prefer short answers with examples", basis: "Your feedback in 14 chats" },
  ],
  suggestions: [
    { id: "quill", title: "Quill · drafts your Friday newsletter", detail: "Uses your tone · 12 issues", artwork: "quill" },
    { id: "medic", title: "Medic · keeps your tests green", detail: "Runs while computer is awake", artwork: "medic" },
    { id: "planner", title: "Trip planner app", detail: "Lisbon in March, with flights and stays", artwork: "planner" },
    { id: "habit", title: "Habit tracker app", detail: "You asked about habits 9 times", artwork: "habit" },
  ],
};

const fixtureClient: ImportInsightsClient = {
  load: async () => review,
  accept: async () => undefined,
};

/** Figma 81.11 (3210:185972). The gallery uses a synthetic import and all choices are local. */
export function ImportInsightsGallery() {
  const [finished, setFinished] = useState(false);
  const reviewPanel = useRef<HTMLElement>(null);
  return (
    <>
      <ChatImportOnboardingGallery onContinue={() => {
        setFinished(false);
        reviewPanel.current?.scrollIntoView?.({ block: "center" });
      }} />
      <section ref={reviewPanel} className="st-gallery-board" aria-label="81.11 Chat import review">
        {finished
          ? <Button tone="studio" variant="outline" onClick={() => setFinished(false)}>Review sample import again</Button>
          : <ImportInsightsStep jobId="studio-gallery-import" client={fixtureClient} onContinue={() => setFinished(true)} />}
      </section>
    </>
  );
}
