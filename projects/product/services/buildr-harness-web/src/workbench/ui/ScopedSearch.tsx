import { Button, Dropdown, Input } from 'antd';
import { DownOutlined, SearchOutlined } from '@ant-design/icons';
import './scoped-search.css';

/** Presents an input and a scope picker; the caller alone decides when to query. */
export function ScopedSearch<T extends string>({ label, placeholder, query, onQueryChange, scopeLabel, scope, options, onScopeChange, extraGroup, iconOnly = false, autoFocus, onEscape }: {
  label: string; placeholder: string; query: string; onQueryChange(value: string): void;
  autoFocus?: boolean; onEscape?(): void;
  scopeLabel: string; scope: T; options: {value: T; label: string}[]; onScopeChange(value: T): void; iconOnly?: boolean;
  extraGroup?: { label: string; options: { key: string; label: string; selected: boolean; onSelect(): void }[] };
}) {
  const extraItems = extraGroup?.options.map(item => ({ key: `extra:${item.key}`, label: item.label, onClick: item.onSelect })) ?? [];
  const current = options.find(option => option.value === scope)?.label;
  return <Input className="scoped-search" aria-label={label} placeholder={placeholder} allowClear prefix={<SearchOutlined />} value={query} autoFocus={autoFocus}
    onKeyDown={event => {
      if (onEscape && event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.stopPropagation();
        onEscape();
      }
    }}
    onChange={event => onQueryChange(event.target.value)}
    suffix={<span className={'scoped-search-picker' + (iconOnly ? ' is-icon-only' : '')} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <Dropdown trigger={['click']} placement="bottomRight" menu={{
        items: [
          ...options.map(option => ({ key: `scope:${option.value}`, label: option.label })),
          ...(extraGroup ? [{ type: 'group' as const, label: extraGroup.label, children: extraItems }] : []),
        ],
        selectable: true, selectedKeys: [`scope:${scope}`, ...(extraGroup?.options.filter(item => item.selected).map(item => `extra:${item.key}`) ?? [])],
        onClick: ({ key }) => {
          const option = options.find(item => `scope:${item.value}` === key);
          if (option && option.value !== scope) onScopeChange(option.value);
        },
      }}>
        <Button type="text" size="small" aria-haspopup="menu" aria-label={current ? `${scopeLabel}：${current}` : scopeLabel}>
          {!iconOnly && <span className="scoped-search-label">{current}</span>}<DownOutlined aria-hidden="true" />
        </Button>
      </Dropdown>
    </span>} />;
}
