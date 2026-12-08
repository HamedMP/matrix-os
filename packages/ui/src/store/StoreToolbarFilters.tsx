import { STORE_CATEGORIES, type StoreCategoryId } from "@matrix-os/contracts/store";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import type { StoreToolbarService } from "./toolbar-services.js";

/**
 * Figma 79.1: the Discover toolbar's Category, Works with and Org only chips. They are entry points:
 * Category opens a category page, Works with searches the apps that use a connected integration (the
 * search page then shows the same filter as a pressed chip), Org only opens the organization's store.
 */
export function StoreToolbarFilters({ services, org, onCategory, onWorksWith, onOrg }: {
  /** Connected integrations (active in the inventory), with their display names. */
  services: readonly StoreToolbarService[];
  /** The owner's organization store, or null when they belong to none (the chip is hidden). */
  org: { id: string; name: string } | null;
  onCategory(category: StoreCategoryId): void;
  onWorksWith(service: StoreToolbarService): void;
  onOrg(): void;
}) {
  return (
    <div className="mxst-filters mxst-toolbar__filters" role="group" aria-label="Browse by">
      <Select value="" onValueChange={value => onCategory(value as StoreCategoryId)}>
        <SelectTrigger size="sm" aria-label="Category"><SelectValue placeholder="Category" /></SelectTrigger>
        <SelectContent>
          {STORE_CATEGORIES.map(category => <SelectItem key={category.id} value={category.id}>{category.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <Select value="" disabled={services.length === 0} onValueChange={value => {
        const service = services.find(s => s.id === value);
        if (service) onWorksWith(service);
      }}>
        <SelectTrigger size="sm" aria-label="Works with"><SelectValue placeholder="Works with" /></SelectTrigger>
        <SelectContent>
          {services.map(service => <SelectItem key={service.id} value={service.id}>{service.name}</SelectItem>)}
        </SelectContent>
      </Select>
      {org ? <button type="button" className="mxst-filter-chip" onClick={onOrg}>Org only</button> : null}
    </div>
  );
}
