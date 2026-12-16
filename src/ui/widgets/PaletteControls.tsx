import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Check } from 'lucide-react';
import { BUILTIN_PALETTES } from '../../core/color/palettes';

export interface PaletteControlsProps {
  /** Id of the selected palette. Falls back to the first palette when unknown. */
  value: string;
  onChange: (paletteId: string) => void;
  /** When set, shows a button that copies the selected palette into a ramp editor. */
  onEditAsRamp?: (colors: string[]) => void;
}

const PALETTE_CATEGORIES: { id: string; label: string }[] = [
  { id: 'retro', label: 'Retro Computing & Hardware' },
  { id: 'print', label: 'Risograph & Screenprint' },
  { id: 'design', label: 'Design & Modern Aesthetics' },
  { id: 'ramp', label: 'Tone Ramps' },
  { id: 'custom', label: 'Custom Palettes' },
];

export const PaletteControls: React.FC<PaletteControlsProps> = ({ value, onChange, onEditAsRamp }) => {
  const activePaletteId = value;
  const activePalette = BUILTIN_PALETTES.find((p) => p.id === activePaletteId) || BUILTIN_PALETTES[0];

  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    if (isDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isDropdownOpen]);

  const groupedPalettes = useMemo(() => {
    const groups: { category: string; label: string; palettes: typeof BUILTIN_PALETTES }[] = [];
    PALETTE_CATEGORIES.forEach((cat) => {
      const pals = BUILTIN_PALETTES.filter((p) => p.category === cat.id);
      if (pals.length > 0) {
        groups.push({ category: cat.id, label: cat.label, palettes: pals });
      }
    });
    const handled = new Set(PALETTE_CATEGORIES.map((c) => c.id));
    const remaining = BUILTIN_PALETTES.filter((p) => p.category && !handled.has(p.category));
    if (remaining.length > 0) {
      groups.push({ category: 'other', label: 'Other Palettes', palettes: remaining });
    }
    return groups;
  }, []);

  return (
    <div className="palette-subpanel" ref={dropdownRef}>
      <div className="control-row control-row-tight">
        <span className="control-label">Preset Palette</span>
      </div>

          {/* Interactive Nuancier Dropdown Trigger */}
          <button
            type="button"
            className={`palette-dropdown-btn ${isDropdownOpen ? 'active' : ''}`}
            onClick={() => setIsDropdownOpen((v) => !v)}
            title="Click to select from full palettes library"
          >
            <div className="palette-dropdown-btn-left">
              {/* Swatches Ramp */}
              <div className="palette-swatches-bar">
                {activePalette.colors.slice(0, 16).map((c, i) => (
                  <div
                    key={i}
                    className="palette-swatch-cell"
                    style={{
                      background: c,
                      width: activePalette.colors.length > 8 ? '8px' : '12px',
                    }}
                  />
                ))}
              </div>
              <span className="palette-dropdown-btn-title">
                {activePalette.name}
              </span>
            </div>

            <div className="palette-dropdown-btn-right">
              <span className="palette-count-badge">
                {activePalette.colors.length}c
              </span>
              {isDropdownOpen ? (
                <ChevronUp size={13} className="palette-chevron" />
              ) : (
                <ChevronDown size={13} className="palette-chevron" />
              )}
            </div>
          </button>

          {/* Full Categories & Swatches Nuancier Dropdown Popover */}
          {isDropdownOpen && (
            <div className="palette-dropdown-menu">
              {groupedPalettes.map((grp) => (
                <div key={grp.category} className="palette-dropdown-group">
                  <div className="palette-group-header">
                    {grp.label}
                  </div>
                  <div className="palette-group-list">
                    {grp.palettes.map((pal) => {
                      const isSelected = pal.id === activePaletteId;
                      return (
                        <button
                          key={pal.id}
                          type="button"
                          className={`palette-row-btn ${isSelected ? 'active' : ''}`}
                          onClick={() => {
                            onChange(pal.id);
                            setIsDropdownOpen(false);
                          }}
                        >
                          <div className="palette-row-left">
                            <div className="palette-swatches-bar">
                              {pal.colors.slice(0, 12).map((c, i) => (
                                <div
                                  key={i}
                                  className="palette-swatch-cell"
                                  style={{ background: c }}
                                />
                              ))}
                              {pal.colors.length > 12 && (
                                <span className="palette-swatch-overflow">+</span>
                              )}
                            </div>
                            <span className="palette-row-title">
                              {pal.name}
                            </span>
                          </div>

                          <div className="palette-row-right">
                            <span className="palette-count-badge">
                              {pal.colors.length}c
                            </span>
                            {isSelected && <Check size={11} className="palette-check-icon" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

      {activePalette && onEditAsRamp && (
        <div className="palette-action-card">
          <span className="palette-action-text">
            Copy these {activePalette.colors.length} colors into the ramp editor as customizable stops.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-block"
            onClick={() => onEditAsRamp(activePalette.colors)}
            title="Load this palette into the ramp editor as editable stops"
          >
            <Copy size={11} className="header-btn-icon" />
            Edit in ramp editor
          </button>
        </div>
      )}
    </div>
  );
};
