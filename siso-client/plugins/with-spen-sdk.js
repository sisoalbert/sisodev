const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
} = require('expo/config-plugins');

const LIBS_DEP_LINE =
  '    implementation fileTree(dir: "src/main/libs", include: ["*.jar", "*.aar"])';
const SPEN_REMOTE_PERMISSION = 'com.samsung.android.sdk.penremote.BIND_SPEN_REMOTE';
const AIR_COMMAND_PACKAGE = 'com.samsung.android.service.aircommand';
const PROGUARD_RULES = [
  '# Samsung S Pen Remote SDK (accessed via reflection; SemFloatingFeature is a Samsung system class)',
  '-keep class com.samsung.android.sdk.** { *; }',
  '-dontwarn com.samsung.android.feature.**',
];

/**
 * Expo config plugin for `react-native-s-pen`.
 *
 * 1. Copies Samsung's proprietary S Pen Remote SDK JARs (`sdk-v1.0.0.jar` and
 *    `spenremote-v1.0.1.jar`) into `android/app/src/main/libs/` during `expo prebuild`.
 * 2. Adds `implementation fileTree(dir: "src/main/libs", include: ["*.jar", "*.aar"])`
 *    to `android/app/build.gradle`.
 * 3. Adds the `BIND_SPEN_REMOTE` permission and `<queries>` entry for Samsung's
 *    Air Command service (`com.samsung.android.service.aircommand`) to `AndroidManifest.xml`.
 * 4. Adds a ProGuard/R8 keep rule for `com.samsung.android.sdk.**` so reflection
 *    continues to work if minification is enabled.
 */
function withSpenSdk(config, props = {}) {
  const sdkJarPath = props.sdkJar || './config/spen/sdk-v1.0.0.jar';
  const remoteJarPath = props.remoteJar || './config/spen/spenremote-v1.0.1.jar';

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    AndroidConfig.Permissions.ensurePermission(modConfig.modResults, SPEN_REMOTE_PERMISSION);

    manifest.queries = manifest.queries ?? [{}];
    const hasAirCommandQuery = manifest.queries.some((query) =>
      (query.package ?? []).some((pkg) => pkg.$?.['android:name'] === AIR_COMMAND_PACKAGE),
    );
    if (!hasAirCommandQuery) {
      if (manifest.queries.length === 0) {
        manifest.queries.push({});
      }
      manifest.queries[0].package = manifest.queries[0].package ?? [];
      manifest.queries[0].package.push({
        $: { 'android:name': AIR_COMMAND_PACKAGE },
      });
    }

    return modConfig;
  });

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const { projectRoot, platformProjectRoot } = modConfig.modRequest;
      const targetDir = path.join(platformProjectRoot, 'app', 'src', 'main', 'libs');
      fs.mkdirSync(targetDir, { recursive: true });

      const jars = [
        { source: sdkJarPath, destName: 'sdk-v1.0.0.jar', envVar: 'SPEN_SDK_JAR' },
        {
          source: remoteJarPath,
          destName: 'spenremote-v1.0.1.jar',
          envVar: 'SPEN_REMOTE_JAR',
        },
      ];

      for (const { source, destName, envVar } of jars) {
        const resolvedSource = path.resolve(projectRoot, source);
        if (!fs.existsSync(resolvedSource)) {
          throw new Error(
            `[with-spen-sdk] Missing Samsung S Pen SDK file "${destName}" at ${resolvedSource}. ` +
              `Place it in siso-client/config/spen/${destName} for local builds, or set the ` +
              `file-type EAS environment variable ${envVar}.`,
          );
        }
        fs.copyFileSync(resolvedSource, path.join(targetDir, destName));
      }

      const proguardPath = path.join(platformProjectRoot, 'app', 'proguard-rules.pro');
      if (fs.existsSync(proguardPath)) {
        let content = fs.readFileSync(proguardPath, 'utf8');
        const missing = PROGUARD_RULES.filter((line) => !content.includes(line));
        if (missing.length > 0) {
          const separator = content.endsWith('\n') ? '\n' : '\n\n';
          content = `${content}${separator}${missing.join('\n')}\n`;
          fs.writeFileSync(proguardPath, content);
        }
      }

      return modConfig;
    },
  ]);

  config = withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== 'groovy') {
      throw new Error(
        `[with-spen-sdk] Expected Groovy android/app/build.gradle, got ${modConfig.modResults.language}`,
      );
    }

    const contents = modConfig.modResults.contents;
    if (
      contents.includes('fileTree(dir: "src/main/libs"') ||
      contents.includes("fileTree(dir: 'src/main/libs'")
    ) {
      return modConfig;
    }

    if (!/dependencies\s*\{/.test(contents)) {
      throw new Error(
        '[with-spen-sdk] Could not find dependencies block in android/app/build.gradle',
      );
    }

    modConfig.modResults.contents = contents.replace(
      /dependencies\s*\{/,
      `dependencies {\n${LIBS_DEP_LINE}`,
    );

    return modConfig;
  });

  return config;
}

module.exports = withSpenSdk;
