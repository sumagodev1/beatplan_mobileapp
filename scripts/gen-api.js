#!/usr/bin/env node
// Regenerates typed API definitions from the backend OpenAPI (BUILD_GUIDE E.7).
const { existsSync } = require('fs');
const { execSync } = require('child_process');
const path = require('path');
const spec = path.resolve(__dirname, '../../beatplan_back/docs/openapi.json');
if (!existsSync(spec)) {
  console.log(`[gen:api] ${spec} not found yet — start/build beatplan_back first. Skipping.`);
  process.exit(0);
}
execSync(`npx --yes openapi-typescript "${spec}" -o src/core/api/generated.ts`, { stdio: 'inherit' });
