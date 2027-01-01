# Sumago Beatplan — Mobile app (Android + iOS)

Expo SDK 58 · React Native 0.88 · Expo Router · TypeScript strict · encrypted SQLite · i18next (English / हिन्दी / मराठी).

**Status.** Phase 10 (the complete phone app) is built and reviewed; the tag `phase-10` marks its final version.
Next: Phase 11 (Insights). A new developer starts with [docs/HANDOVER.md](docs/HANDOVER.md).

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

**Build the development app again after pulling Phase 10.** Phase 10 added native packages (camera, notifications,
background tasks, maps and others). A development app made before Phase 10 stops at the start with a missing native module.
Run `npm run ios` or `npm run android` again; Metro alone is not enough. If the local `android/` folder is older than
Phase 10, run `npx expo prebuild` first.

Metro uses port 8081 unless you say otherwise. On the build Mac 8081 belongs to another project, so use 8082:
`npm run ios -- --port 8082`, later `npx expo start --dev-client --port 8082`.

### Against the real backend
Start the backend first (no Docker needed): in `../beatplan_back` run `npm run db:embedded` in one terminal, then
`npm run prisma:migrate && npm run prisma:seed && npm run dev`. Then:
```bash
EXPO_PUBLIC_API_MODE=live EXPO_PUBLIC_API_BASE_URL=http://<mac-ip>:3000/api/v1 npm run ios
```
On the simulator you can also use `http://localhost:3000/api/v1`; test photos and test positions work only then (see below).

Environment variables (`.env.example`, copy to `.env.local`): `APP_ENV`, `EXPO_PUBLIC_API_MODE` (`mock` = built-in mock
server, `live` = real backend), `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_BG_LOCATION`, `EXPO_PUBLIC_PUSH`,
`EXPO_PUBLIC_MAP_PROVIDER`, `EXPO_PUBLIC_MAP_TILE_URL`, `GOOGLE_MAPS_ANDROID_API_KEY` (needed only when the native app is built). They are read when Metro bundles, so switching only needs a Metro restart.

Made-up evidence never goes to a real server (P10-MS22, `src/core/native/registry.ts`). With `EXPO_PUBLIC_API_MODE=live`
the first two rows are allowed only when **both** hold (`src/core/native/simulationPolicy.ts`): a development build
(`__DEV__`), and an API host that is this computer: `localhost`, `127.0.0.1`, `[::1]`, or `10.0.2.2` on an Android
emulator. So selfies and visit photos can be tested on a simulator with `EXPO_PUBLIC_API_BASE_URL=http://localhost:3000/api/v1`,
not with `http://<mac-ip>:3000`. Such photos are named `simulated-photo.jpg` (the file contract has no other field for it)
and such positions carry `isMock: true` (a policy that blocks mock locations acts on them). Everywhere else, staging and
release builds included:

| Switch / device | Against any other live API |
|---|---|
| `EXPO_PUBLIC_BG_LOCATION=mock` | refused: tracking is "not available", with the reason on Home, the tracking card, the Permission centre and in the Metro / device log; no other provider takes over |
| Camera on a simulator | refused (it would send the bundled test photo): "This device has no camera"; the photo library works. A selfie, which only the camera may take, needs a phone there |
| Developer tools › "Simulated device" | not offered and has no effect; a build without the native modules stops with a clear message |
| `EXPO_PUBLIC_PUSH=mock`, or `expo` without `EAS_PROJECT_ID` | allowed: the token is not evidence and is registered openly as provider `MOCK` (the server sends such pushes to its own mock) |
| Foreground location | no switch: always the phone's own position (a simulator gives the position set in the simulator) |
| `EXPO_PUBLIC_MAP_PROVIDER` | only draws; it sends nothing |

