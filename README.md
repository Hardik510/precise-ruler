# 365 scoreboard (Android)

React scoreboard packaged as an Android app with Capacitor. Games and rounds are saved on the phone.

## Get the APK with GitHub (no install needed)
1. Create a new repository on GitHub and upload everything in this folder (including the hidden `.github` folder).
2. Open the **Actions** tab. The "Build APK" run starts automatically (about 5 minutes).
3. Open the finished run, download **365-scoreboard-apk**, and unzip it to get `365-scoreboard.apk`.
4. Copy it to your phone, tap it, and allow "Install unknown apps" when asked.

## Or build on your computer (Android Studio installed)
    npm install
    npm run android:sync
    cd android && ./gradlew assembleDebug
APK: `android/app/build/outputs/apk/debug/app-debug.apk`

## Edit the app
Change `src/Scoreboard.jsx`, then run `npm run android:sync` before rebuilding.
