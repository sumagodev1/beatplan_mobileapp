#!/usr/bin/env node
// Regenerates .expo/types/router.d.ts (Expo Router typed routes) without starting Metro — the same generator
// `expo start` runs. Use after adding a screen under src/app (CI / agents that never start the dev server).
const path = require('path');
const root = path.join(__dirname, '..');
const { setupTypedRoutes } = require(require.resolve('@expo/cli/build/src/start/server/type-generation/routes', { paths: [root] }));
setupTypedRoutes({ projectRoot: root, typesDirectory: path.join(root, '.expo/types'), routerDirectory: path.join(root, 'src/app'), plugin: {} })
  .then(() => console.log('typed routes regenerated'))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
