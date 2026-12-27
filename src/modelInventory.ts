import type { ExecutionType, RegistryModel } from './backendClient';

export const inventoryFilters = ['all', 'registered', 'installed', 'catalog', 'byom', 'local', 'cloud', 'custom'] as const;
export type InventoryFilter = typeof inventoryFilters[number];

export function matchesInventory(
  model: Pick<RegistryModel, 'source'> & { installed: boolean },
  execution: ExecutionType | undefined,
  filter: InventoryFilter,
) {
  switch (filter) {
    case 'all':
    case 'registered': return true; // Every model currently returned by the registry is registered.
    case 'installed': return model.installed;
    case 'catalog':
    case 'byom': return model.source === filter;
    case 'local': return execution === 'local_managed' || execution === 'local_external';
    case 'cloud': return execution === 'cloud_api';
    case 'custom': return execution === 'custom_endpoint';
  }
}
