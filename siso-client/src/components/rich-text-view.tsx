import { StyleSheet, Text, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Fonts, Spacing } from '@/constants/theme';
import { type Inline, parseBlocks } from '@/lib/rich-text';

function renderInlines(inlines: Inline[]) {
  return inlines.map((inline, index) => (
    <Text
      key={index}
      style={[inline.bold && styles.bold, inline.italic && styles.italic]}>
      {inline.text}
    </Text>
  ));
}

/** Renders the Markdown-subset note content (see `lib/rich-text.ts`) as styled text. */
export function RichTextView({ content }: { content: string }) {
  const blocks = parseBlocks(content);

  return (
    <View style={styles.container}>
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'blank':
            return <View key={index} style={styles.blank} />;
          case 'heading':
            return (
              <ThemedText
                key={index}
                accessibilityRole="header"
                style={block.level === 1 ? styles.h1 : styles.h2}>
                {renderInlines(block.inlines)}
              </ThemedText>
            );
          case 'bullet':
            return (
              <View key={index} style={styles.bulletRow}>
                <ThemedText style={styles.bulletDot}>{'•'}</ThemedText>
                <ThemedText style={styles.body}>{renderInlines(block.inlines)}</ThemedText>
              </View>
            );
          case 'paragraph':
            return (
              <ThemedText key={index} style={styles.body}>
                {renderInlines(block.inlines)}
              </ThemedText>
            );
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.one,
  },
  blank: {
    height: Spacing.two,
  },
  body: {
    fontFamily: Fonts.serif,
    fontSize: 17,
    lineHeight: 26,
    fontWeight: '400',
    flexShrink: 1,
  },
  h1: {
    fontFamily: Fonts.serif,
    fontSize: 26,
    lineHeight: 34,
    fontWeight: '700',
    marginTop: Spacing.two,
  },
  h2: {
    fontFamily: Fonts.serif,
    fontSize: 21,
    lineHeight: 28,
    fontWeight: '700',
    marginTop: Spacing.one,
  },
  bulletRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    paddingLeft: Spacing.two,
  },
  bulletDot: {
    fontSize: 17,
    lineHeight: 26,
  },
  bold: {
    fontWeight: '700',
  },
  italic: {
    fontStyle: 'italic',
  },
});
