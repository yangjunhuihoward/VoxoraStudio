import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Button, Menu, MenuItem, MenuItemCheckbox, MenuList, MenuPopover, MenuTrigger } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronUp16Regular, Filter16Filled, Filter16Regular } from '@fluentui/react-icons';
import { cloudMinimumWidths, cloudModelColumns, fittedModelWidths, formatModelDate, minimumWidths, modelColumns, modelSortPreference,
  nextModelSort, resizedModelWidths, sortedModelRows, type ModelColumn, type ModelTableValues } from '../localModelTable';
import { updatePreferences, useWorkflowPreferences } from '../workflowPreferences';
import type { Translate } from '../ui';

type FilterColumn = 'category' | 'device' | 'provider' | 'status';
export type InventoryRow = ModelTableValues & {
  key: string; id: string; devices?: string[]; categories?: string[]; statusKey: string; statusContent: ReactNode; estimatedDate?: boolean;
};
const localFilters: FilterColumn[] = ['category', 'device', 'status'];
const cloudFilters: FilterColumn[] = ['provider', 'category', 'status'];

export function LocalModelInventory({ rows, selected, select, empty, tr, cloud = false }: {
  rows: InventoryRow[]; selected?: string; select: (key: string) => void; empty: string; tr: Translate; cloud?: boolean;
}) {
  const columns = cloud ? cloudModelColumns : modelColumns;
  const filterColumns = cloud ? cloudFilters : localFilters;
  const isFilterColumn = (column: ModelColumn): column is FilterColumn => filterColumns.includes(column as FilterColumn);
  const preferenceKey = cloud ? 'cloudModels' : 'localModels';
  const helpPrefix = cloud ? 'cloud-model' : 'local-model';
  const preferences = useWorkflowPreferences()[preferenceKey];
  const sort = modelSortPreference(preferences?.sort, columns);
  const [filters, setFilters] = useState<Partial<Record<FilterColumn, string[]>>>({});
  const host = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const stopDrag = useRef<(() => void) | undefined>(undefined);
  const [draft, setDraft] = useState<number[]>();
  const [available, setAvailable] = useState(0);
  const minimums = cloud ? cloudMinimumWidths : minimumWidths;
  const minimumTableWidth = minimums.reduce((sum, width) => sum + width, 0);
  const fit = fittedModelWidths(preferences?.widths, available, minimums);
  const widths = draft ?? fit;
  const labels: Record<ModelColumn, string> = {
    model: tr('Model', '模型'), category: tr('Category', '类别'), date: tr('Date', '日期'),
    device: tr('Device', '设备'), status: tr('Status', '状态'), provider: tr('Provider', '提供方'),
  };
  const locale = tr('en', 'zh-CN');
  const collator = new Intl.Collator(locale);
  const dateDescription = cloud ? tr('Model registration date. A dash means the date is unavailable.',
    '模型注册日期。破折号表示日期不可用。') :
    tr('Installation or import date of the active model revision. A dash means the date is unavailable.',
    '当前模型版本的安装或导入日期。破折号表示日期不可用。');
  const estimatedDateDescription = tr('Estimated from the Windows creation date of this model folder.',
    '根据此模型文件夹在 Windows 上的创建日期估算。');
  const filterValues = (row: InventoryRow, column: FilterColumn) =>
    column === 'device' ? row.devices ?? [] : column === 'category' ? row.categories ?? [row.category ?? ''] : [row[column] ?? ''];
  const options = Object.fromEntries(filterColumns.map(column => [column,
    [...new Set(rows.flatMap(row => filterValues(row, column)))].sort(collator.compare)])) as Record<FilterColumn, string[]>;
  const visible = sortedModelRows(rows.filter(row => filterColumns.every(column => {
    const selected = filters[column];
    return !selected || filterValues(row, column).some(value => selected.includes(value));
  })), sort, locale);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    setAvailable(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => () => stopDrag.current?.(), []);

  function saveWidths(next: number[]) {
    if (next.every((width, index) => Math.abs(width - fit[index]) < 0.1)) return;
    updatePreferences(previous => ({ ...previous, [preferenceKey]: { ...previous[preferenceKey], widths: next } }));
  }

  function autoFit(index: number) {
    const elements = table.current?.querySelectorAll<HTMLElement>(`[data-fit-column="${index}"]`) ?? [];
    const required = Array.from(elements).reduce((maximum, element) =>
      Math.max(maximum, element.scrollWidth + Number(element.dataset.fitPadding ?? 16)), minimums[index]);
    saveWidths(resizedModelWidths(fit, index, required - fit[index], minimums));
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>, index: number) {
    if (event.button !== 0 || !table.current) return;
    stopDrag.current?.();
    const { pointerId, clientX } = event;
    const scale = table.current.clientWidth / table.current.getBoundingClientRect().width;
    const resize = (x: number) => resizedModelWidths(fit, index, (x - clientX) * scale, minimums);
    const move = (next: PointerEvent) => {
      if (next.pointerId === pointerId) setDraft(resize(next.clientX));
    };
    const finish = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (next.type === 'pointerup') saveWidths(resize(next.clientX));
      cancel();
    };
    const cancel = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', cancel);
      stopDrag.current = undefined;
      setDraft(undefined);
    };
    stopDrag.current = cancel;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', cancel);
    event.currentTarget.setPointerCapture(pointerId);
  }

  function setFilter(column: FilterColumn, values?: string[]) {
    const selectedValues = values?.filter(value => options[column].includes(value));
    setFilters(previous => ({ ...previous, [column]: selectedValues?.length === options[column].length ? undefined : selectedValues }));
  }

  const tableLabel = cloud ? tr('Cloud model inventory', '云端模型清单') : tr('Installed model inventory', '已安装模型清单');
  return <div className="local-model-inventory">
    <span id={`${helpPrefix}-date-help`} className="sr-only">{dateDescription}</span>
    <span id={`${helpPrefix}-resize-help`} className="sr-only">
      {tr('Use Left and Right Arrow to resize. Press Home or double-click to auto-fit.',
        '使用左右方向键调整列宽。按 Home 键或双击可自动调整。')}
    </span>
    <div ref={host} className="local-model-viewport management-viewport management-scroll" role="region" tabIndex={0} aria-label={tableLabel}>
      <table ref={table} className="local-model-table" aria-label={tableLabel}>
        <colgroup>{columns.map((column, index) => <col key={column} style={{ width: widths[index] }} />)}</colgroup>
        <thead><tr>{columns.map((column, index) => {
          const activeSort = sort.column === column;
          const filtered = isFilterColumn(column) && filters[column] !== undefined;
          return <th key={column} scope="col" aria-sort={activeSort ? sort.direction : undefined}>
            <div className="local-model-column-heading">
              <Button size="small" appearance="subtle" className="local-model-sort" data-sort-column={column}
                aria-describedby={column === 'date' ? `${helpPrefix}-date-help` : undefined}
                title={column === 'date' ? dateDescription : labels[column]}
                onClick={() => updatePreferences(previous => ({ ...previous, [preferenceKey]: {
                  ...previous[preferenceKey], sort: nextModelSort(modelSortPreference(previous[preferenceKey]?.sort, columns), column),
                } }))}>
                <span data-fit-column={index} data-fit-padding={isFilterColumn(column) ? 57 : 34}>{labels[column]}</span>
                {activeSort && (sort.direction === 'ascending' ? <ChevronUp16Regular /> : <ChevronDown16Regular />)}
              </Button>
              {isFilterColumn(column) && <Menu checkedValues={{ values: filters[column] ?? options[column] }}
                onCheckedValueChange={(_, event) => setFilter(column, event.checkedItems)}>
                <MenuTrigger disableButtonEnhancement><Button size="small" appearance="subtle" data-filter-column={column}
                  className="local-model-filter" data-filter-active={filtered}
                  aria-label={tr(`Filter ${labels[column]}`, `筛选${labels[column]}`)}
                  aria-description={filtered ? tr('Filter active', '已应用筛选') : undefined}
                  title={filtered ? tr('Filter active', '已应用筛选') : tr('Filter', '筛选')}
                  icon={filtered ? <Filter16Filled /> : <Filter16Regular />} /></MenuTrigger>
                <MenuPopover><MenuList aria-label={tr(`Filter ${labels[column]}`, `筛选${labels[column]}`)}>
                  <MenuItem onClick={() => setFilter(column)}>{tr('Select All', '全选')}</MenuItem>
                  <MenuItem disabled={!filtered} onClick={() => setFilter(column)}>{tr('Clear Filter', '清除筛选')}</MenuItem>
                  {options[column].map(value => <MenuItemCheckbox persistOnClick key={value} name="values" value={value}>
                    {value}
                  </MenuItemCheckbox>)}
                </MenuList></MenuPopover>
              </Menu>}
            </div>
            <div className="local-model-resize" tabIndex={0} role="separator" aria-orientation="vertical"
              data-resize-column={column} aria-describedby={`${helpPrefix}-resize-help`}
              aria-label={tr(`Resize ${labels[column]}`, `调整${labels[column]}列宽`)} aria-valuemin={minimums[index]}
              aria-valuemax={Math.round(widths.reduce((sum, width) => sum + width, 0) - minimumTableWidth + minimums[index])}
              aria-valuenow={Math.round(widths[index])}
              onKeyDown={event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return;
                event.preventDefault();
                if (event.key === 'Home') autoFit(index);
                else saveWidths(resizedModelWidths(fit, index, event.key === 'ArrowLeft' ? -12 : 12, minimums));
              }}
              onDoubleClick={() => autoFit(index)}
              onPointerDown={event => startResize(event, index)} />
          </th>;
        })}</tr></thead>
        <tbody>{visible.length ? visible.map(row => <tr key={row.key} data-resource-id={row.id}
          data-cloud-model={cloud ? row.id : undefined}
          data-selected={selected === row.key} data-status={row.statusKey}>
          <th scope="row"><Button appearance="transparent" size="small" className="management-row-button local-model-name"
            aria-expanded={selected === row.key} title={row.model} onClick={() => select(row.key)}>
            <span className="local-model-truncate" data-fit-column="0" data-fit-padding="24">{row.model}</span>
          </Button></th>
          {cloud && <td><span data-fit-column="1">{row.provider}</span></td>}
          <td><span data-fit-column={cloud ? 2 : 1}>{row.category}</span></td>
          <td><span data-fit-column={cloud ? 3 : 2} title={row.estimatedDate ? estimatedDateDescription :
            !Number.isFinite(row.date) ? dateDescription : undefined}>
            {formatModelDate(row.date)}</span></td>
          {!cloud && <td><span className="local-model-truncate" data-fit-column="3" title={row.device}>{row.device}</span></td>}
          <td><span className="local-model-status" data-fit-column="4">{row.statusContent}</span></td>
        </tr>) : <tr><td colSpan={5}>{empty}</td></tr>}</tbody>
      </table>
    </div>
    <small className="local-model-count" role="status">
      {tr(`${visible.length} of ${rows.length} models`, `显示 ${visible.length} 个模型，共 ${rows.length} 个`)}
    </small>
  </div>;
}
