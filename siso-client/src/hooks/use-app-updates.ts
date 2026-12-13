import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { useCallback, useState } from 'react';
import { Platform } from 'react-native';

export type UpdateStatus =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'upToDate'
  | 'error';

export const UPDATE_STATUS_LABEL: Record<UpdateStatus, string> = {
  unsupported: 'Updates are not available here',
  idle: 'Not checked yet',
  checking: 'Checking for updates…',
  available: 'Update available',
  downloading: 'Downloading update…',
  ready: 'Update downloaded. Restart to apply',
  upToDate: 'You are up to date',
  error: 'Could not check for updates',
};

/**
 * Over-the-air updates (expo-updates) state and actions.
 * Updates only exist in release builds on iOS/Android; web and development builds are `unsupported`.
 */
export function useAppUpdates() {
  const updates = Updates.useUpdates();
  const [actionError, setActionError] = useState<Error | null>(null);

  const isSupported = Platform.OS !== 'web' && Updates.isEnabled;
  const error = actionError ?? updates.checkError ?? updates.downloadError ?? null;

  let status: UpdateStatus;
  if (!isSupported) {
    status = 'unsupported';
  } else if (updates.isChecking) {
    status = 'checking';
  } else if (updates.isDownloading) {
    status = 'downloading';
  } else if (error) {
    status = 'error';
  } else if (updates.isUpdatePending) {
    status = 'ready';
  } else if (updates.isUpdateAvailable) {
    status = 'available';
  } else if (updates.lastCheckForUpdateTimeSinceRestart) {
    status = 'upToDate';
  } else {
    status = 'idle';
  }

  const checkForUpdate = useCallback(async () => {
    setActionError(null);
    try {
      await Updates.checkForUpdateAsync();
    } catch (e) {
      setActionError(e instanceof Error ? e : new Error('Could not check for updates'));
    }
  }, []);

  /** Downloads the available update (if it is not downloaded yet) and restarts into it. */
  const installAndRestart = useCallback(async () => {
    setActionError(null);
    try {
      if (!updates.isUpdatePending) {
        await Updates.fetchUpdateAsync();
      }
      await Updates.reloadAsync();
    } catch (e) {
      setActionError(e instanceof Error ? e : new Error('Could not install the update'));
    }
  }, [updates.isUpdatePending]);

  return {
    status,
    isSupported,
    isBusy: status === 'checking' || status === 'downloading',
    canInstall: status === 'available' || status === 'ready',
    error,
    appVersion: Constants.expoConfig?.version ?? null,
    running: updates.currentlyRunning,
    availableUpdate: updates.availableUpdate,
    lastCheckedAt: updates.lastCheckForUpdateTimeSinceRestart ?? null,
    downloadProgress: updates.downloadProgress ?? null,
    checkForUpdate,
    installAndRestart,
  };
}
