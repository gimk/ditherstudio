import { describe, expect, it } from 'vitest';

import { urlWithoutShare } from './exportActions';

describe('urlWithoutShare', () => {
  it('drops the share parameter and keeps the rest', () => {
    expect(urlWithoutShare('https://x.test/app/?s=1.abc&keep=1#h')).toBe('/app/?keep=1#h');
    expect(urlWithoutShare('https://x.test/?s=1.abc')).toBe('/');
    expect(urlWithoutShare('https://x.test/')).toBe('/');
  });
});
