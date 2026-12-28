import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Bin, Bookshelf, Lounge, Plant } from '@/components/office/furniture';
import { OfficeRoom } from '@/components/office/office-room';
import { EmptyWorkstation, Workstation, workstationHeight } from '@/components/office/workstation';
import type { AgentStatus } from '@/lib/agent-status';
import type { Agent } from '@/lib/agents-api';

/** Room width (points) from which a row fits three desks. */
const WIDE_ROOM = 480;

/**
 * One desk in the first row, between the bookshelf and the lounge; the rest fill rows below.
 * Oldest first, so a new agent gets the next desk and nobody else moves up.
 */
function toRows(agents: Agent[], columns: number): Agent[][] {
  const seated = [...agents].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const rows = [seated.slice(0, 1)];
  for (let i = 1; i < seated.length; i += columns) {
    rows.push(seated.slice(i, i + columns));
  }
  return rows;
}

type AgentOfficeProps = {
  agents: Agent[];
  loading: boolean;
  statusOf: (agent: Agent) => AgentStatus;
  onSelect: (agent: Agent) => void;
  onCreate: () => void;
};

/** Top-down office with a desk per agent. Everything scales from the measured width. */
export function AgentOffice({ agents, loading, statusOf, onSelect, onCreate }: AgentOfficeProps) {
  const [width, setWidth] = useState(0);

  const unit = width / 1000;
  const wide = width >= WIDE_ROOM;
  const stationWidth = width * (wide ? 0.26 : 0.32);
  const rows = toRows(agents, wide ? 3 : 2);
  const rowGap = 36 * unit;
  const paddingTop = 78 * unit;
  // Keeps the floor under the last desks free for the plant and the bin.
  const paddingBottom = 128 * unit;
  const height = Math.max(
    width * 0.62,
    paddingTop + paddingBottom + rows.length * workstationHeight(stationWidth) + (rows.length - 1) * rowGap
  );

  return (
    <View
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
      style={width > 0 ? { height } : styles.unmeasured}>
      {width > 0 ? (
        <>
          <OfficeRoom width={width} height={height} unit={unit} />
          <Bookshelf width={134 * unit} style={[styles.decor, { top: 58 * unit, left: 88 * unit }]} />
          <Lounge width={226 * unit} style={[styles.decor, { top: 84 * unit, right: 42 * unit }]} />
          <Plant width={120 * unit} style={[styles.decor, { bottom: 26 * unit, left: 34 * unit }]} />
          <Bin width={60 * unit} style={[styles.decor, { bottom: 34 * unit, right: 46 * unit }]} />

          {loading ? (
            <View style={styles.loading}>
              <ActivityIndicator accessibilityLabel="Loading your agents" color="#C9C6D6" />
            </View>
          ) : (
            <View style={{ paddingTop, paddingHorizontal: 50 * unit, gap: rowGap }}>
              {rows.map((row, index) => (
                <View key={index} style={styles.row}>
                  {row.map((agent) => (
                    <Workstation
                      key={agent.userId}
                      agent={agent}
                      status={statusOf(agent)}
                      width={stationWidth}
                      onPress={() => onSelect(agent)}
                    />
                  ))}
                  {agents.length === 0 ? (
                    <EmptyWorkstation width={stationWidth} onPress={onCreate} />
                  ) : null}
                </View>
              ))}
            </View>
          )}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  unmeasured: {
    aspectRatio: 1 / 0.62,
  },
  decor: {
    position: 'absolute',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  loading: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
