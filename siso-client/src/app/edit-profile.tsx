import { router } from 'expo-router';
import { useState } from 'react';

import { AuthButton, AuthField, AuthLink, AuthScreen } from '@/components/auth-screen';
import { useSession } from '@/context/session';
import { AuthApiError } from '@/lib/auth-api';

const MIN_USERNAME_LENGTH = 3;
const MAX_USERNAME_LENGTH = 20;
const USERNAME_REGEX = /^[a-z0-9_]+$/;

/** Mirrors the backend rules so most mistakes are caught before a request is sent. */
function validateUsername(value: string): string | null {
  if (value === '') {
    return null; // an empty username clears it
  }
  if (value.length < MIN_USERNAME_LENGTH || value.length > MAX_USERNAME_LENGTH) {
    return `Username must be ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} characters.`;
  }
  if (!USERNAME_REGEX.test(value)) {
    return 'Use only letters, numbers and underscores.';
  }
  return null;
}

export default function EditProfileScreen() {
  const { user, updateUsername } = useSession();

  const currentUsername = user?.username ?? '';
  const [username, setUsername] = useState(currentUsername);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const normalized = username.trim().toLowerCase();
  const isUnchanged = normalized === currentUsername;

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/avatar');
    }
  };

  const handleSave = async () => {
    if (isSaving || isUnchanged) return;

    const validationError = validateUsername(normalized);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    setNotice(null);
    setIsSaving(true);
    try {
      await updateUsername(normalized === '' ? null : normalized);
      setUsername(normalized);
      setNotice(normalized === '' ? 'Username removed.' : 'Profile updated.');
    } catch (err) {
      setError(
        err instanceof AuthApiError
          ? err.message
          : 'Something went wrong while saving your profile. Please try again.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AuthScreen
      tag="EDIT PROFILE"
      title="Edit profile"
      subtitle={`Signed in as ${user?.email ?? 'your account'}. Your username is unique and lowercase. Leave it empty to remove it.`}
      error={error}
      notice={notice}>
      <AuthField
        label="Username"
        value={username}
        onChangeText={(value) => {
          setUsername(value);
          if (error) setError(null);
          if (notice) setNotice(null);
        }}
        placeholder="your_username"
        autoComplete="username-new"
        textContentType="username"
        maxLength={MAX_USERNAME_LENGTH + 5}
        returnKeyType="done"
        editable={!isSaving}
        onSubmitEditing={handleSave}
      />
      <AuthButton
        label="Save changes"
        onPress={handleSave}
        loading={isSaving}
        disabled={isUnchanged}
      />
      <AuthLink label="Back" onPress={handleBack} disabled={isSaving} />
    </AuthScreen>
  );
}
