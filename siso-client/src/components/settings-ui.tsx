import { type Href, router } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { Children, Fragment, type PropsWithChildren, type ReactElement, type ReactNode } from 'react';
import { type RefreshControlProps, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';

export const TINTS = {
  blue: '#3B82F6',
  amber: '#F59E0B',
  violet: '#8B5CF6',
  green: '#22C55E',
  red: '#EF4444',
  slate: '#94A3B8',
} as const;

export const DANGER = '#EF4444';

export function SectionLabel({ children, action }: PropsWithChildren<{ action?: ReactNode }>) {
  return (
    <View style={styles.sectionLabelRow}>
      <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
        {children}
      </ThemedText>
      {action}
    </View>
  );
}

/** Rounded card that stacks rows and draws inset dividers between them. */
export function Group({ children }: PropsWithChildren) {
  const theme = useTheme();
  const items = Children.toArray(children).filter(Boolean);

  return (
    <View
      style={[
        styles.group,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
      ]}>
      {items.map((child, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <View style={[styles.divider, { backgroundColor: theme.backgroundSelected }]} />
          ) : null}
          {child}
        </Fragment>
      ))}
    </View>
  );
}

type RowProps = {
  icon: SymbolViewProps['name'];
  tint?: string;
  title: string;
  subtitle?: string;
  /** Replaces the chevron, e.g. with a value or a badge. */
  trailing?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
};

export function Row({
  icon,
  tint = TINTS.slate,
  title,
  subtitle,
  trailing,
  destructive = false,
  disabled = false,
  onPress,
  accessibilityLabel,
}: RowProps) {
  const theme = useTheme();
  const color = destructive ? DANGER : tint;

  return (
    <Pressable
      haptic={destructive ? 'warning' : 'tap'}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel ?? title}
      disabled={disabled || !onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.row, (pressed || disabled) && styles.pressed]}>
      <View style={[styles.rowIcon, { backgroundColor: `${color}26` }]}>
        <SymbolView name={icon} size={20} tintColor={color} weight="medium" />
      </View>
      <View style={styles.rowText}>
        <ThemedText style={[styles.rowTitle, destructive && { color: DANGER }]}>{title}</ThemedText>
        {subtitle ? (
          <ThemedText type="small" themeColor="textSecondary" style={styles.rowSubtitle}>
            {subtitle}
          </ThemedText>
        ) : null}
      </View>
      {trailing}
      {onPress && trailing === undefined ? (
        <Icon name="chevron-right" size={18} color={theme.textSecondary} />
      ) : null}
    </Pressable>
  );
}

export function Pill({ label, color, soft = true }: { label: string; color: string; soft?: boolean }) {
  return (
    <View
      style={[
        styles.pill,
        { backgroundColor: soft ? `${color}26` : color, borderColor: `${color}66` },
      ]}>
      <ThemedText type="smallBold" style={[styles.pillLabel, { color: soft ? color : '#ffffff' }]}>
        {label}
      </ThemedText>
    </View>
  );
}

type HeaderButtonProps = PropsWithChildren<{
  accessibilityLabel: string;
  onPress: () => void;
}>;

/** Round icon button for a `SubPage` top bar. */
export function HeaderButton({ accessibilityLabel, onPress, children }: HeaderButtonProps) {
  const theme = useTheme();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [
        styles.headerButton,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      {children}
    </Pressable>
  );
}

type SubPageProps = PropsWithChildren<{
  title: string;
  /** Plain text, or an element drawn as it is (e.g. text with links). */
  subtitle?: ReactNode;
  /** Where the back button goes when there is no history (e.g. a page opened from a link). */
  backHref?: Href;
  /** Shown at the top right, opposite the back button (a `HeaderButton`). */
  headerAction?: ReactNode;
  /** Pull-to-refresh for the page body. */
  refreshControl?: ReactElement<RefreshControlProps>;
}>;

/** Pushed screen with a back button, a large title and a scrollable, width-limited body. */
export function SubPage({
  title,
  subtitle,
  backHref = '/profile',
  headerAction,
  refreshControl,
  children,
}: SubPageProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const contentWidth = useContentWidth();

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(backHref);
    }
  };

  return (
    <KeyboardAvoider style={[styles.screen, { backgroundColor: theme.background }]}>
      {/* Full-width header: the back button sits at the screen edge on wide web windows. */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: Math.max(insets.top, Spacing.three) + Spacing.two,
            paddingLeft: Math.max(Spacing.four, insets.left),
            paddingRight: Math.max(Spacing.four, insets.right),
          },
        ]}>
        <HeaderButton accessibilityLabel="Back" onPress={handleBack}>
          <Icon name="arrow-left" size={20} color={theme.text} />
        </HeaderButton>
        {headerAction}
      </View>

      <ScrollView
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
        style={styles.flex}
        contentContainerStyle={[
          styles.content,
          contentWidth !== undefined && { width: contentWidth },
          {
            paddingTop: Spacing.three,
            paddingBottom: Spacing.five + insets.bottom,
            paddingLeft: Math.max(Spacing.four, insets.left),
            paddingRight: Math.max(Spacing.four, insets.right),
          },
        ]}>
        <View style={styles.pageHeader}>
          <ThemedText accessibilityRole="header" style={styles.pageTitle}>
            {title}
          </ThemedText>
          {typeof subtitle === 'string' && subtitle !== '' ? (
            <ThemedText themeColor="textSecondary" style={styles.pageSubtitle}>
              {subtitle}
            </ThemedText>
          ) : (
            subtitle
          )}
        </View>

        {children}
      </ScrollView>
    </KeyboardAvoider>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  screen: {
    flex: 1,
  },
  content: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    gap: Spacing.four,
  },
  pressed: {
    opacity: 0.7,
  },
  topBar: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageHeader: {
    gap: Spacing.two,
  },
  pageTitle: {
    fontSize: 36,
    lineHeight: 42,
    fontWeight: '700',
  },
  pageSubtitle: {
    fontSize: 16,
    lineHeight: 23,
  },
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.two,
  },
  sectionLabel: {
    fontWeight: '600',
  },
  group: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 16 + 48 + 14,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    minHeight: 72,
  },
  rowIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
  },
  rowSubtitle: {
    lineHeight: 19,
  },
  pill: {
    alignSelf: 'flex-start',
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  pillLabel: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.3,
  },
});