Maps (D-20, `src/core/map/provider.ts`): `EXPO_PUBLIC_MAP_PROVIDER` = `osm` (OpenStreetMap tiles, development default),
`native` (Apple Maps on iOS, Google Maps on Android) or `none` (lists only, default outside development). Production with
`osm` needs its own `EXPO_PUBLIC_MAP_TILE_URL`. Android draws any map with the Google Maps SDK, so it needs the owner's
`GOOGLE_MAPS_ANDROID_API_KEY` at prebuild and a rebuild; without it Android shows the lists. Changing `app.config` values
or these variables needs a Metro restart.
After any backend contract change run `npm run gen:api` (types from `../beatplan_back/docs/openapi.json` into the
committed file `src/core/api/generated.ts`); `src/__tests__/contractDrift.test.ts` fails if the app's hand-written API
types no longer match the backend contract. `npm run gen:api` also writes `src/core/api/authzSeed.generated.ts` from
`../beatplan_back/docs/authz-seed.json` (permission gates, sync gates, mobile menu, location-disclosure version), so the
app and its mock server use the server's own keys. Since Phase 6 it also copies the shared **form engine**
(`../beatplan_back/packages/form-engine/src/**` and `fixtures/*.json`, version 1.2.1) verbatim into
`src/generated/form-engine/` and records a SHA-256 of every file in `src/generated/form-engine.manifest.json`; the
drift test fails when the backend engine changed and `gen:api` was not re-run. Never edit the copy by hand (see
`../docs/generated/FORM_ENGINE.md`). If the backend folder next to this
one is on another commit, set `BEATPLAN_BACK_DIR=/path/to/beatplan_back` for `gen:api` and for the tests. The test that
compares the list of notifications runs only when this variable is set.
For a real phone against a local backend, the backend's `API_PUBLIC_URL` must be an address the phone can reach (e.g.
`http://<mac-ip>:3000`), because photo / file upload links come from the server.

Navigate (`src/core/map/navigate.ts`): opens the phone's own map app at the customer's saved position. It needs no map key.

## Test
```bash
npm run typecheck && npm run lint && npm test -- --coverage
npm run test:dates                                              # the whole Jest run at 9 dates and times (3 to 5 minutes each)
BEATPLAN_FAKE_NOW=2027-01-17T06:30:00Z npm test                 # one run at a moment you choose
APP_ID=com.sumago.beatplan.development maestro test e2e/flows   # E2E (see e2e/README.md)
```
`test:dates` covers a weekday, a Sunday, 25 December, the change of the year, and 00:10, 00:30 and 23:30 India time. **It
belongs to every complete run**: `npm test` alone shows only the hour at which it is started (on 2026-12-30 six suites
turned out to depend on it). A test that needs a certain hour sets its clock before the app is loaded (see
`src/__tests__/p11Gaps.test.tsx`), and is not left out at the others.

Status at the end of Phase 10 (2026-12-24, `a7d3bd0`): **3051 Jest** tests in 147 suites pass, run twice and at 8 dates. The mobile tester ran the
app on the iOS simulator against the real backend: `../docs/generated/PHASE10_TEST_REPORT.md` (round 1) and
`../docs/generated/PHASE10_TEST_REPORT2.md` (round 2 and later).

