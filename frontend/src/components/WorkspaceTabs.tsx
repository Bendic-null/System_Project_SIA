import type { ComponentType } from 'react';
import { cn, type ViewProps } from './ui';

interface WorkspaceTabsProps<T extends string> {
  department: string;
  label: string;
  tabs: readonly { id: T; label: string; short?: string; view: ComponentType<ViewProps> }[];
  active: T;
  onSelect: (tab: T) => void;
  viewProps: ViewProps;
}

export default function WorkspaceTabs<T extends string>({
  department, label, tabs, active, onSelect, viewProps,
}: WorkspaceTabsProps<T>) {
  return <div>
    <div role="tablist" aria-label={label} className="mb-6 flex items-center gap-2 overflow-x-auto border-b border-slate-200">
      {tabs.map(({ id, label, short }, index) => <button key={id} id={`${department}-tab-${id}`} type="button"
        role="tab" aria-label={label} aria-selected={active === id} aria-controls={`${department}-panel-${id}`} tabIndex={active === id ? 0 : -1}
        className={cn('shrink-0 border-b-2 px-3 py-3 text-sm transition-colors max-lg:flex-1',
          active === id ? 'border-sky-600 font-semibold text-sky-700' : 'border-transparent text-slate-600 hover:text-slate-900')}
        onClick={() => onSelect(id)} onKeyDown={(event) => {
          const count = tabs.length;
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
            : event.key === 'ArrowLeft' ? (index + count - 1) % count
            : event.key === 'ArrowRight' ? (index + 1) % count : undefined;
          if (next === undefined) return;
          event.preventDefault();
          const tab = tabs[next].id;
          onSelect(tab);
          document.getElementById(`${department}-tab-${tab}`)?.focus();
        }}>
        <span className="hidden lg:inline">{label}</span><span className="lg:hidden">{short ?? label}</span>
      </button>)}
    </div>
    {tabs.map(({ id, view: View }) => <section key={id} role="tabpanel" id={`${department}-panel-${id}`}
      aria-labelledby={`${department}-tab-${id}`} hidden={active !== id}>
      {active === id && <View {...viewProps} />}
    </section>)}
  </div>;
}
