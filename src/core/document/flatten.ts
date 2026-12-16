/**
 * Flatten the project's grid stack into the flat layer list consumed by the
 * engine, renderer, exporters and inspect.
 */

import type { Layer, Project } from './types';

export function flattenGrids(project: Project): Layer[] {
  const out: Layer[] = [];
  for (const grid of project.grids) {
    for (const content of grid.contents) {
      out.push({
        id: content.id,
        name: content.name,
        visible: grid.visible && content.visible,
        opacity: content.opacity,
        blend: content.blend,
        grid: grid.grid,
        sampling: grid.sampling,
        content: content.content,
        props: content.props,
        order: content.order,
        innerBlend: content.innerBlend,
      });
    }
  }
  return out;
}
