# Store disclosures — Sumago Beatplan (PHASE10_CONTRACT §2.6)

Texts for the Google Play and App Store reviews. **Submitting them is owner work** (store accounts — `../../docs/GAPS.md`).
They describe what the app does in this build; keep them in step with `app.config.ts` (permissions, usage texts,
privacy manifest) and with the in-app location disclosure (server-versioned, shown before any tracking).

## Google Play

### Background location permission declaration
**Feature that uses background location:** Field-work tracking during working hours.

**Description (for the declaration form):**
> Sumago Beatplan is a field-force app used by employees of organizations that manage sales and service visits. When
> the employee's organization turns on field-work tracking and the employee has agreed to it in the app, Beatplan
> records the device location in the background only between the employee's check-in and check-out, inside the
> organization's working hours. The location is used to show the employee's route and visit coverage to their manager
> and to verify attendance and customer visits. A persistent notification is shown while tracking runs. Tracking stops
> at check-out, at the end of working hours, when the employee withdraws consent, or when the organization turns it
> off. Location is never used for advertising and is never sold or shared with third parties.

**Video (required by Play):** record on a test device: sign in (DEMO) → prominent disclosure screen (what is
tracked, when, who sees it) → "Agree" → OS permission prompt "Allow all the time" → check-in → start field work →
the foreground-service notification → check-out → tracking stops.

**Prominent disclosure (in-app, before the OS prompt):** the location-disclosure screen (`/(app)/location-disclosure`),
text and version from the server; the person can choose "Not now".

### Foreground service type
`FOREGROUND_SERVICE_LOCATION` — the background location updates of the field-work tracker (expo-location task). The
notification names the app and says tracking is on during working hours.

### Permissions not requested
No `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO` (the system photo
picker needs none), no `RECORD_AUDIO`, no `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` (the permission centre opens the
battery-optimisation settings screen for the person to decide).

### Data safety form
| Data | Collected | Shared | Purpose | Optional |
|---|---|---|---|---|
| Precise location | Yes | No | App functionality (attendance, visit verification, field-work tracking when enabled) | Tracking is optional per organization and needs consent; visit / attendance location per policy |
| Photos | Yes (only those the person takes or picks) | No | App functionality (visit evidence, receipts, selfies when the organization requires them) | Per policy |
| Name, phone number | Yes | No | Account management | No |
| Device id | Yes | No | Security (device binding, remote wipe) | No |
| App activity (in-app actions) | Yes | No | App functionality | No |

Data is encrypted in transit (HTTPS) and on the device (encrypted database); the person can ask the organization to
delete the account. No data is used for advertising.

### Notifications
`POST_NOTIFICATIONS` is asked from a card on Home after the first sign-in ("approvals, tasks and reminders"), never at
start. Lock-screen texts contain no customer names, amounts or locations unless the organization allows them.

## App Store

### Review notes
> Sumago Beatplan is a business app for employees of organizations that use Sumago Beatplan. Accounts are created by
> the organization; there is no public sign-up. Demo access for review: organization code `DEMO`, mobile number
> `9876543210`, one-time code `123456` (the review build points at the demo server; the owner fills the final review
> account here before submission).
>
> Background location (`UIBackgroundModes: location`) is used only when the organization turns on field-work tracking
> and the employee agrees in the app's disclosure screen; it runs between check-in and check-out within working hours
> and stops otherwise. Remote notifications (`remote-notification`) deliver approvals, tasks and reminders and silent
> refresh hints; `fetch` lets queued work sync.

### Usage descriptions (Info.plist; Hindi and Marathi in `assets/locales/`)
- **NSLocationWhenInUseUsageDescription** — Beatplan uses your location to verify attendance and customer visits during your working hours.
- **NSLocationAlwaysAndWhenInUseUsageDescription** — Beatplan records your location in the background only during working hours, when your organization tracks field work and you have agreed to it.
- **NSCameraUsageDescription** — Beatplan uses the camera for attendance selfies, visit photos, receipts and scanning codes.
- **NSPhotoLibraryUsageDescription** — Beatplan lets you attach photos you choose as visit evidence or receipts.
- **NSFaceIDUsageDescription** — Beatplan uses Face ID to unlock the app quickly and keep your work data private.

### Privacy manifest (`PrivacyInfo.xcprivacy`, generated from `app.config.ts`)
- Tracking: **No**; no tracking domains.
- Required-reason APIs: UserDefaults `CA92.1`, file timestamp `C617.1`, system boot time `35F9.1`, disk space `E174.1`.
- Collected data (linked to the person, not used for tracking, purpose App Functionality): precise location, photos,
  name, phone number, device id.

### App Privacy ("nutrition label")
Same data as the privacy manifest; "Data Linked to You": Location, Contact Info (name, phone), Identifiers (device
id), User Content (photos). "Data Used to Track You": none.

## Encryption export compliance
`ITSAppUsesNonExemptEncryption: false` — the app uses only standard HTTPS and the OS / SQLCipher encryption for data
at rest (exempt).
