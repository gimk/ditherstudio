import { describe, expect, it } from 'vitest';

import { exportFileName } from './fileName';

describe('exportFileName', () => {
  it('uses ascii-yyyymmdd-hhmm.ext in local time, zero padded', () => {
    expect(exportFileName('png', new Date(2026, 0, 5, 7, 3))).toBe('ascii-20260105-0703.png');
    expect(exportFileName('.zip', new Date(2026, 11, 16, 20, 45))).toBe('ascii-20261216-2045.zip');
  });
});
