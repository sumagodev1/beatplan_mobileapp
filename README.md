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
Demo login: organization `DEMO`, mobile `9876543210`, OTP `123456` (or password `Demo@1234`).

### Against the real backend
Start the backend first (no Docker needed): in `../beatplan_back` run `npm run db:embedded` in one terminal, then
`npm run prisma:migrate && npm run prisma:seed && npm run dev`. Then:
```bash
EXPO_PUBLIC_API_MODE=live EXPO_PUBLIC_API_BASE_URL=http://<mac-ip>:3000/api/v1 npm run ios
```
Environment variables (`.env.example`, copy to `.env.local`): `APP_ENV`, `EXPO_PUBLIC_API_MODE` (`mock` = built-in mock
server, `live` = real backend), `EXPO_PUBLIC_API_BASE_URL`. They are read when Metro bundles, so switching only needs a Metro restart.
After any backend contract change run `npm run gen:api` (types from `../beatplan_back/docs/openapi.json` into the
committed file `src/core/api/generated.ts`); `src/__tests__/contractDrift.test.ts` fails if the app's hand-written API
types no longer match the backend contract. No new environment variables in Phase 3.

## Test
```bash
npm run typecheck && npm run lint && npm test -- --coverage
APP_ID=com.sumago.beatplan.development maestro test e2e/flows   # E2E (see e2e/README.md)
```
Status at the end of Phase 3 (2026-12-14, tag `phase-03`): typecheck and lint clean (0 errors), 302 Jest tests pass.
Nine Maestro flows are written (`e2e/flows/01…09`, including password login, forgot password, device revoked + wipe and
biometric unlock) but have not been run, because Maestro is not installed on the build Mac (see `../docs/GAPS.md`).

## Build numbers and force update
`version.json` holds `version` (shown to users) and `buildNumber` (used for Android `versionCode` and iOS `buildNumber`). Before every store build:
```bash
npm run bump:build          # 1 → 2
eas build --profile production --platform all
```
Super Admin then sets per platform `minimumSupportedBuild` / `latestBuild` / `blockedBuilds` on the server. Builds below the minimum see a blocking **Update required** screen; builds below latest see a dismissible banner.

## Features in this version
- Splash with version gate (force update · recommended update · maintenance), decided by **build number**, cached for offline launch
- Language picker on first launch; switch any time from the drawer; tenant terminology per language
- Sign-in: organization code → mobile → OTP or password (methods come from the organization's policy), OTP resend timer,
  forgot / reset password, one-time profile confirmation, optional biometric unlock (Face ID / fingerprint)
- Device registration with the organization's device limit (clear "device limit reached" screen); tokens stored only in
  Keychain / Keystore; local database encrypted (SQLCipher)
- Heartbeat on launch and resume: a revoked device is signed out (and wiped if the admin asked for a wipe); a change in
  release policy or in tenant settings (`tenantConfigVersion`) reloads them without signing in again
- Account state screens: account inactive, organization suspended / expired, channel not allowed, network retry
- Home: attendance status, today's progress, "start next visit", unsynced count
- Attendance check-in/out with location rationale; offline per tenant policy
- Today's beat with workflow-driven statuses; visit check-in, complete (outcome from masters), missed (reason)
- Customers: offline search, add customer with validation and GPS
- Sync centre: queue, failed (retry), Conflict Manager (keep server / keep mine); readable item titles and an error
  code to quote to support

### Added in Phase 3
- **Modules follow the subscription**: the beat tab and visit screen need the `visits` module, attendance needs
  `attendance`, customers need `customers`; Home, Sync, Profile and Language are always shown. Changes reach the phone
  through the heartbeat (no new sign-in).
- **Subscription not active** notice on Home. Work done offline while a module is switched off is kept "On hold" (never
  lost) and is sent automatically when the module comes back.
- **Organization branding** (logo, colours, app name) on the login screens and in the app, and the dialling code from the
  organization's country.
- **Device limit** from the plan as well as the organization's policy (the lower one wins), shown on the
  "device limit reached" screen.
- Fixed in a live test against the real backend: attendance **check-out** was rejected during sync because the payload
  differed from the server contract; the app now sends `{checkOut: true, checkOutLat, checkOutLng}` and upgrades
  check-outs that were already waiting in the queue.

## Navigation
- **Floating 4-tab bar** at the bottom: Home, Today, Outlets (customers; the word follows tenant terminology), Sync.
- **Drawer** (tap the avatar on the Home header): Profile, Attendance, Language, Security (biometric unlock, shown when the phone supports it), Check for updates,
  About, developer tools (mock mode only), Log out (warns if data is not synced yet).
- The bell on Home opens the Sync centre until notifications arrive in a later phase.

## Theme
Default look is **deep teal** (brand `#0F5C57`, hero `#0A3C39`, mint `#EBF7F6`, page `#F2F6F6`, text `#0F1F1E`), the same
as the web app (`src/ui/theme.ts`). The organization's brand colour from bootstrap overrides it, with contrast checks.
The native splash colour in the generated iOS project is still the old blue until the next native build
(`app.config.ts` is already teal; see `../docs/GAPS.md`).
