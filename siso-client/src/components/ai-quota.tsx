import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { DANGER, Group, Row, TINTS } from '@/components/settings-ui';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { type AiQuota, getAiQuota } from '@/lib/agents-api';

const ICON = { ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' } as const;
/** From here on the bar turns amber. */
const LOW_SHARE = 0.2;

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function describe({ limitCents, spent, resetsOn }: AiQuota) {
  if (limitCents <= 0) {
    return { title: 'AI replies are off', subtitle: 'Your account has no AI allowance.', share: 0 };
  }
  const left = Math.max(0, limitCents - spent * 100);
  const share = left / limitCents;
  const cents = Math.round(left);
  const amount = left > 0 && cents === 0 ? 'Less than $0.01' : formatCents(cents);
  return {
    title: `${amount} left`,
    subtitle: `Of ${formatCents(limitCents)} this month for your AI agents. Resets on ${resetsOn}.`,
    share,
  };
}

/** What is left of the monthly limit the user's AI agents share. Refreshes on every visit. */
export function AiQuotaCard() {
  const theme = useTheme();
  const { session } = useSession();
  const [quota, setQuota] = useState<AiQuota | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    if (!session) return;
    getAiQuota(session).then(
      (loaded) => {
        setQuota(loaded);
        setFailed(false);
      },
      () => setFailed(true)
    );
  }, [session]);

  useFocusEffect(load);

  if (!quota) {
    return (
      <Group>
        {failed ? (
          <Row
            icon={ICON}
            title="Could not load your AI allowance"
            subtitle="Tap to try again"
            onPress={() => {
              setFailed(false);
              load();
            }}
          />
        ) : (
          <Row
            icon={ICON}
            tint={TINTS.violet}
            title="AI allowance"
            subtitle="Loading…"
            trailing={<ActivityIndicator color={theme.text} />}
          />
        )}
      </Group>
    );
  }

  const { title, subtitle, share } = describe(quota);
  const color = share <= 0 ? DANGER : share <= LOW_SHARE ? TINTS.amber : TINTS.violet;

  return (
    <Group>
      <View>
        <Row
          icon={ICON}
          tint={color}
          title={title}
          subtitle={subtitle}
          accessibilityLabel={`${title}. ${subtitle}`}
        />
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.track, { backgroundColor: theme.backgroundSelected }]}>
          <View style={[styles.fill, { width: `${share * 100}%`, backgroundColor: color }]} />
        </View>
      </View>
    </Group>
  );
}

const styles = StyleSheet.create({
  track: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    marginHorizontal: Spacing.three,
    marginBottom: Spacing.three,
  },
  fill: {
    height: '100%',
    borderRadius: 4,
  },
});
