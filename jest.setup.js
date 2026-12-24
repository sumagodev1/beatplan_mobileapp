jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// BEATPLAN_FAKE_NOW=<ISO instant>: the whole run sees that moment as "now" (scripts/test-dates.sh). A test file may
// fix its own clock (src/testing/fixedClock.ts), which then wins.
if (process.env.BEATPLAN_FAKE_NOW) require('./src/testing/fixedClock').shiftClockTo(process.env.BEATPLAN_FAKE_NOW);
