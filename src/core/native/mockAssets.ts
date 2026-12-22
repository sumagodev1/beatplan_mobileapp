/**
 * Bundled test files for the simulated camera / signature / document (Developer tools "Simulated device", simulator
 * camera). Copied by expo-asset to a local file the upload pipeline can read.
 */
import { Asset } from 'expo-asset';
import type { MockFileResolver } from './mocks';

const FILES = {
  photo: require('../../../assets/mock/mock-photo.jpg'),
  signature: require('../../../assets/mock/mock-signature.png'),
  document: require('../../../assets/mock/mock-photo.jpg'),
} as const;

export const assetMockFiles: MockFileResolver = async (kind) => {
  const a = Asset.fromModule(FILES[kind]);
  await a.downloadAsync();
  return a.localUri ?? a.uri;
};
