export type PaletteCategory = 'retro' | 'print' | 'design' | 'ramp' | 'custom';

export interface ColorPalette {
  id: string;
  name: string;
  category: PaletteCategory;
  colors: string[];
}
