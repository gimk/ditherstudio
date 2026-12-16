/**
 * How many properties follow the image, on the sheet tab and the popover title,
 * so linked state is visible without opening Drive. A formula error in any row
 * turns the badge into a warning. The dock shows the warning only (`errorsOnly`).
 */

import React from 'react';

import { useDocumentSlice, useSelectedContentId } from '../../inspector/layerEdit';
import { useDraftCount } from '../../inspector/links/formulaDrafts';
import { linkedCount } from '../../inspector/links/linkModel';

export const LinkedBadge: React.FC<{ verbose?: boolean; errorsOnly?: boolean }> = ({
  verbose = false,
  errorsOnly = false,
}) => {
  const contentId = useSelectedContentId();
  const count = useDocumentSlice((project) => linkedCount(project, contentId));
  const errors = useDraftCount('prop:');
  if (errors === 0 && (count === 0 || errorsOnly)) return null;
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
