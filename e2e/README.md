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
| 22_permission_centre | Phase 10 §2.7: permission centre — allow / settings path, approximate (foreground only), revoked while working → Home warning |
| 23_selfie_checkin_field_start | Phase 10 #11/#12/#13: selfie check-in by policy, a break (start, shown on Home, end, history), start field work |
| 24_visit_full_form_offline | Phase 10 §3 / P10-B1 / P10-B2: what Complete needs shown first; the visit purpose form with every field type (number, currency, dropdown, chips, checkbox, rating, date / time / date-time, QR, photo, signature, geo, lookup, repeat, text), offline, app killed mid-form and restored, a follow-up task, visit evidence, synced once; then the follow-up as sent |
| 25_task_photo_offline | Phase 10 #14: task accept → start → submit with a photo offline |
| 26_expense_receipt_distance | Phase 10 #15: expense claim with distance and a receipt |
| 27_asset_record_offline | Phase 10 §3.4: "Asset" record created offline (Phase 6 exit), killed, listed again |
| 28_leave_correction_offline | Phase 10 #16/#17: leave request and attendance correction offline, synced |
| 29_manager_team_join | Phase 10 §4: team live → member day → join a visit → leave joint |
| 30_manager_exception_replan | Phase 10 §4: reassign a missed-visit exception; mark absent → replanning suggestions applied |
| 31_approvals_extras | Phase 10 §4: comment, cancel my request, bulk approve, delegate my approvals |
| 32_push_open | Phase 10 §5: simulated push tap opens its record (server check first); real simulator push via `simctl push` |
| 33_background_tracking | Phase 10 §2.2: simulated background samples → batch sent → check-out stops tracking |
| 34_customer_photo_offline | Phase 10 #20: customer with a shop photo offline; the photo is listed in the sync centre and uploads after the customer |
| 35_language_dark_smoke | Phase 10: Hindi / Marathi / dark theme across the new screens (Settings theme) |

Flows 22–35 are written against the current test ids and the mock server; they have not been run yet (Maestro is not installed on the build machine — GAPS). Shared steps: `subflows/toggle_offline.yaml`, `subflows/dev_tools.yaml`, `subflows/open_drawer_item.yaml` (env `ITEM`).

Auth/device states are set from **Developer tools** (drawer → Profile, the drawer item `drawer-item-devtools`, or the link on the org-code screen) — mock mode only.

Navigation: 4 bottom tabs (`tab-home`, `tab-beat`, `tab-customers`, `tab-sync`); everything else is in the drawer opened with `drawer-open` (avatar on Home, menu button on the other tab screens). Drawer items: `drawer-item-profile`, `drawer-item-attendance`, `drawer-item-language`, `drawer-item-security` (only with biometrics), `drawer-item-updates`, `drawer-item-about`, `drawer-item-devtools` (mock only), `drawer-item-logout`; close with `drawer-close` or `drawer-backdrop`.
