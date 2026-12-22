# Mobile E2E (Maestro)

Install Maestro once: `curl -fsSL "https://get.maestro.mobile.dev" | bash`

```bash
# development build on a simulator/emulator (mock server mode)
npm run ios        # or: npm run android
APP_ID=com.sumago.beatplan.development maestro test e2e/flows
```

| Flow | Proves (BUILD_GUIDE Phase 10 exit criteria / M.2) |
|---|---|
| 01_login_language | Login, validation messages, en / hi / mr switching |
| 02_offline_visit_kill_resume | Offline visit → app killed → reopen → sync with no duplicates (#23) |
| 03_conflict | Conflict shown in Conflict Manager and resolved (KEEP_SERVER asks for confirmation) |
| 04_force_update | Force update by build number blocks (#14), survives restart; recommended does not block (#15) |
| 05_offline_customer_validation | Offline create + inline validation + auto sync |
| 06_password_login | MB-02 password login (fields inline on the login screen): validation, show/hide, wrong password, channel not allowed, profile confirmation once (MB-05) |
| 07_forgot_password | MB-03 forgot/reset: server resend timer, live policy hints, mismatch, new password works |
| 08_device_revoked_wipe | DEVICE_REVOKED (wipe) erases data and explains (survives restart); device limit and suspended state screens |
| 09_biometric | MB-04: offer only when enrolled, hidden without hardware, no lock when disabled (Face ID match itself is manual) |
| 10_customers_filter_duplicate / 11_beats_calendar / 12_visit_cancel_reschedule | Phase 7 customers, beats, visit actions |
| 13_plan_week_badges | Phase 8 §3: My plan week view, "This week so far", carry-forward / moved-from badges with history, en / hi / mr |
| 14_missed_offline_kill_resume | Phase 8 §3: missed reason (remark required by master metadata), offline outbox survives a kill, syncs once |
| 15_targets | Phase 8 §4: My targets month / week; Home targets card per type with "as of" |
| 16_issues | Phase 8 §11.9: issues boxes, raise (validation), reply from the detail footer |
| 17_plan_change_approval | Phase 8: change request online only, manager rejects with a required reason in the approvals inbox (`subflows/login_manager.yaml`) |
| 18_plan_submit_approval | Phase 8 close-out (live API): field user sends next week's draft plan ("My next plans"), manager approves in the inbox (person, stops per day), the phone shows Approved |
| 19_tracking_consent | Phase 9 §5.1: versioned tracking consent after sign-in (what is tracked, Not now, review from Profile, agree), not asked again after a restart |
| 20_notifications | Phase 9 §2: inbox with unread badge, open one = read, mark all read, offline shows the saved list |
| 21_unplanned_visit_purpose | Phase 9 §6: unplanned visit from the outlet page — purpose sheet (cancel keeps nothing), start with a purpose, check-in on the new visit |

Auth/device states are set from **Developer tools** (drawer → Profile, the drawer item `drawer-item-devtools`, or the link on the org-code screen) — mock mode only.

Navigation: 4 bottom tabs (`tab-home`, `tab-beat`, `tab-customers`, `tab-sync`); everything else is in the drawer opened with `drawer-open` (avatar on Home, menu button on the other tab screens). Drawer items: `drawer-item-profile`, `drawer-item-attendance`, `drawer-item-language`, `drawer-item-security` (only with biometrics), `drawer-item-updates`, `drawer-item-about`, `drawer-item-devtools` (mock only), `drawer-item-logout`; close with `drawer-close` or `drawer-backdrop`.
