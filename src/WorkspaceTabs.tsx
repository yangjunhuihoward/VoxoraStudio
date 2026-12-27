import { Tab, TabList } from '@fluentui/react-components';

export function WorkspaceTabs<T extends string>({ items, value, onChange, label, panel }: {
  items: { id: T; label: string; disabled?: boolean }[]; value: T; onChange: (id: T) => void;
  label: string; panel: string;
}) {
  return <TabList className="workflow-tabs" aria-label={label} selectedValue={value}
    onTabSelect={(_, data) => onChange(data.value as T)}>
    {items.map(item => <Tab key={item.id} id={`${panel}-tab-${item.id}`} value={item.id} disabled={item.disabled}
      aria-label={item.label} aria-controls={`${panel}-${item.id}`}>
      {item.label}
    </Tab>)}
  </TabList>;
}
