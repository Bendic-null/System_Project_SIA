import { useSyncExternalStore } from 'react';

const navigationEvent = 'sai:workspace-location';
const departmentTables = {
  overview: [],
  requisition: ['requests'],
  purchasing: ['rfqs', 'orders', 'urgentRequests'],
  receiving: ['receipts', 'invoices'],
  inventory: ['balances', 'issues', 'replenishments'],
  history: ['history'],
} as const;

export type Department = keyof typeof departmentTables;
export type WorkspaceTableId = (typeof departmentTables)[Department][number];
export type InventoryTab = (typeof departmentTables.inventory)[number];
const purchasingTables = { urgent: 'urgentRequests', rfqs: 'rfqs', pos: 'orders' } as const;
export type PurchasingTab = keyof typeof purchasingTables;
const receivingTables = { grs: 'receipts', invoices: 'invoices' } as const;
export type ReceivingTab = keyof typeof receivingTables;
export interface WorkspaceRoute {
  tab: Department;
  subtab?: InventoryTab | ReceivingTab | PurchasingTab;
  status?: string;
}

export function receivingTabOf(params: URLSearchParams): ReceivingTab {
  return (params.get('subtab') ?? params.get('table')) === 'invoices' ? 'invoices' : 'grs';
}

export function purchasingTabOf(params: URLSearchParams): PurchasingTab {
  const tab = params.get('subtab');
  if (tab && Object.hasOwn(purchasingTables, tab)) return tab as PurchasingTab;
  return purchasingTabForTable(params.get('table'));
}

function purchasingTabForTable(table: string | null): PurchasingTab {
  return table === 'orders' ? 'pos' : table === 'urgentRequests' ? 'urgent' : 'rfqs';
}

export const historyFilterKeys = ['department_filter', 'entity_type', 'date_from', 'date_to', 'user_id', 'role_filter'] as const;
export type WorkspaceFilterKey = (typeof historyFilterKeys)[number];

const tableKeys = ['page', 'page_size', 'search', 'status', 'sort_by', 'sort_dir', ...historyFilterKeys] as const;
type TableKey = (typeof tableKeys)[number];
type TableQuery = Partial<Record<TableKey, string>>;
export const workspacePageSize = (table: WorkspaceTableId) => table === 'history' ? 15 : 10;

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener(navigationEvent, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(navigationEvent, listener);
  };
}

export function useWorkspaceLocation() {
  return useSyncExternalStore(subscribe, () => window.location.search);
}

export function departmentOf(params: URLSearchParams): Department {
  const tab = params.get('tab');
  return tab && Object.hasOwn(departmentTables, tab) ? tab as Department : 'requisition';
}

export function inventoryTabOf(params: URLSearchParams): InventoryTab {
  const tab = params.get('subtab') ?? params.get('table');
  return departmentTables.inventory.find((entry) => entry === tab) ?? 'balances';
}

function primaryTable(params: URLSearchParams): WorkspaceTableId {
  const department = departmentOf(params);
  if (department === 'inventory') return inventoryTabOf(params);
  if (department === 'purchasing') return purchasingTables[purchasingTabOf(params)];
  if (department === 'receiving') return receivingTables[receivingTabOf(params)];
  const tables: readonly WorkspaceTableId[] = departmentTables[department];
  const table = params.get('table') as WorkspaceTableId | null;
  return table && tables.includes(table) ? table : tables[0];
}

function push(params: URLSearchParams, replace = false) {
  const url = new URL(window.location.href);
  url.search = params.toString();
  if (url.search === window.location.search) return;
  if (replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  window.dispatchEvent(new Event(navigationEvent));
}

export function navigateWorkspace(route: WorkspaceRoute | null, replace = false) {
  const params = new URLSearchParams(window.location.search);
  clearTableParams(params);
  params.delete('view');
  params.delete('tab');
  if (route) params.set('tab', route.tab);
  if (route?.subtab) params.set('subtab', route.subtab);
  if (route?.status) params.set('status', route.status);
  push(params, replace);
}

function clearTableParams(params: URLSearchParams) {
  for (const key of [...params.keys()]) {
    if (key === 'table' || key === 'subtab' || tableKeys.some((field) => key === field || key.endsWith('.' + field))) {
      params.delete(key);
    }
  }
}

function setSite(params: URLSearchParams, site: string) {
  params.set('site_id', site);
  for (const key of [...params.keys()]) {
    if (key === 'page' || key.endsWith('.page')) params.delete(key);
  }
}

export function navigateSite(site: string) {
  const params = new URLSearchParams(window.location.search);
  setSite(params, site);
  push(params);
}

export function navigateInventoryTab(tab: InventoryTab, siteId?: string) {
  const params = new URLSearchParams(window.location.search);
  if (departmentOf(params) !== 'inventory') clearTableParams(params);
  params.set('tab', 'inventory');
  if (siteId && params.get('site_id') !== siteId) setSite(params, siteId);
  writeTableQuery(params, tab, tableQuery(params, tab));
  push(params);
}

export function navigatePurchasingTab(tab: PurchasingTab) {
  navigateTable(purchasingTables[tab]);
}

export function navigateReceivingTab(tab: ReceivingTab) {
  navigateTable(receivingTables[tab]);
}

function navigateTable(table: WorkspaceTableId) {
  const params = new URLSearchParams(window.location.search);
  writeTableQuery(params, table, tableQuery(params, table));
  push(params);
}

export function tableQuery(params: URLSearchParams, table: WorkspaceTableId): TableQuery {
  const prefix = table === primaryTable(params) ? '' : table + '.';
  return Object.fromEntries(tableKeys.flatMap((key) => {
    const value = params.get(prefix + key);
    return value === null ? [] : [[key, value]];
  }));
}

export function updateTableQuery(table: WorkspaceTableId, changes: TableQuery) {
  const params = new URLSearchParams(window.location.search);
  const department = departmentOf(params);
  if ((department === 'inventory' || department === 'purchasing' || department === 'receiving') && table !== primaryTable(params)) return;
  const current = tableQuery(params, table);
  const next = { ...current, ...changes };
  const defaults = tableDefaults(table);
  if (tableKeys.every((key) => (next[key] || defaults[key]) === (current[key] || defaults[key]))) return;
  writeTableQuery(params, table, next);
  push(params);
}

function tableDefaults(table: WorkspaceTableId): TableQuery {
  return { page: '1', page_size: String(workspacePageSize(table)), status: 'ALL', sort_dir: 'desc' };
}

function writeTableQuery(params: URLSearchParams, table: WorkspaceTableId, next: TableQuery) {
  const department = departmentOf(params);
  const previousTable = primaryTable(params);
  const defaults = tableDefaults(table);

  // Keep other queues' settings in the same history entry while the active queue uses plain keys.
  if (previousTable !== table) {
    for (const key of tableKeys) {
      const previous = params.get(key);
      if (previous !== null) params.set(previousTable + '.' + key, previous);
      params.delete(table + '.' + key);
    }
  }
  for (const key of tableKeys) {
    const value = next[key];
    if (value && value !== defaults[key]) params.set(key, value);
    else params.delete(key);
  }
  if (department === 'inventory' || department === 'purchasing' || department === 'receiving') {
    params.delete('table');
    const subtab = department === 'purchasing' ? purchasingTabForTable(table) : table === 'receipts' ? 'grs' : table;
    params.set('subtab', subtab);
  } else if (table === departmentTables[department][0]) params.delete('table');
  else params.set('table', table);
  params.set('tab', department);
}
