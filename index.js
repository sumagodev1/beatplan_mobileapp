// The app's entry ("main" in package.json). Android and iOS can start the app without a screen (a position after a
// restart of the phone, an update or when the system ended the app). expo-router loads src/app/_layout.tsx only when
// something is drawn, so whatever must answer without a screen is loaded here, before the router.
import './src/core/tracking/task';
import 'expo-router/entry';
