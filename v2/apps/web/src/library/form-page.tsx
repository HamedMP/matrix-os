import { Button } from "@mos/ui/components/button";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

type FormPageProps = {
  readonly title: string;
  readonly parent: "projects" | "spaces";
  readonly onSubmit: (event: FormEvent) => void;
  readonly onCancel: () => void;
  readonly children: ReactNode;
};

export const FormPage = ({ title, parent, onSubmit, onCancel, children }: FormPageProps) => (
  <div className="flex flex-col px-6 pt-3 pb-12">
    <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-small text-muted-foreground">
      <Button variant="ghost" onClick={onCancel} title="Back · Esc">
        <ArrowLeft />
        Back
      </Button>
      <ChevronRight className="size-3.5" aria-hidden="true" />
      <Link
        to={parent === "projects" ? "/projects" : "/spaces"}
        className="rounded-sm px-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {parent === "projects" ? "Projects" : "Spaces"}
      </Link>
    </nav>
    <form
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.repeat) return;
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}
      className="mx-auto flex w-full max-w-132 flex-col gap-4 pt-20"
    >
      <h1 className="text-metric text-balance">{title}</h1>
      {children}
    </form>
  </div>
);
