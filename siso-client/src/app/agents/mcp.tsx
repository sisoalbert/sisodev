import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Switch, TextInput, View } from 'react-native';

import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import { Pressable } from '@/components/pressable';
import { DANGER, Group, Pill, SectionLabel, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import {
  addAgentMcpServer,
  type AgentMcpList,
  type AgentMcpServer,
  deleteAgentMcpServer,
  listAgentMcpServers,
  refreshAgentMcpServer,
  updateAgentMcpServer,
} from '@/lib/agents-api';
import { AGENT_COLORS } from '@/lib/frog';
import { haptic } from '@/lib/haptics';
import { useAgentsStore } from '@/store/agents-store';

const EMPTY_FORM = { url: '', name: '', token: '' };

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Outside tools (MCP servers) linked to one agent (`/agents/mcp?id=…`); no other agent gets them. */
export default function AgentMcpScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const agent = useAgentsStore((state) => state.agents.find((item) => item.userId === id));
  const loadAgents = useAgentsStore((state) => state.load);

  const [list, setList] = useState<AgentMcpList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Bumped by "Try again". */
  const [loadKey, setLoadKey] = useState(0);
  const [form, setForm] = useState(EMPTY_FORM);
  const [focused, setFocused] = useState<string | null>(null);
  /** What is being saved: `add` or a server id. One change at a time. */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AgentMcpServer | null>(null);

  useEffect(() => {
    if (!session || !id) return;
    let cancelled = false;
    // Only for the name: neither the details page nor a link fills the list.
    void loadAgents(session);
    listAgentMcpServers(session, id)
      .then((loaded) => {
        if (!cancelled) setList(loaded);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(messageOf(e, 'Could not load the connections'));
      });
    return () => {
      cancelled = true;
    };
  }, [session, id, loadKey, loadAgents]);

  const name = agent?.name ?? 'this agent';

  const replaceServer = (server: AgentMcpServer) =>
    setList((current) =>
      current && {
        ...current,
        servers: current.servers.map((item) => (item.id === server.id ? server : item)),
      }
    );

  const begin = (what: string) => {
    setBusy(what);
    setError(null);
    setNotice(null);
  };

  const fail = (e: unknown, fallback: string) => {
    haptic('error');
    setError(messageOf(e, fallback));
  };

  const handleAdd = async () => {
    if (!session || busy || !form.url.trim()) return;
    begin('add');
    try {
      const { server, skippedTools } = await addAgentMcpServer(session, id, form);
      setList((current) => current && { ...current, servers: [...current.servers, server] });
      setForm(EMPTY_FORM);
      haptic('success');
      setNotice(
        `${server.name} is connected.${server.tools.some((tool) => tool.enabled) ? '' : ` Now turn on the tools ${name} may use.`}${skippedTools > 0 ? ` ${skippedTools} of its tools can't be used here.` : ''}`
      );
    } catch (e) {
      fail(e, 'Could not connect');
    }
    setBusy(null);
  };

  /** Shows the change at once and puts it back when saving fails. */
  const handleChange = async (
    server: AgentMcpServer,
    change: { enabled?: boolean; enabledTools?: string[] }
  ) => {
    if (!session || busy) return;
    begin(server.id);
    haptic('select');
    const { enabled = server.enabled, enabledTools } = change;
    replaceServer({
      ...server,
      enabled,
      tools: enabledTools
        ? server.tools.map((tool) => ({ ...tool, enabled: enabledTools.includes(tool.name) }))
        : server.tools,
    });
    try {
      replaceServer(await updateAgentMcpServer(session, id, server.id, change));
    } catch (e) {
      replaceServer(server);
      fail(e, 'Could not save the change');
    }
    setBusy(null);
  };

  const handleRefresh = async (server: AgentMcpServer) => {
    if (!session || busy) return;
    begin(server.id);
    try {
      replaceServer(await refreshAgentMcpServer(session, id, server.id));
      haptic('success');
      setNotice(`The tools of ${server.name} are up to date. New ones start turned off.`);
    } catch (e) {
      fail(e, 'Could not refresh the tools');
    }
    setBusy(null);
  };

  const handleRemove = async () => {
    if (!session || busy || !removing) return;
    const { id: serverId } = removing;
    begin(serverId);
    try {
      await deleteAgentMcpServer(session, id, serverId);
      setList(
        (current) =>
          current && { ...current, servers: current.servers.filter((item) => item.id !== serverId) }
      );
      setRemoving(null);
    } catch (e) {
      fail(e, 'Could not remove the connection');
    }
    setBusy(null);
  };

  const field = (key: keyof typeof form, label: string, placeholder: string) => (
    <TextInput
      value={form[key]}
      onChangeText={(value) => setForm((current) => ({ ...current, [key]: value }))}
      onFocus={() => setFocused(key)}
      onBlur={() => setFocused(null)}
      placeholder={placeholder}
      placeholderTextColor={theme.textSecondary}
      accessibilityLabel={label}
      autoCapitalize={key === 'name' ? 'sentences' : 'none'}
      autoCorrect={false}
      autoComplete="off"
      keyboardType={key === 'url' ? 'url' : 'default'}
      secureTextEntry={key === 'token'}
      maxLength={key === 'name' ? 40 : undefined}
      editable={busy !== 'add'}
      style={[
        styles.input,
        WebNoOutlineStyle,
        {
          color: theme.text,
          backgroundColor: theme.backgroundElement,
          borderColor: focused === key ? theme.text : theme.backgroundSelected,
        },
      ]}
    />
  );

  const canAdd = form.url.trim() !== '' && busy === null;

  return (
    <View style={styles.screen}>
      <SubPage
        title="Connected tools"
        subtitle={`Link MCP servers to ${name}. Your other agents can't use them.`}
        backHref="/new-chat">
        {!list ? (
          <View style={styles.centered}>
            {loadError ? (
              <>
                <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
                  {loadError}
                </ThemedText>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setLoadError(null);
                    setLoadKey((key) => key + 1);
                  }}
                  style={({ pressed }) => [
                    styles.retryButton,
                    { borderColor: theme.text },
                    pressed && styles.pressed,
                  ]}>
                  <ThemedText type="smallBold">Try again</ThemedText>
                </Pressable>
              </>
            ) : (
              <ActivityIndicator color={theme.text} />
            )}
          </View>
        ) : (
          <>
            {error && !removing ? (
              <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
                {error}
              </ThemedText>
            ) : null}
            {notice ? (
              <ThemedText type="small" themeColor="textSecondary">
                {notice}
              </ThemedText>
            ) : null}

            {list.servers.map((server) => {
              const allowed = server.tools.filter((tool) => tool.enabled).map((tool) => tool.name);
              const isFull = allowed.length >= list.maxEnabledTools;
              return (
                <View key={server.id} style={styles.section}>
                  <SectionLabel>{`${allowed.length} of ${server.tools.length} tools allowed (max ${list.maxEnabledTools})`}</SectionLabel>
                  <Group>
                    <View style={styles.row}>
                      <View style={styles.rowText}>
                        <ThemedText style={styles.serverName}>{server.name}</ThemedText>
                        <ThemedText type="small" themeColor="textSecondary">
                          {server.host}
                        </ThemedText>
                      </View>
                      <Switch
                        accessibilityLabel={`Use ${server.name}`}
                        value={server.enabled}
                        disabled={busy !== null}
                        onValueChange={(enabled) => void handleChange(server, { enabled })}
                      />
                    </View>
                    {server.tools.map((tool) => (
                      <View key={tool.name} style={[styles.row, !server.enabled && styles.disabled]}>
                        <View style={styles.rowText}>
                          <ThemedText type="smallBold">{tool.name}</ThemedText>
                          {tool.description ? (
                            <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                              {tool.description}
                            </ThemedText>
                          ) : null}
                          {tool.readOnly ? null : (
                            <Pill label="May make changes" color={TINTS.amber} />
                          )}
                        </View>
                        <Switch
                          accessibilityLabel={`Allow ${tool.name}${tool.readOnly ? '' : ', may make changes'}`}
                          value={tool.enabled}
                          disabled={busy !== null || !server.enabled || (isFull && !tool.enabled)}
                          onValueChange={(on) =>
                            void handleChange(server, {
                              enabledTools: on
                                ? [...allowed, tool.name]
                                : allowed.filter((item) => item !== tool.name),
                            })
                          }
                        />
                      </View>
                    ))}
                  </Group>
                  <View style={styles.actions}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Refresh the tools of ${server.name}`}
                      disabled={busy !== null}
                      hitSlop={8}
                      onPress={() => void handleRefresh(server)}>
                      <ThemedText type="smallBold" themeColor="textSecondary">
                        {busy === server.id ? 'Saving…' : 'Refresh tools'}
                      </ThemedText>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${server.name}`}
                      haptic="warning"
                      disabled={busy !== null}
                      hitSlop={8}
                      onPress={() => {
                        setError(null);
                        setRemoving(server);
                      }}>
                      <ThemedText type="smallBold" style={styles.errorText}>
                        Remove
                      </ThemedText>
                    </Pressable>
                  </View>
                </View>
              );
            })}

            {list.servers.length < list.maxServers ? (
              <View style={styles.section}>
                <SectionLabel>Add an MCP server</SectionLabel>
                {field('url', 'Server URL', 'https://mcp.example.com/mcp')}
                {field('name', 'Name, optional', 'Name (optional)')}
                {field('token', 'Access token, optional', 'Access token (if it needs one)')}
                <ThemedText type="small" themeColor="textSecondary">
                  Only add servers you trust. They receive what {name} sends to their tools, and your
                  token is stored encrypted. Tools that may make changes stay off until you allow
                  them.
                </ThemedText>
                <Pressable
                  accessibilityRole="button"
                  disabled={!canAdd}
                  onPress={() => void handleAdd()}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    { backgroundColor: AGENT_COLORS.blue },
                    !canAdd && styles.disabled,
                    pressed && styles.pressed,
                  ]}>
                  {busy === 'add' ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <ThemedText type="smallBold" style={styles.primaryLabel}>
                      Connect
                    </ThemedText>
                  )}
                </Pressable>
              </View>
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                An agent can have up to {list.maxServers} connections. Remove one to add another.
              </ThemedText>
            )}
          </>
        )}
      </SubPage>
      {removing ? (
        <ConfirmDeleteDialog
          title={`Remove ${removing.name}?`}
          message={`${name} can no longer use its tools, and the saved token is deleted.`}
          deleting={busy === removing.id}
          error={error}
          onCancel={() => {
            setError(null);
            setRemoving(null);
          }}
          onConfirm={() => void handleRemove()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  section: {
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
  },
  rowText: {
    flex: 1,
    gap: Spacing.one,
  },
  serverName: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
  },
  input: {
    borderWidth: 1.5,
    borderRadius: 16,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    fontSize: 16,
  },
  primaryButton: {
    borderRadius: 999,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryLabel: {
    color: '#FFFFFF',
    fontSize: 17,
  },
  retryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
