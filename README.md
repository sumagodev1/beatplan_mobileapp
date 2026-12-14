# Sumago Beatplan — Mobile app (Android + iOS)

Expo SDK 58 · React Native 0.88 · Expo Router · TypeScript strict · encrypted SQLite · i18next (English / हिन्दी / मराठी).

Architecture: [`../docs/generated/MOBILE_ARCHITECTURE.md`](../docs/generated/MOBILE_ARCHITECTURE.md)

## Requirements
- Node **22** (`nvm use` — see `.nvmrc`), npm
- Xcode (iOS) / Android Studio (Android)
- If CocoaPods fails with an encoding error: `export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`

## Run
```bash
npm install
npm run ios          # development build on the iOS simulator (mock server, no backend needed)
npm run android      # development build on the Android emulator
```
Demo login: organization `DEMO`, mobile `9876543210`, OTP `123456`.

Against the real backend: `EXPO_PUBLIC_API_MODE=live EXPO_PUBLIC_API_BASE_URL=http://<mac-ip>:3000/api/v1 npm run ios`.

## Test
```bash
npm run typecheck && npm run lint && npm test -- --coverage
APP_ID=com.sumago.beatplan.development maestro test e2e/flows   # E2E (see e2e/README.md)
```

## Build numbers and force update
`version.json` holds `version` (shown to users) and `buildNumber` (used for Android `versionCode` and iOS `buildNumber`). Before every store build:
```bash
npm run bump:build          # 1 → 2
eas build --profile production --platform all
```
Super Admin then sets per platform `minimumSupportedBuild` / `latestBuild` / `blockedBuilds` on the server. Builds below the minimum see a blocking **Update required** screen; builds below latest see a dismissible banner.

## Features in this version
- Splash with version gate (force update · recommended update · maintenance), cached for offline launch
- Language picker on first launch; switch any time in Profile; tenant terminology per language
- Org code → mobile → OTP login (secure token storage, device registration)
- Home: attendance status, today's progress, "start next visit", unsynced count
- Attendance check-in/out with location rationale; offline per tenant policy
- Today's beat with workflow-driven statuses; visit check-in, complete (outcome from masters), missed (reason)
- Customers: offline search, add customer with validation and GPS
- Sync centre: queue, failed (retry), Conflict Manager (keep server / keep mine)
- Navigation: floating 4-tab bar (Home, Today, Customers/Outlets, Sync) + drawer (Profile, Attendance, Language, security, check for updates, About, developer tools in mock mode, log out)
- Profile: language, version + build, check for updates, logout with unsynced warning, developer tools (mock mode)
