import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import { AgentAvatar } from '@/components/agent-avatar';
import { Icon } from '@/components/icon';
import { Chair, Desk, DESK_ITEMS, type DeskItem, Monitor } from '@/components/office/furniture';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import type { AgentStatus } from '@/lib/agent-status';
import type { Agent } from '@/lib/agents-api';
import { AGENT_COLORS } from '@/lib/frog';

export const STATUS_COLORS: Record<AgentStatus, string> = { running: '#22C55E', idle: '#8E8B9C' };

const LABEL_HEIGHT = 20;

/** Height of a workstation `width` wide, its name included. */
export function workstationHeight(width: number): number {
  return width * 0.76 + LABEL_HEIGHT;
}

/** The same thing on the same agent's desk every time. */
function deskItem(userId: string): DeskItem {
  let sum = 0;
  for (let i = 0; i < userId.length; i += 1) sum += userId.charCodeAt(i);
  return DESK_ITEMS[sum % DESK_ITEMS.length];
}

const PULSE = {
  from: { opacity: 0.55, transform: [{ scale: 1 }] },
  to: { opacity: 0, transform: [{ scale: 1.45 }] },
};

type FrameProps = {
  width: number;
  label: string;
  accessibilityLabel: string;
  accessibilityHint?: string;
  onPress: () => void;
  item?: DeskItem;
  lit?: boolean;
  /** Drawn in the circle at the top of the desk, given its size. */
  children: (avatarSize: number) => ReactNode;
};

function Frame({
  width,
  label,
  accessibilityLabel,
  accessibilityHint,
  onPress,
  item,
  lit,
  children,
}: FrameProps) {
  const avatar = width * 0.38;
  return (
    <Animated.View entering={FadeIn.duration(250)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        onPress={onPress}
        style={({ pressed }) => [
          styles.station,
          { width, height: workstationHeight(width) },
          pressed && styles.pressed,
        ]}>
        <Chair width={width * 0.32} style={[styles.piece, { top: width * 0.55, left: width * 0.34 }]} />
        <Desk width={width} item={item} style={[styles.piece, { top: width * 0.2, left: 0 }]} />
        <Monitor
          width={width * 0.29}
          lit={lit}
          style={[styles.piece, { top: width * 0.41, left: width * 0.355 }]}
        />
        <View style={[styles.piece, { top: 0, left: (width - avatar) / 2, width: avatar, height: avatar }]}>
          {children(avatar)}
        </View>
        <ThemedText numberOfLines={1} style={styles.label}>
          {label}
        </ThemedText>
      </Pressable>
    </Animated.View>
  );
}

/** One agent at its desk: avatar, monitor, chair, status dot and, while it replies, a soft pulse. */
export function Workstation({
  agent,
  status,
  width,
  onPress,
}: {
  agent: Agent;
  status: AgentStatus;
  width: number;
  onPress: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const ink = AGENT_COLORS[agent.color] ?? AGENT_COLORS.blue;
  const running = status === 'running';

  return (
    <Frame
      width={width}
      label={agent.name}
      accessibilityLabel={`${agent.name}, ${running ? 'running' : 'idle'}`}
      accessibilityHint="Shows its latest message and activity"
      item={deskItem(agent.userId)}
      lit={running}
      onPress={onPress}>
      {(size) => {
        const circle = { width: size, height: size, borderRadius: size / 2 };
        const dot = Math.max(10, size * 0.26);
        return (
          <>
            {running && !reduceMotion ? (
              <Animated.View
                style={[
                  styles.piece,
                  circle,
                  { top: 0, left: 0, backgroundColor: ink },
                  {
                    animationName: PULSE,
                    animationDuration: '1800ms',
                    animationTimingFunction: 'ease-out',
                    animationIterationCount: 'infinite',
                  },
                ]}
              />
            ) : null}
            <View
              style={[circle, styles.avatar, running && { boxShadow: `0 0 ${size * 0.3}px ${ink}99` }]}>
              <AgentAvatar color={agent.color} eyes={agent.eyes} size={size} />
            </View>
            <View
              style={[
                styles.dot,
                {
                  width: dot,
                  height: dot,
                  borderRadius: dot / 2,
                  backgroundColor: STATUS_COLORS[status],
                },
              ]}
            />
          </>
        );
      }}
    </Frame>
  );
}

/** The desk shown in an office without agents: tap it to create the first one. */
export function EmptyWorkstation({ width, onPress }: { width: number; onPress: () => void }) {
  return (
    <Frame
      width={width}
      label="Empty desk"
      accessibilityLabel="Empty desk. Create your first agent"
      onPress={onPress}>
      {(size) => (
        <View
          style={[
            styles.avatar,
            styles.vacant,
            { width: size, height: size, borderRadius: size / 2 },
          ]}>
          <Icon name="plus" size={size * 0.45} color="#B9B5CC" />
        </View>
      )}
    </Frame>
  );
}

const styles = StyleSheet.create({
  station: {
    justifyContent: 'flex-end',
  },
  pressed: {
    opacity: 0.75,
    transform: [{ scale: 0.97 }],
  },
  piece: {
    position: 'absolute',
  },
  avatar: {
    backgroundColor: '#14131D',
  },
  vacant: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#6A657F',
  },
  dot: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    borderWidth: 2,
    borderColor: '#14131D',
  },
  label: {
    height: LABEL_HEIGHT,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    textAlign: 'center',
    color: '#C9C6D6',
  },
});
