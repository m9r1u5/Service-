# Service Tracker

Offline app to track the service history of your vehicles and warn you when a service is due, **by km or by date, whichever comes first**.

## Features
- Add vehicles: make, model, registration number, year, service interval (10 000 / 15 000 / 20 000 km or custom), plus a time limit (default 12 months)
- Update odometer readings. The app works out your average km per day and estimates when the km limit will be reached
- Status for each vehicle: **OK**, **DUE SOON** (default within 1 000 km or 30 days) or **OVERDUE**
- Log services with date, km, type, workshop, cost (R) and notes. Full history per vehicle
- Notifications (Android APK): before and on the service date, when the km limit is estimated to be near, a daily reminder while overdue, and an optional weekly reminder on Mondays to update km readings
- Export/import a backup (JSON). Data is stored only on the phone
- **Update** button in Settings

## Install
- **Android (APK):** [Download Service-Tracker.apk](https://github.com/m9r1u5/Service-/releases/latest/download/Service-Tracker.apk). It is built automatically by GitHub Actions on every push to `main`
- **iPhone / Android (web app):** open https://m9r1u5.github.io/Service-/ in Safari or Chrome, then choose *Add to Home Screen*

## Files
- `index.html`, `style.css`, `app.js`: the app
- `manifest.json`, `sw.js`, `icons/`: PWA install and offline support
- `capacitor.config.json`, `package.json`, `android-res/`, `signing/`, `.github/workflows/build-apk.yml`: the APK build
