/**
 * "More": the closed area under a step that holds its optional settings
 * (Phase 5b). The main controls of a step stay above it; everything a first-time
 * user can ignore goes inside.
 *
 * Open or closed is remembered per `persistKey` in localStorage: UI state, not
 * document state (§7.3), so it is never undone and never saved in a project.
 */

import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';

export interface MoreProps {
  /** Short title, e.g. "Sampling and placement". */
  label: string;
  /** One line shown while closed: what is inside, e.g. "offset, jitter, seed". */
  summary?: string;
  /** localStorage key for the open state. */
  persistKey: string;
  /** A count shown beside the label, open or closed: how many items are inside. */
  count?: number;
  /** Open on first use. Default false. */
  defaultOpen?: boolean;
  children: React.ReactNode;
}

const STORAGE_PREFIX = 'dither-rework:more:';

function readOpen(key: string, fallback: boolean): boolean {
  try {
    const value = window.localStorage.getItem(STORAGE_PREFIX + key);
    return value === null ? fallback : value === '1';
  } catch {
    return fallback;
  }
}

export const More: React.FC<MoreProps> = ({ label, summary, persistKey, count, defaultOpen = false, children }) => {
  const [open, setOpen] = useState(() => readOpen(persistKey, defaultOpen));
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(STORAGE_PREFIX + persistKey, next ? '1' : '0');
    } catch {
      // Private mode: the state lasts for the session only.
    }
  };
  return (
    <section className={`step-more${open ? ' is-open' : ''}`}>
      <button type="button" className="step-more-toggle" aria-expanded={open} onClick={toggle}>
        <span className="step-more-label">{label}</span>
        {count !== undefined && <span className={`step-more-count${count === 0 ? ' is-zero' : ''}`}>{count}</span>}
        {!open && summary && <span className="step-more-summary">{summary}</span>}
        <ChevronRight size={14} className="step-more-chevron" aria-hidden="true" />
      </button>
      {open && <div className="step-more-body">{children}</div>}
    </section>
  );
};
