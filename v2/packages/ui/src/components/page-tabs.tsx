import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";

type PageTabsProps<T extends string> = {
  readonly tabs: readonly { readonly value: T; readonly label: string }[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
};

const PageTabs = <T extends string>({ tabs, value, onValueChange }: PageTabsProps<T>) => (
  <TabsPrimitive.Root value={value} onValueChange={(next) => onValueChange(next as T)}>
    <TabsPrimitive.List className="relative flex gap-5.5 border-b border-border">
      {tabs.map((tab) => (
        <TabsPrimitive.Tab
          key={tab.value}
          value={tab.value}
          className="h-7.5 pb-2 text-body text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-active:font-medium data-active:text-foreground"
        >
          {tab.label}
        </TabsPrimitive.Tab>
      ))}
      <TabsPrimitive.Indicator className="absolute bottom-[-1px] left-(--active-tab-left) h-px w-(--active-tab-width) bg-foreground" />
    </TabsPrimitive.List>
  </TabsPrimitive.Root>
);

export { PageTabs };
