/**
 * Icons by the lucide name the step catalog stores. An explicit map, not the whole
 * icon set, so the bundle only carries the icons the editor can show.
 */

import React from 'react';
import {
  Circle,
  Combine,
  Contrast,
  Droplets,
  FlipHorizontal2,
  Grid2x2,
  Rows3,
  Scaling,
  Shrink,
  Spline,
  SunMedium,
  type LucideIcon,
} from 'lucide-react';

const ICONS: Record<string, LucideIcon> = {
  Combine,
  Contrast,
  Droplets,
  FlipHorizontal2,
  Grid2x2,
  Rows3,
  Scaling,
  Shrink,
  Spline,
  SunMedium,
};

export const StepIcon: React.FC<{ name: string; size?: number }> = ({ name, size = 13 }) => {
  const Icon = ICONS[name] ?? Circle;
  return <Icon size={size} aria-hidden />;
};
