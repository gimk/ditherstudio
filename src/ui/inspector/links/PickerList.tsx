/**
 * A searchable, grouped, keyboard-driven list: the step catalog, the source picker
 * and the combine-mode menu are all this one component.
 *
 * It floats in a dropdown under the button that opened it, so opening it never
 * moves the cards around it. ↑/↓ move, Enter picks, Esc closes.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';

import { Dropdown } from '../../widgets/Dropdown';

export interface PickerItem {
  id: string;
  group: string;
  name: string;
  description: string;
  icon?: React.ReactNode;
  /** Shows the item dimmed and refuses the pick. The reason replaces the description. */
  disabledReason?: string;
  active?: boolean;
}

export function filterItems(items: readonly PickerItem[], query: string): PickerItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      item.description.toLowerCase().includes(needle) ||
      item.group.toLowerCase().includes(needle),
  );
}

export const PickerList: React.FC<{
  title: string;
  /** The element the dropdown hangs from: the button that opened it. */
  anchor: HTMLElement | null;
  items: readonly PickerItem[];
  searchable?: boolean;
  /** Show each item's description under its name. Off: the description is a tooltip only. */
  descriptions?: boolean;
  placeholder?: string;
  onPick: (id: string) => void;
  onClose: () => void;
}> = ({ title, anchor, items, searchable = true, descriptions = true, placeholder = 'Search…', onPick, onClose }) => {
  const [query, setQuery] = useState('');
  const visible = useMemo(() => filterItems(items, query), [items, query]);
  const firstEnabled = visible.findIndex((item) => !item.disabledReason);
  const [cursor, setCursor] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCursor(Math.max(0, firstEnabled));
  }, [query, firstEnabled]);

  useEffect(() => {
    if (searchable) searchRef.current?.focus();
    else rootRef.current?.focus();
  }, [searchable]);

  useEffect(() => {
    rootRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [cursor, visible]);

  const move = (delta: 1 | -1): void => {
    if (visible.length === 0) return;
    let next = cursor;
    for (let i = 0; i < visible.length; i += 1) {
      next = (next + delta + visible.length) % visible.length;
      if (!visible[next].disabledReason) break;
    }
    setCursor(next);
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = visible[cursor];
      if (item && !item.disabledReason) onPick(item.id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Tab') {
      event.stopPropagation();
    }
  };

  const groups: { group: string; items: { item: PickerItem; index: number }[] }[] = [];
  visible.forEach((item, index) => {
    let entry = groups.find((candidate) => candidate.group === item.group);
    if (!entry) {
      entry = { group: item.group, items: [] };
      groups.push(entry);
    }
    entry.items.push({ item, index });
  });

  return (
    <Dropdown anchor={anchor} onClose={onClose}>
      <div
        ref={rootRef}
        className="rl-picker"
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="rl-picker-head">
          <span>{title}</span>
          <button type="button" className="rl-x" title="Close" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        {searchable && (
          <input
            ref={searchRef}
            type="text"
            className="rl-picker-search"
            value={query}
            placeholder={placeholder}
            spellCheck={false}
            aria-label={`Search: ${title}`}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <div className="rl-picker-scroll" role="listbox" aria-label={title}>
          {visible.length === 0 && <p className="rl-picker-empty">Nothing matches “{query}”.</p>}
          {groups.map((entry) => (
            <div key={entry.group} className="rl-picker-group">
              <span className="rl-picker-title">{entry.group}</span>
              {entry.items.map(({ item, index }) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={index === cursor}
                  data-active={index === cursor}
                  className={`rl-picker-item${index === cursor ? ' is-cursor' : ''}${item.active ? ' is-current' : ''}`}
                  disabled={Boolean(item.disabledReason)}
                  title={item.disabledReason ?? item.description}
                  onMouseMove={() => !item.disabledReason && setCursor(index)}
                  onClick={() => onPick(item.id)}
                >
                  {item.icon && <span className="rl-picker-icon">{item.icon}</span>}
                  <span className="rl-picker-text">
                    <span className="rl-picker-name">{item.name}</span>
                    {(descriptions || item.disabledReason) && (
                      <span className={`rl-picker-desc${item.disabledReason ? ' is-reason' : ''}`}>
                        {item.disabledReason ?? item.description}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Dropdown>
  );
};
