import { webcrypto } from 'node:crypto';
import vector from '../../../../backend/test/manifest-vector.json';
import { canonicalHash, canonicalJson } from './canonical-json';

describe('canonical hashing', () => {
  beforeEach(() => vi.stubGlobal('crypto', webcrypto));
  afterEach(() => vi.unstubAllGlobals());
  it('matches the backend UTF-8 mutation and manifest vectors', async () => {
    expect(await canonicalHash(vector.input)).toBe(vector.requestHash);
    expect(await canonicalHash(vector.manifest)).toBe(vector.manifestHash);
  });
  it('rejects values that are not JSON', () => {
    expect(() => canonicalJson({ missing: undefined })).toThrow(TypeError);
  });
});
