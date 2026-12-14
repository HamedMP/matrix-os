import { Button } from "@mos/ui/components/button";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

type FormPageProps = {
  readonly title: string;
  readonly parent: "projects" | "spaces";
  readonly onSubmit: (event: FormEvent) => void;
  readonly children: ReactNode;
};

export const FormPage = ({ title, parent, onSubmit, children }: FormPageProps) => {
  const router = useRouter();
  return (
    <div className="flex flex-col gap-6 px-6 pt-3 pb-12">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-small text-muted-foreground">
        <Button variant="ghost" onClick={() => router.history.back()}>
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
      <form onSubmit={onSubmit} className="mx-auto flex w-full max-w-xl flex-col gap-5 pt-8">
        <h1 className="text-title text-balance">{title}</h1>
        {children}
      </form>
    </div>
  );
};