**Known limits (code review H1):**
- A check-in refused because its id could not be used (an older build sent the id of the server's row of the day) is
  sent again once under a new id — only on the same organization day. After midnight the server refuses it as a closed
  day (`DAY_CLOSED`); the Sync centre then asks for an attendance correction with the phone's times.
- Location points of a day whose check-in is not on the server stay on the phone while that check-in waits, or while a
  correction with a check-in time is possible, pending or approved but not pulled yet — at most the server's retention
  (`rawRetentionDays`, default 90 days) and the buffer cap (20 000 points). They go once the server's day with a check-in
  for that date reaches the phone (the attendance pull brings an approved correction's day). After a rejected or
  cancelled correction, or when none was asked for, they wait as long as a new request is allowed (policy
  `attendance.correctionWindowDays`, default 7 days). After that they are sent and the server drops them.
- Positions recorded after the check-out are never kept or sent, also when the server has not accepted the check-out.
  Positions recorded before it are still sent. Exception: a
  check-out refused as earlier than something already recorded that day (`BEFORE_LAST_EVENT`) leaves the day open. Known
  fault: with a phone clock behind by more than the time worked, tracking can start again (`../docs/GAPS.md`, first fix
  of Phase 11).
- When the server has an earlier check-out than the phone, the Sync centre shows both times. The person asks for a
  correction or keeps the server's time; nothing is removed without a confirmation.
- A visit action waits only for the check-in of its own day still on the phone (the Sync centre says which one); a visit
  refused because the day had no check-in or was checked out goes again by itself once a day on the server covers it,
  or once the organization stops requiring attendance — once per day and check-in/check-out times.
- A correction's check-out not later than its check-in is taken as the next day (night shift, shown "next day"); a time
  that has not come yet cannot be asked for.
- A day marked present by a correction without times takes no check-in from the phone (`MARKED_BY_CORRECTION`): the
  phone's times go into a correction request instead.

**Not proven:** the 35 Maestro flows (`e2e/flows/`) are written but have never been run, because Maestro is not installed
on the build Mac. Real camera, QR scan, GPS, push through Apple or Google, battery use, small phones, Android and a full
day of background tracking were not tested on a device. The last change (`a7d3bd0`, the exception for an early check-out
above) was tested by Jest only, not on the simulator.

End of Phase 9 (2026-12-22, `46c5097`; full report
`../docs/generated/PHASE9_TEST_REPORT.md`): typecheck clean, lint 0 errors, **1282 Jest** tests in 67 suites pass (run
twice), coverage 87.0 % lines overall (sync 97.8 %, field-work plumbing 96.5 %), `contractDrift.test.ts` 82/82 against
backend `80324c8` with no tolerance, `expo-doctor` 20/20. The mobile tester ran the Phase 9 cases on the iOS simulator
against the real backend (attendance first, unplanned visit with a purpose, completion rules, evidence upload, refusals
that can never succeed, notifications in three languages, approvals with facts, logout wipe) and the fixes were
re-tested.

End of Phase 8 (2026-12-21, branch `phase-08-planning` `bbe5819`): typecheck and lint
clean, **1055 Jest** tests in 61 suites pass (run twice), including `contractDrift.test.ts` against backend `2c5ce05`
with no tolerance (`src/core/api/generated.ts` carries the same openapi-sha256) and the Phase 8 pure, mock-server,
outbox and screen tests (plans, targets, issues, plan approvals); `expo-doctor` 20/20. The mobile tester ran Phase 8 end
to end on the iOS simulator against the real backend (week plan, missed offline, change request, send my weekly plan,
manager approval, targets, issues) — all pass.

End of Phase 7 (2026-12-17): typecheck and
lint clean, 927 Jest tests pass (run twice) (including `contractDrift.test.ts` against backend `d7a8cff` with no pending fields,
the duplicate-detection parity vectors shared with the backend, the Phase 7 outbox paths and screens), `expo-doctor`
20/20. The mobile tester ran the Phase 7 cases on the iOS simulator against the real backend (customers, duplicate
resolution, My beats, profile correction, work calendar, Hindi / Marathi). (End of Phase 6: 723 Jest tests. End of
Phase 5: 460. End of Phase 4: 416.)
Maestro flows: 01–21 come from Phases 2 to 9, 22–35 from Phase 10. The list is in `e2e/README.md`; run them with
`npm run test:e2e` once Maestro is installed (`../docs/GAPS.md`).

## Builds (EAS, Phase 10)
Profiles in `eas.json` (no secrets; only public env):

| Profile | What it is | API | Push | Script |
|---|---|---|---|---|
| `development` | dev client, internal | mock | mock | `npm run build:dev:android` |
| `development-simulator` | same, iOS simulator build | mock | mock | `npm run build:dev:ios` |
| `preview` | internal APK / ad-hoc iOS, staging | live (`EXPO_PUBLIC_API_BASE_URL` placeholder — set the real one in EAS env) | FCM / APNs | `npm run build:preview` |
| `production` | store builds (Android app bundle), build number only from `version.json` | live (https required, set in EAS env) | FCM / APNs | `npm run build:prod` |

Owner inputs (EAS secrets / env, never in git): `EAS_PROJECT_ID` (Expo push tokens; absent → push stays MOCK),
`GOOGLE_SERVICES_JSON` / `GOOGLE_SERVICE_INFO_PLIST` (EAS file secrets; absent → nothing is added),
`EXPO_PUBLIC_API_BASE_URL` for preview / production, and `submit.production` (`ascAppId`,
`serviceAccountKeyPath` are `OWNER_SETS_…` placeholders). `app.config.ts` refuses a production build without an
`https://` API. No OTA updates (`updates.enabled: false`): force update stays build-number based. Store texts for the
background-location declaration and App Store review: [`docs/STORE_DISCLOSURES.md`](docs/STORE_DISCLOSURES.md).

**Google Maps key for production Android (P11-MAP9).** Every production Android build carries the owner's Google Maps
key (the `production` profile sets `EXPO_PUBLIC_MAP_PROVIDER=native`: Google Maps on Android, Apple Maps on iOS).
The key never goes into the repository, `eas.json` or a committed `.env` file. Put it into the build as a protected
variable of the EAS project: `eas env:create --environment production --name GOOGLE_MAPS_ANDROID_API_KEY --visibility sensitive`
(paste the value when asked, not on the command line), or the same variable in the Expo dashboard (Project → Environment
variables, visibility *Sensitive*). *Sensitive* and not *Secret*, because `eas build` reads `app.config.ts` on your computer
first and cannot read secret variables there; the key can be read in the finished app anyway, and its restriction to the
package and SHA-1 in the Google console protects it. `EXPO_PUBLIC_API_BASE_URL` must not be *Secret* either, for the same
reason. For a local release build, export the key into the build shell from a file only the owner can read, without
printing it. A production Android build without it stops with a message naming `GOOGLE_MAPS_ANDROID_API_KEY` (never a
value) — the app would otherwise ship without a map: in the Android step of `expo prebuild`
(`plugins/withAndroidMapsKeyCheck`), on EAS's Android machines, and when Gradle reads the config. Reading the config alone
and an iOS build never stop for it. Only `EXPO_PUBLIC_MAP_PROVIDER=none` (no map on purpose) builds Android without it.
Development, test and staging builds need no key (Android then shows the lists). The key goes only into the Android
manifest (`android.config.googleMaps.apiKey`, which Expo leaves out of the public config and of the `app.config` inside the
app); it is never an option of a config plugin, because plugin options are public. Anybody can still read it from the
APK's manifest, so the console restriction below is what protects it. In the Google Cloud console the key is
restricted to the Maps SDK for Android and to the app's package `com.sumago.beatplan` with the store signing
certificate's SHA-1 (Play App Signing shows it).
The build scripts are not run in CI (they need an Expo account); CI runs typecheck, lint, Jest (including the
`app.config` / `eas.json` snapshot tests in `src/__tests__/appConfig.test.ts`) and `expo-doctor`.

### When a release build counts as "checked"
A release build (minified by R8) can crash where a debug build runs: in Phase 11 the release APK closed at every start,
before any JavaScript, because R8 removed a constructor WorkManager creates by reflection. So a release build is
**checked** only when, on a real device or an emulator, it is:
1. installed (`adb install -r …apk`), and
2. started, and **still running after 60 seconds** (`adb shell pidof <package>` gives a process id),
3. signed in (organization code, mobile number, password),
4. **one attendance check-in** done,
5. and `adb logcat -d -b crash` plus `adb logcat -d | grep -E "FATAL|AndroidRuntime"` show **no FATAL** for the app.

A green Gradle build or a passing Jest run alone is not "checked". The R8 settings this needs come from
`plugins/withR8KeepRules.js` (`android.r8.strictFullModeForKeepRules=false` and keep rules with constructors for Room
databases and WorkManager input mergers), so `expo prebuild` / EAS always produce them.

## Build numbers and force update
`version.json` holds `version` (shown to users) and `buildNumber` (used for Android `versionCode` and iOS `buildNumber`). Before every store build:
```bash
npm run bump:build          # raises buildNumber by one (it is 2 at the end of Phase 10)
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

### Added in Phase 4 (roles, permissions, data scope)
- **Menus and screens follow the person's permissions** from the server (bootstrap `navigation` and `permissions`): a tab
  or button the person may not use is not shown; the bottom bar keeps at most 4 tabs, extra items go to the drawer.
- **Who may use the app**: a role without mobile access gets a clear "your role does not include mobile access" screen
  at sign-in; if a role loses the mobile channel during a session the person is signed out with an explanation, and any
  unsynced work is kept and counted.
- **Permission removed while offline work is waiting**: the work is not lost. It stays in the Sync centre under Issues
  as "waiting for permission" (with an "ask your admin" hint) and is sent automatically, with the same operation id, once
  the permission is given back. Changes arrive with the heartbeat, no new sign-in needed.
- **Data scope**: a manager's phone downloads only the team's customers, visits and attendance; moving people between
  managers triggers one safe full re-download.
- **Location disclosure**: a full-screen explanation after profile confirmation, before the first field action. "Not
  now" keeps viewing and syncing; a field action asks again. The accepted text version comes from the server and the
  acceptance is queued when offline.
- **Policies** (attendance, visits, GPS, devices) come resolved for the person (organization → role → employee) in
  bootstrap.
- Bootstrap and profile, including permissions and policies, are stored in the encrypted database, not in plain storage.
- The server now tells the phone not to cache any API answer (`Cache-Control: no-store`).

### Added in Phase 5 (hierarchy position)
- **My position** on the Profile screen: level, node and the full path from the top (for example India → West Zone →
  Maharashtra → Nashik Area → Nashik Team 1) for the reporting tree, and the territory when the person has one. It
  comes from bootstrap / `/auth/me` (`hierarchy` summary), is stored in the encrypted database and works offline; the
  card shows when it was fetched. People not yet placed see "Not placed yet". There is no tree download or tree screen
  on the phone in this phase.
- **Moves show up without signing in again**: the heartbeat also runs on the one-minute foreground tick, so when an
  admin moves the person the new position (and the new team scope) arrives within about a minute.
- **Account deactivated**: if an admin deactivates the person, the next call answers `ACCOUNT_INACTIVE`; the app shows
  a clear "account deactivated" notice and ends the session; the phone is not wiped and unsynced work stays
  in the encrypted database.
- The built-in mock server's tree mirrors the backend's DEMO seed, and the position summary is validated when it
  arrives.

### Added in Phase 9 (field-work plumbing; the field screens came in Phase 10)
Phase 9 built the field-work server and web screens. The phone got everything underneath, and Phase 10 added the
screens (see `../docs/generated/MOBILE_ARCHITECTURE.md` §7):
- **Tracking consent**: the location disclosure screen also shows what is tracked and asks for consent to the current
  version from the server; review it later from Profile.
- **Notifications** (drawer › Notifications): inbox with unread badge, mark read, saved list offline, text in the phone's
  language; a notification opens the matching screen (plan submissions open the approvals inbox). The phone tells the
  server the person's language so push / SMS use it; the push token is registered with the mock provider.
- **Evidence files**: photos, signatures and documents are referenced in the record at once and uploaded after it
  (presign → upload → complete), only to the address the server gives; they wait while a module is off; logout with
  wipe deletes them from the phone.
- **Sync of the new records**: attendance corrections, leave requests, tasks (incl. escalation) and expense claims travel
  through the outbox; pulled tasks, claims and leave are stored on the phone. Every push carries the phone clock so the
  server can correct a wrong clock.
- **Attendance and visits**: check-in / out send accuracy and fake-GPS flags; a visit cannot be started before
  attendance check-in (same rule as the server); unplanned visits ask for a purpose; the Complete form warns about the
  purpose's photo / signature / duration rules from the server's `visitRules`; record flags show as readable labels.
- **Refusals that can never succeed** (for example "check in to attendance first", "too far from the customer") show the
  reason, hide Retry and can be removed together with the changes waiting on them; blocks that can be lifted stay
  queued and are sent later.
- **Approvals** show leave type, period, amount, purpose and due time in words and in the organization's date format.

### Added in Phase 8 (plans, targets, exceptions, issues)
- **My week plan** (drawer › Plans, `src/app/(app)/plans.tsx`): the person's weekly and daily plans, available offline
  (sync dataset `plans`), with source badges (planned, carried forward, reassigned, rescheduled) and each visit's
  history; **My next plans** with status, waiting work and stops per day; a week summary (planned / done / missed /
  pending / carried / adherence, online).
- **Send for approval**: a draft weekly plan can be sent from the phone when the person's role allows it (online only).
- **Change requests** on an approved plan (`plan-change.tsx`): add, remove or move visits on working days; the manager's
  decision and note come back with the next sync.
- **Missed visits offline**: the reason comes from the organization's list; "Other" needs a remark (rule from the list's
  data). Visit detail shows where moved work went.
- **My targets** (`targets.tsx`): achievement per target type, colours at 100 % / 75 %, last copy offline with "as of".
- **Issues** (`issues/`): raise an issue to the manager, boxes All / Raised by me / With me, replies, actions; online.
- **Managers**: plan and plan-change requests in the approvals inbox with a summary of visits per day or the changed
  lines, the period in the organization's date format; a team member's visit is read-only (Home and Today list only my
  own visits).
- Location capture shows "Getting location…" and lets the person continue without location after a few seconds when
  the step does not need GPS.

### Added in Phase 7 (customers, beats, calendar, profile)
- **Customers**: list with verification badges, detail (profile, contacts, beats, visits on the phone), add / edit with
  GPS and its accuracy (weak-GPS hint and contact limit from the organization's policy), class A / B / C with its
  default visit frequency, custom fields — all offline.
- **Duplicate check offline** (same phone / tax ID / code, or a similar name within 200 m; the same rules as the
  server). A server "possible duplicate" is never lost: Sync › Issues offers "use existing" (queued work is moved to the
  existing customer) or "create with a reason". A similar customer the person may not see is shown without details.
- **My beats**: the beats the person (or their team) covers on a day, with the stops in order, worked out offline from
  the dated assignment windows; holiday and weekly-off banner from the work calendar.
- **Work calendar** and organization formats (date, 12 / 24-hour clock, km / mi) from bootstrap; **profile
  confirmation** can flag a correction request.
- Customers that leave the person's list are removed from the phone; unsent changes to them stay visible in Sync ›
  Issues. Unplanned visits start from customer detail; visit actions send the position.
- A module switched off by the organization shows "off for your organization", never "subscription not active".

### Added in Phase 10 (complete mobile app)
- **Native layer** (`src/core/native/`): location, background location, camera, image processing, documents,
  signature, files, push and device info behind interfaces, each with a mock (Jest, simulator without hardware,
  Developer tools "Simulated device"). **Permission centre** with rationale, settings path and "revoked" warnings.
- **Field work**: start field work after check-in (selfie by policy), breaks, background tracking with a GPS buffer sent
  every 15 minutes or at 200 points, also when the app is not running (batches ≤ 500, idempotent), own day map / list; tasks, expenses (receipts, distance), leave, attendance corrections;
  visit evidence (photos, signature, documents); customer shop photos; every file listed in the Sync centre with its
  state and Retry.
- **Forms and records**: the dynamic form renderer covers all field types; custom entity records and form submissions
  work offline through the outbox (drafts survive a kill). The form of a visit purpose opens inside Complete, with an
  optional follow-up visit or task. **My submissions** lists what the person sent and what still waits.
- **Plan my day** (`day-plan.tsx`): with the permission `plan.own.create` a person plans a day, sends it for approval and
  takes it back. A plan that was refused or cancelled says why and who decided.
- **Home and customers**: cards for due tasks, claims, leave balance, team and approvals; customer photos and activity;
  offline search by name, code, address and phone as typed.
- **Conflicts**: one answer (keep mine or keep server copy) settles a record, also with several later offline edits.
- **Manager** (online, hidden without a team): team live with filters, a person's day (attendance, visits, tasks,
  exceptions) with join / leave a joint visit, team map (always with a list; Android shows only the list until the owner provides a Google key) and timeline, exceptions
  with actions and replanning after an absence, team tasks (create, reassign, return, close, comment), approvals boxes
  (for me, delegated, my requests with Cancel, decided by me), comment / delegate, bulk approve or reject (≤ 50, one
  kind), delegating my approvals for a date range.
- **Push and deep links**: every notification of the server catalogue opens its screen (or the inbox), after a
  session, lock and gate check and a server re-check of the notification; a push for another person on the phone
  opens nothing; silent hints refresh permissions, configuration, the team and approvals; in-app toast in the
  foreground; app badge = unread count; notification permission asked from a Home card after sign-in.
- **Settings**: theme (phone / light / dark), language, notification channels per event (mandatory ones locked),
  quiet hours, privacy, device info.

### Added in Phase 6 (forms, masters, terminology, approvals)
- **Form renderer** driven by the organization's published forms and the same form engine as the server and the web
  (`src/ui/forms/FormRenderer.tsx`, engine through `src/core/forms/engine.ts`): text, long text, number, decimal,
  currency, date, time, dropdown, radio, checkbox, multiselect, rating, section, calculated and master lookups;
  conditions, required-if, read-only-if, calculated values and cross-field rules work offline. Fields can depend on the
  person's roles and on the channel (`MOBILE`). Errors are shown in English, Hindi and Marathi. Other field types (photo,
  file, signature, geo, date-time, repeat, entity lookup) came with Phase 10.
- **Date and time pickers** of the app itself, kept on purpose (decision P10-MF51: they follow the app's language and the
  organization's calendar; the installed native picker is unused), written in JavaScript (calendar with en / hi / mr month and day names, hour and minute
  picker); typing the value stays possible.
- **Masters and terminology** arrive with sync pull (dependent lists filter by their parent) and are refreshed when the
  organization's configuration version changes; the organization's own words (e.g. "Outlet") are used across the app.
- **Approvals inbox** (`src/app/(app)/approvals`): requests waiting for the person (also as a delegate) with the record
  shown read-only as submitted; **approve, reject or return** with a reason (required for reject / return). Decisions
  are **online only** (buttons disabled offline with an explanation); a retry after a lost answer re-uses the same
  operation id so nothing is applied twice; if someone else decided first, the screen explains and reloads. Decisions
  left in the queue by an older build are dropped with a visible note, never sent silently.
- The organization's time zone (`tenant.timezone`) decides "today" for forms.

## Navigation
- **Floating 4-tab bar** at the bottom: Home, Today, Outlets (customers; the word follows tenant terminology), Sync —
  each shown only when the person's permissions and the plan's modules allow it (menu from the server).
- **Drawer** (tap the avatar on the Home header): Profile, Attendance, Language, Security (biometric unlock, shown when the phone supports it), Check for updates,
  About, developer tools (mock mode only), Log out (warns if data is not synced yet).
- The bell on Home opens the notifications inbox; Settings is in the drawer.

## Theme
Default look is **deep teal** (brand `#0F5C57`, hero `#0A3C39`, mint `#EBF7F6`, page `#F2F6F6`, text `#0F1F1E`), the same
as the web app (`src/ui/theme.ts`). The organization's brand colour from bootstrap overrides it, with contrast checks.
The native start screen uses the same teal (`app.config.ts`).
