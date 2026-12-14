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
| 03_conflict | Conflict shown in Conflict Manager and resolved |
| 04_force_update | Force update by build number blocks (#14), survives restart; recommended does not block (#15) |
| 05_offline_customer_validation | Offline create + inline validation + auto sync |
