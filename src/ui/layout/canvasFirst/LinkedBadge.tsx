/**
 * How many properties follow the image, wherever the Drive step is named (dock,
 * sheet tab, popover title), so linked state is visible without opening it. A
 * formula error in any row turns the badge into a warning.
 */

import React from 'react';

import { useDocumentSlice } from '../../inspector/layerEdit';
import { useDraftCount } from '../../inspector/links/formulaDrafts';
import { linkedCount } from '../../inspector/links/linkModel';

export const LinkedBadge: React.FC<{ verbose?: boolean }> = ({ verbose = false }) => {
  const count = useDocumentSlice(linkedCount);
  const errors = useDraftCount('prop:');
  if (count === 0 && errors === 0) return null;
  const title =
    errors > 0
      ? `${errors} formula${errors === 1 ? ' has an error' : 's have errors'}`
      : `${count} ${count === 1 ? 'property follows' : 'properties follow'} the image`;
  return (
    <span className={`cf-badge${errors > 0 ? ' is-error' : ''}`} title={title}>
      {errors > 0 ? '!' : count}
      {verbose && errors === 0 && <span className="cf-badge-word"> linked</span>}
    </span>
  );
};
