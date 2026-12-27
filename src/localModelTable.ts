export const modelColumns = ['model', 'category', 'date', 'device', 'status'] as const;
export const cloudModelColumns = ['model', 'provider', 'category', 'date', 'status'] as const;
export type ModelColumn = typeof modelColumns[number] | typeof cloudModelColumns[number];
export type ModelSort = { column: ModelColumn; direction: 'ascending' | 'descending' };
export type LocalModelPreferences = { sort?: ModelSort; widths?: number[] };
export const defaultModelSort: ModelSort = { column: 'model', direction: 'ascending' };
const initialWidths = [50, 12, 15, 10, 13];
export const minimumWidths = [168, 94, 64, 88, 112];
export const cloudMinimumWidths = [168, 100, 106, 88, 112];
export const minimumModelTableWidth = minimumWidths.reduce((sum, width) => sum + width, 0);

function prioritizeModel(widths: number[]) {
  for (let index = 1; index < widths.length; index++) {
    const shift = Math.max(0, (widths[index] - widths[0] + 2) / 2);
    widths[0] += shift;
    widths[index] -= shift;
  }
  return widths;
}

export function modelSortPreference(sort?: ModelSort, columns: readonly ModelColumn[] = modelColumns): ModelSort {
  return sort && columns.includes(sort.column) && ['ascending', 'descending'].includes(sort.direction)
    ? sort : defaultModelSort;
}

export function nextModelSort(sort: ModelSort, column: ModelColumn): ModelSort {
  return { column, direction: sort.column === column && sort.direction === 'ascending' ? 'descending' : 'ascending' };
}

export type ModelTableValues = {
  model: string; category: string; date?: number; device?: string; provider?: string; status: string;
};

const modelDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: '2-digit', day: '2-digit', year: 'numeric',
});

export function formatModelDate(timestamp?: number) {
  return timestamp !== undefined && Number.isFinite(new Date(timestamp).getTime())
    ? modelDateFormatter.format(timestamp) : '—';
}

export function sortedModelRows<T extends ModelTableValues>(rows: readonly T[], sort: ModelSort, locale: string) {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const direction = sort.direction === 'ascending' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (sort.column === 'date') {
      const aHasDate = Number.isFinite(a.date);
      const bHasDate = Number.isFinite(b.date);
      if (aHasDate !== bHasDate) return aHasDate ? -1 : 1;
      if (aHasDate && bHasDate && a.date !== b.date) return direction * (a.date! - b.date!);
    } else {
      const comparison = collator.compare(a[sort.column] ?? '', b[sort.column] ?? '');
      if (comparison) return direction * comparison;
    }
    return collator.compare(a.model, b.model);
  });
}

export function fittedModelWidths(preferred: number[] | undefined, available: number, minimums = minimumWidths) {
  const weights = Array.isArray(preferred) && preferred.length === modelColumns.length &&
    preferred.every(width => Number.isFinite(width) && width > 0 && width <= 10000) ? preferred : initialWidths;
  const widths = [...minimums];
  let remainingWidth = Math.max(minimums.reduce((sum, width) => sum + width, 0), available);
  let remaining = weights.map((_, index) => index);
  while (remaining.length) {
    const totalWeight = remaining.reduce((sum, index) => sum + weights[index], 0);
    const tooSmall = remaining.filter(index => remainingWidth * weights[index] / totalWeight < minimums[index]);
    if (!tooSmall.length) {
      for (const index of remaining) widths[index] = remainingWidth * weights[index] / totalWeight;
      break;
    }
    for (const index of tooSmall) remainingWidth -= minimums[index];
    remaining = remaining.filter(index => !tooSmall.includes(index));
  }
  return prioritizeModel(widths);
}

export function resizedModelWidths(start: number[], index: number, delta: number, minimums = minimumWidths) {
  const widths = [...start];
  const neighbors = modelColumns.map((_, column) => column).filter(column => column !== index)
    .sort((a, b) => Math.abs(a - index) - Math.abs(b - index) || b - a);
  if (delta <= 0) {
    const shrink = Math.min(-delta, widths[index] - minimums[index]);
    widths[index] -= shrink;
    if (index === 0) {
      const otherWeight = initialWidths.slice(1).reduce((sum, width) => sum + width, 0);
      for (const neighbor of neighbors) widths[neighbor] += shrink * initialWidths[neighbor] / otherWeight;
    } else {
      widths[neighbors[0]] += shrink;
    }
    return prioritizeModel(widths);
  }
  let remaining = delta;
  for (const neighbor of neighbors) {
    const available = Math.max(0, widths[neighbor] - minimums[neighbor]);
    const shift = Math.min(available, remaining);
    widths[neighbor] -= shift;
    widths[index] += shift;
    remaining -= shift;
    if (remaining <= 0) break;
  }
  return prioritizeModel(widths);
}
