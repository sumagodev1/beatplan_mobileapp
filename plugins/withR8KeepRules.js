/**
 * Release crash on the owner's phone (round 11): "Failed to create an instance of class androidx.work.impl.WorkDatabase".
 * AGP 9 runs R8 with strict full mode for keep rules: a `-keep class * extends X` without members no longer keeps the
 * no-argument constructor, and room-runtime 2.5 / work-runtime ship exactly such rules for classes they create by
 * reflection (WorkDatabase_Impl through Room, the InputMergers by class name). Two layers, both idempotent:
 *  1. gradle.properties: android.r8.strictFullModeForKeepRules=false (the old meaning of member-less keep rules);
 *  2. proguard-rules.pro: explicit keep rules with the constructor, so the build stays right if (1) goes away.
 * Rules live between two marker lines and are rewritten as a block, so `expo prebuild` any number of times = same file.
 */
const fs = require('fs');
const path = require('path');
const { withDangerousMod, withGradleProperties } = require('expo/config-plugins');

const STRICT_KEY = 'android.r8.strictFullModeForKeepRules';
const BEGIN = '# beatplan: r8 keep rules (plugins/withR8KeepRules.js) - begin';
const END = '# beatplan: r8 keep rules - end';
/** Classes that libraries create by reflection through a no-argument constructor (see the release-library survey). */
const RULES = [
  '# Room: generated databases (e.g. androidx.work.impl.WorkDatabase_Impl) are created with Class.newInstance().',
  '-keep class * extends androidx.room.RoomDatabase { <init>(); }',
  '# WorkManager: input mergers are created by class name.',
  '-keep class * extends androidx.work.InputMerger { <init>(); }',
];

/** gradle.properties entries (Expo's parsed form): the strict-mode switch set to false, exactly once. */
function patchGradleProperties(props) {
  const rest = props.filter((p) => !(p.type === 'property' && p.key === STRICT_KEY));
  return [...rest, { type: 'property', key: STRICT_KEY, value: 'false' }];
}

/** proguard-rules.pro text with our block (replaced in place when present, appended otherwise). */
function patchProguard(src) {
  const block = [BEGIN, ...RULES, END].join('\n');
  const start = src.indexOf(BEGIN);
  if (start >= 0) {
    const endAt = src.indexOf(END, start);
    if (endAt < 0) throw new Error('withR8KeepRules: begin marker without end marker in proguard-rules.pro');
    return src.slice(0, start) + block + src.slice(endAt + END.length);
  }
  return `${src.replace(/\n*$/, '')}\n\n${block}\n`;
}

const withR8KeepRules = (config) => {
  config = withGradleProperties(config, (c) => {
    c.modResults = patchGradleProperties(c.modResults);
    return c;
  });
  config = withDangerousMod(config, [
    'android',
    async (c) => {
      const file = path.join(c.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
      const src = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const out = patchProguard(src);
      if (out !== src) fs.writeFileSync(file, out);
      return c;
    },
  ]);
  return config;
};

module.exports = withR8KeepRules;
module.exports.patchGradleProperties = patchGradleProperties;
module.exports.patchProguard = patchProguard;
module.exports.RULES = RULES;
module.exports.STRICT_KEY = STRICT_KEY;
