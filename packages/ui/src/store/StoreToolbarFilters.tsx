import { STORE_CATEGORIES, type StoreCategoryId } from "@matrix-os/contracts/store";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { StoreToolbarService } from "./toolbar-services.js";

/**
 * Figma 79.1: the Discover toolbar's Category and Works with chips. They are entry points: Category
 * opens a category page, Works with searches the apps that use a connected integration (the search
 * page then shows the same filter as a pressed chip). Figma's "Org only" waits for an org catalog
 * filter (Codex r6 P1-4); members reach their organization's store from its header tab.
 */
export function StoreToolbarFilters({ services, onCategory, onWorksWith }: {
  /** Connected integrations (active in the inventory) that listings use, with their display names. */
  services: readonly StoreToolbarService[];
  onCategory(category: StoreCategoryId): void;
  onWorksWith(service: StoreToolbarService): void;
}) {
  return (
    <div className="mxst-filters mxst-toolbar__filters" role="group" aria-label="Browse by">
      <Select value="" onValueChange={value => onCategory(value as StoreCategoryId)}>
        <SelectTrigger tone="studio" size="sm" aria-label="Category"><SelectValue placeholder="Category" /></SelectTrigger>
        <SelectContent>
          {STORE_CATEGORIES.map(category => <SelectItem key={category.id} value={category.id}>{category.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <Select value="" disabled={services.length === 0} onValueChange={value => {
        const service = services.find(s => s.id === value);
        if (service) onWorksWith(service);
      }}>
        <SelectTrigger tone="studio" size="sm" aria-label="Works with"><SelectValue placeholder="Works with" /></SelectTrigger>
        <SelectContent>
          {services.map(service => <SelectItem key={service.id} value={service.id}>{service.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
