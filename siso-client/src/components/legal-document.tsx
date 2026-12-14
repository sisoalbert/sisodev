import { Link } from 'expo-router';
import Head from 'expo-router/head';
import { Pressable, StyleSheet, View } from 'react-native';

import { ExternalLink } from '@/components/external-link';
import { SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import {
  APP_NAME,
  LEGAL_CONTACT_EMAIL,
  LEGAL_DOCS,
  LEGAL_LAST_UPDATED,
  LEGAL_ROUTES,
  type LegalBlock,
  type LegalDoc,
} from '@/content/legal';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';

/** Renders a legal document's body: date, intro and one card per section. */
export function LegalDocumentBody({ doc }: { doc: LegalDoc }) {
  const theme = useTheme();

  return (
    <View style={styles.body}>
      <ThemedText type="small" themeColor="textSecondary">
        Last updated {LEGAL_LAST_UPDATED}
      </ThemedText>
      <ThemedText style={styles.intro}>{doc.intro}</ThemedText>

      {doc.sections.map((section) => (
        <View
          key={section.heading}
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          <ThemedText accessibilityRole="header" style={styles.heading}>
            {section.heading}
          </ThemedText>
          {section.blocks.map((block, index) => (
            <Block key={index} block={block} />
          ))}
        </View>
      ))}
    </View>
  );
}

function Block({ block }: { block: LegalBlock }) {
  if (typeof block === 'string') {
    return (
      <ThemedText themeColor="textSecondary" style={styles.paragraph}>
        {block}
      </ThemedText>
    );
  }

  return (
    <View style={styles.list}>
      {block.list.map((item) => (
        <View key={item} style={styles.listItem}>
          <ThemedText themeColor="textSecondary" style={styles.paragraph}>
            {'•'}
          </ThemedText>
          <ThemedText themeColor="textSecondary" style={[styles.paragraph, styles.listText]}>
            {item}
          </ThemedText>
        </View>
      ))}
    </View>
  );
}

type PublicDocKey = keyof typeof LEGAL_ROUTES;

/**
 * Footer for the public pages: contact address and links to the other policies.
 * Uses `replace` so hopping between policies does not pile up history.
 */
export function LegalFooter({ current }: { current: PublicDocKey }) {
  const theme = useTheme();
  const others = (Object.keys(LEGAL_ROUTES) as PublicDocKey[]).filter((key) => key !== current);

  return (
    <View style={[styles.footer, { borderTopColor: theme.backgroundSelected }]}>
      <View style={styles.footerRow}>
        <ThemedText type="small" themeColor="textSecondary">
          Questions?
        </ThemedText>
        <ExternalLink href={`mailto:${LEGAL_CONTACT_EMAIL}`} asChild>
          <Pressable accessibilityRole="link" hitSlop={8}>
            <ThemedText type="smallBold" style={styles.link}>
              {LEGAL_CONTACT_EMAIL}
            </ThemedText>
          </Pressable>
        </ExternalLink>
      </View>
      <View style={styles.footerRow}>
        {others.map((key) => (
          <Link key={key} href={LEGAL_ROUTES[key]} replace asChild>
            <Pressable accessibilityRole="link" hitSlop={8}>
              <ThemedText type="smallBold" style={styles.link}>
                {LEGAL_DOCS[key].title}
              </ThemedText>
            </Pressable>
          </Link>
        ))}
      </View>
    </View>
  );
}

/** A full public legal page: reachable signed in or out, linked from the sign-in screens. */
export function PublicLegalPage({ docKey }: { docKey: PublicDocKey }) {
  const doc = LEGAL_DOCS[docKey];
  const { session } = useSession();
  // Navigating to a guarded route is a no-op, so pick the side of the app the visitor can open.
  const backHref = session ? '/' : '/sign-in';

  return (
    <SubPage title={doc.title} subtitle={doc.summary} backHref={backHref}>
      <LegalHead doc={doc} />
      <LegalDocumentBody doc={doc} />
      <LegalFooter current={docKey} />
    </SubPage>
  );
}

/** `<head>` tags so the public pages have a proper title and description on the web. */
export function LegalHead({ doc }: { doc: LegalDoc }) {
  const title = `${doc.title} · ${APP_NAME}`;
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={doc.summary} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={doc.summary} />
    </Head>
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
  list: {
    gap: Spacing.two,
  },
  listItem: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  listText: {
    flex: 1,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.four,
    gap: Spacing.three,
  },
  footerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: Spacing.three,
    rowGap: Spacing.two,
  },
  link: {
    textDecorationLine: 'underline',
  },
});

/**
 * Small print for the auth screens. `sign-up` reads as an agreement sentence, `sign-in` as a
 * plain row of links. Uses nested `Link`s (rendered as text) so they wrap inline.
 */
export function AuthLegalNotice({ variant }: { variant: 'sign-in' | 'sign-up' }) {
  if (variant === 'sign-up') {
    return (
      <ThemedText type="small" themeColor="textSecondary" style={authStyles.notice}>
        By creating an account you agree to our{' '}
        <Link href={LEGAL_ROUTES.terms} style={authStyles.inlineLink}>
          Terms
        </Link>{' '}
        and{' '}
        <Link href={LEGAL_ROUTES.privacy} style={authStyles.inlineLink}>
          Privacy Policy
        </Link>
        , and acknowledge our{' '}
        <Link href={LEGAL_ROUTES.cookies} style={authStyles.inlineLink}>
          Cookie Policy
        </Link>
        .
      </ThemedText>
    );
  }

  return (
    <ThemedText type="small" themeColor="textSecondary" style={authStyles.notice}>
      <Link href={LEGAL_ROUTES.terms} style={authStyles.inlineLink}>
        Terms
      </Link>
      {'  ·  '}
      <Link href={LEGAL_ROUTES.privacy} style={authStyles.inlineLink}>
        Privacy
      </Link>
      {'  ·  '}
      <Link href={LEGAL_ROUTES.cookies} style={authStyles.inlineLink}>
        Cookies
      </Link>
    </ThemedText>
  );
}

const authStyles = StyleSheet.create({
  notice: {
    textAlign: 'center',
    lineHeight: 20,
  },
  inlineLink: {
    textDecorationLine: 'underline',
  },
});
