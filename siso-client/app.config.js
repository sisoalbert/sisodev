/**
 * Dynamic Expo config extending `app.json`.
 *
 * On EAS cloud builds, gitignored Firebase config files are supplied via file-type EAS
 * environment variables (`GOOGLE_SERVICE_INFO_PLIST`, `GOOGLE_SERVICES_JSON`). Locally,
 * paths fall back to the values declared in `app.json` (`./config/firebase/...`).
 */
module.exports = ({ config }) => ({
  ...config,
  ios: {
    ...config.ios,
    googleServicesFile:
      process.env.GOOGLE_SERVICE_INFO_PLIST ??
      config.ios?.googleServicesFile ??
      './config/firebase/GoogleService-Info.plist',
  },
  android: {
    ...config.android,
    googleServicesFile:
      process.env.GOOGLE_SERVICES_JSON ??
      config.android?.googleServicesFile ??
      './config/firebase/google-services.json',
  },
});
