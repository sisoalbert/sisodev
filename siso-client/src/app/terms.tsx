import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { SegmentedControl } from '@/components/segmented-control';
import { SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type DocKey = 'terms' | 'privacy' | 'licensing';

const DOC_OPTIONS: readonly { value: DocKey; label: string }[] = [
  { value: 'terms', label: 'Terms' },
  { value: 'privacy', label: 'Privacy' },
  { value: 'licensing', label: 'Licensing' },
];

type Section = { heading: string; body: string };

const LAST_UPDATED = 'December 2026';

// Draft copy describing how the app actually behaves. Have it reviewed before a public launch.
const DOCS: Record<DocKey, { intro: string; sections: Section[] }> = {
  terms: {
    intro: 'The rules for using sisodev. By creating an account or using the app you agree to them.',
    sections: [
      {
        heading: '1. Your account',
        body: 'You need an account to use the app. Keep your password private and tell us if you think someone else has access. You are responsible for activity on your account.',
      },
      {
        heading: '2. Your content',
        body: 'Notes and other content you create belong to you. You give us permission to store and process it only to run the service for you.',
      },
      {
        heading: '3. Acceptable use',
        body: 'Do not misuse the service: no attempts to break, overload or probe it, no accessing other people’s data, and no unlawful content.',
      },
      {
        heading: '4. Availability',
        body: 'The app is provided as is. We work to keep it running and your data safe, but we cannot promise it will always be available or error free.',
      },
      {
        heading: '5. Ending your account',
        body: 'You can delete your account at any time from Settings. We may suspend accounts that break these terms.',
      },
      {
        heading: '6. Changes',
        body: 'We may update these terms. Continuing to use the app after a change means you accept the updated terms.',
      },
    ],
  },
  privacy: {
    intro: 'What we collect, why, and how you stay in control of it.',
    sections: [
      {
        heading: 'What we store',
        body: 'Your email address, an optional username, a salted and hashed password, your notes, and session records for the devices you are signed in on.',
      },
      {
        heading: 'How it is protected',
        body: 'Passwords are never stored in plain text. Session tokens are stored only as one-way hashes, and all traffic to the API uses HTTPS.',
      },
      {
        heading: 'On your device',
        body: 'Your session token is kept in secure storage on your phone. Theme and avatar color are saved locally and never leave your device.',
      },
      {
        heading: 'Your choices',
        body: 'Sign out of all devices at any time, change your username, or delete your account. Deleting your account removes your data from our database.',
      },
      {
        heading: 'Sharing',
        body: 'We do not sell your data and we do not share it with advertisers.',
      },
    ],
  },
  licensing: {
    intro: 'How the app and the software inside it may be used.',
    sections: [
      {
        heading: 'The app',
        body: 'sisodev is licensed to you for personal use on devices you own or control. You may not copy, resell or reverse engineer it except where the law allows.',
      },
      {
        heading: 'Open source software',
        body: 'The app is built with open source software including Expo, React Native, React, Zustand, Hono and Cloudflare Workers. Each is used under its own license, and their copyright notices remain with their authors.',
      },
      {
        heading: 'Trademarks',
        body: 'Names and logos of third-party products mentioned in the app belong to their respective owners.',
      },
    ],
  },
};

export default function TermsScreen() {
  const theme = useTheme();
  const [doc, setDoc] = useState<DocKey>('terms');
  const content = DOCS[doc];

  return (
    <SubPage title="Terms & Conditions" subtitle="Usage policy, data privacy and licensing.">
      <SegmentedControl label="Document" options={DOC_OPTIONS} value={doc} onChange={setDoc} />

      <View style={styles.body}>
        <ThemedText type="small" themeColor="textSecondary">
          Last updated {LAST_UPDATED}
        </ThemedText>
        <ThemedText style={styles.intro}>{content.intro}</ThemedText>

        {content.sections.map((section) => (
          <View
            key={section.heading}
            style={[
              styles.card,
              { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
            ]}>
            <ThemedText accessibilityRole="header" style={styles.heading}>
              {section.heading}
            </ThemedText>
            <ThemedText themeColor="textSecondary" style={styles.paragraph}>
              {section.body}
            </ThemedText>
          </View>
        ))}
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: Spacing.three,
  },
  intro: {
    fontSize: 17,
    lineHeight: 25,
  },
  card: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  heading: {
    fontSize: 17,
    fontWeight: '700',
  },
  paragraph: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: '400',
  },
});
