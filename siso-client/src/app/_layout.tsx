import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { DocumentHead } from '@/components/document-head';
import { iconsGlyphMap } from '@/components/icon';
import { KeyboardProvider } from '@/components/keyboard-provider';
import { SplashScreenController } from '@/components/splash-screen-controller';
import { SessionProvider, useSession } from '@/context/session';
import { ThemePreferenceProvider } from '@/context/theme-preference';
import { useAlarmSync } from '@/hooks/use-alarm-sync';
import { useChatInbox } from '@/hooks/use-chat-inbox';
import { usePushNotifications } from '@/hooks/use-push-notifications';
import { useSyncTimeZone } from '@/hooks/use-sync-time-zone';
import { startUploadSync } from '@/lib/asset-sync';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { useAgentNotesStore } from '@/store/agent-notes-store';
import { useAgentsStore } from '@/store/agents-store';
import { useChatStore } from '@/store/chat-store';
import { useNotesStore } from '@/store/notes-store';
import { useNotificationsStore } from '@/store/notifications-store';
import { useRemindersStore } from '@/store/reminders-store';

export const unstable_settings = {
  anchor: '(tabs)',
};

function RootNavigator() {
  const { session, userId, isLoading } = useSession();
  const segments = useSegments();
  const theme = useTheme();
  const resetNotes = useNotesStore((state) => state.reset);
  const resetChats = useChatStore((state) => state.reset);
  const resetAgents = useAgentsStore((state) => state.reset);
  const resetAgentNotes = useAgentNotesStore((state) => state.reset);
  const resetReminders = useRemindersStore((state) => state.reset);
  const resetNotifications = useNotificationsStore((state) => state.reset);

  useChatInbox();
  usePushNotifications();
  useAlarmSync();
  useSyncTimeZone(session);

  // Uploads queued for note photos run for as long as someone is signed in, whichever screen is
  // open, so a photo is never lost by leaving the note it was added to.
  useEffect(() => {
    if (!session || !userId) {
      return;
    }
    return startUploadSync(() => ({ token: session, userId }));
  }, [session, userId]);

  // Never show one account's cached notes, chats, reminders or notifications to the next person
  // who signs in.
  useEffect(() => {
    if (!session) {
      resetNotes();
      resetChats();
      resetAgents();
      resetAgentNotes();
      resetReminders();
      resetNotifications();
    }
  }, [session, resetNotes, resetChats, resetAgents, resetAgentNotes, resetReminders, resetNotifications]);

  // Public legal pages never depend on the session, so render them right away. This also puts
  // their full text into the static HTML from `expo export` (the session is always "loading"
  // there), which crawlers such as Google's OAuth branding check read without running JS.
  const isPublicRoute = segments[0] === '(public)';

  if (isLoading && !isPublicRoute) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.text} />
      </View>
    );
  }

  return (
    <Stack screenOptions={{ headerShown: false }}>
      {/*
        Explicit fallbacks: without `redirectTo` a hidden screen falls back to the anchor, which is
        itself guarded off when signed out, so `/` would land on an arbitrary public page.
      */}
      <Stack.Protected guard={!!session} redirectTo="sign-in">
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="new-chat" />
        <Stack.Screen name="agents/create" />
        <Stack.Screen name="agents/mcp" />
        <Stack.Screen name="agents/memory" />
        <Stack.Screen name="agents/model" />
        <Stack.Screen name="agents/note" />
        <Stack.Screen name="chat/[id]" />
        <Stack.Screen name="chat/[id]/details" />
        <Stack.Screen name="note/[id]" />
        <Stack.Screen name="automations/create" />
        <Stack.Screen name="automations/[id]/index" />
        <Stack.Screen name="automations/[id]/edit" />
        <Stack.Screen name="verify-email" />
        <Stack.Screen name="profile/connections" />
        <Stack.Screen name="profile/details" options={{ presentation: 'modal' }} />
        <Stack.Screen name="profile/edit" />
        <Stack.Screen name="profile/notifications" />
        <Stack.Screen name="profile/settings" />
        <Stack.Screen name="profile/space" />
        <Stack.Screen name="profile/terms" />
        <Stack.Screen name="profile/update-details" />
      </Stack.Protected>

      <Stack.Protected guard={!session} redirectTo="(tabs)">
        <Stack.Screen name="sign-in" />
        <Stack.Screen name="sign-up" />
        <Stack.Screen name="forgot-password" />
        <Stack.Screen name="reset-password" />
      </Stack.Protected>

      {/* Public legal pages: outside both guards so they open signed in or out (/privacypolicy, …). */}
      <Stack.Screen name="(public)/privacypolicy" />
      <Stack.Screen name="(public)/terms" />
      <Stack.Screen name="(public)/cookiepolicy" />
    </Stack>
  );
}

function RootLayoutContent() {
  const colorScheme = useColorScheme();
  const { isLoading } = useSession();
  const isPublicRoute = useSegments()[0] === '(public)';

  useFonts(
    Platform.OS === 'web'
      ? {
          icons: require('@/assets/nanoicons/icons.ttf'),
          [iconsGlyphMap.m.f]: require('@/assets/nanoicons/icons.ttf'),
        }
      : {}
  );

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      {/* Default web tab title; the public legal pages render their own instead. */}
      {isPublicRoute ? null : <DocumentHead title="Siso" />}
      <StatusBar style={colorScheme === 'dark' ? 'light' : 'dark'} />
      <SplashScreenController />
      <AnimatedSplashOverlay ready={!isLoading} />
      <RootNavigator />
    </ThemeProvider>
  );
}

export default function RootLayout() {
  return (
    // gesture-handler only sees touches under this view (the note pages' pen input uses it).
    <GestureHandlerRootView style={styles.root}>
      <KeyboardProvider>
        <ThemePreferenceProvider>
          <SessionProvider>
            <RootLayoutContent />
          </SessionProvider>
        </ThemePreferenceProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
