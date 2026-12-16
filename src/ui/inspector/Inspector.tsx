/**
 * The right sidebar (§7.3): recipes on top, then one section per pipeline stage.
 *
 * There is one inspector and one mode (§13): no BASIC / ADVANCED split. Sections
 * are openable independently — auto-collapse would hide the value a user is
 * watching while they drag another — and each remembers its state by `persistKey`.
 */

import React from 'react';

import { AccordionProvider } from '../widgets/CollapsibleSection';
import { useUiState } from '../store/appStore';
import { RecipeBar } from './RecipeBar';
import { KnobsSection } from './KnobsSection';
import { OpenEditorProvider } from './links/chainContext';
import { SourceSection } from './SourceSection';
import { AdjustSection } from './AdjustSection';
import { CanvasSection } from './CanvasSection';
import { GridSection } from './GridSection';
import { SamplingSection } from './SamplingSection';
import { ContentSection } from './ContentSection';
import { PropertiesSection } from './PropertiesSection';
import { DrawSection } from './DrawSection';
import { ChannelsSection } from './ChannelsSection';

export const Inspector: React.FC = () => {
  const message = useUiState((state) => state.message);

  return (
    <div className="rework-inspector-body">
      {message && (
        <p className="rework-alert" role="status">
          {message}
        </p>
      )}
      <OpenEditorProvider>
        <AccordionProvider autoCollapse={false}>
          <KnobsSection />
          <RecipeBar />
          <SourceSection />
          <AdjustSection />
          <CanvasSection />
          <GridSection />
          <SamplingSection />
          <ContentSection />
          <PropertiesSection />
          <DrawSection />
          <ChannelsSection />
        </AccordionProvider>
      </OpenEditorProvider>
    </div>
  );
};
