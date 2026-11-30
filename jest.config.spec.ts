import baseConfig from './jest.config';
import unitConfig from './jest-unit-config';

describe('jest config', () => {
  it('[C1] caps the Jest workers at 4 in jest.config.ts', () => {
    expect(baseConfig.maxWorkers).toBe(4);
  });

  it('[C2] keeps the cap of 4 workers in the unit run config', () => {
    expect(unitConfig.maxWorkers).toBe(4);
  });
});
