const Tag = ({ children }: { readonly children: string }) => (
  <span
    data-slot="tag"
    className="inline-flex h-4.5 shrink-0 items-center rounded-sm bg-accent px-1.5 text-caption font-normal text-muted-foreground"
  >
    {children}
  </span>
);

export { Tag };
