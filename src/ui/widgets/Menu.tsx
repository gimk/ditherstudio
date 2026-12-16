/**
 * A small anchored menu: a column of actions that closes on Escape, on a click
 * outside, or after a pick. The caller places it (the wrapper is `position:
 * relative`; the menu opens below it, right-aligned) and decides when it is open.
 */

import React, { useEffect, useRef } from 'react';

export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  /** A destructive or state-losing action, drawn in the danger colour. */
  danger?: boolean;
  onSelect: () => void;
}

export const Menu: React.FC<{
  items: readonly MenuItem[];
  onClose: () => void;
  /** Accessible name of the menu. */
  label?: string;
}> = ({ items, onClose, label }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const onDown = (event: PointerEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const move = (delta: number): void => {
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[(at + delta + buttons.length) % buttons.length];
    next?.focus();
  };

  return (
    <div
      ref={ref}
      className="rl-menu"
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          move(1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          move(-1);
        }
      }}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={`rl-menu-item${item.danger ? ' is-danger' : ''}`}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.icon && <span className="rl-menu-icon">{item.icon}</span>}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
};
