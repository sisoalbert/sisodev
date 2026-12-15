/**
 * Dynamic Expo config extending `app.json`.
 *
 * On EAS cloud builds, gitignored Firebase and Samsung S Pen SDK files are supplied via
 * file-type EAS environment variables (`GOOGLE_SERVICE_INFO_PLIST`, `GOOGLE_SERVICES_JSON`,
 * `SPEN_SDK_JAR`, `SPEN_REMOTE_JAR`). Locally, paths fall back to `./config/...`.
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
  plugins: [
    ...(config.plugins ?? []),
    [
      './plugins/with-spen-sdk',
      {
        sdkJar: process.env.SPEN_SDK_JAR,
        remoteJar: process.env.SPEN_REMOTE_JAR,
      },
    ],
  ],
});
