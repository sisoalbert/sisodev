import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';

import { AgentModelPicker } from '@/components/agent-model-picker';
import { DANGER, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { useSession } from '@/context/session';
import { haptic } from '@/lib/haptics';
import { useAgentsStore } from '@/store/agents-store';

/** Picks the AI model an agent replies with (`/agents/model?id=…`). A tap saves it. */
export default function AgentModelScreen() {
  const { session } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const agent = useAgentsStore((state) => state.agents.find((item) => item.userId === id));
  const loadAgents = useAgentsStore((state) => state.load);
  const listError = useAgentsStore((state) => state.error);
  const setModel = useAgentsStore((state) => state.setModel);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The chat details page does not fill the list, and neither does a link.
  useEffect(() => {
    if (session) void loadAgents(session);
  }, [session, loadAgents]);

  const handleChange = async (model: string) => {
    if (!session || !id || savingId) return;
    setSavingId(model);
    setError(null);
    try {
      await setModel(session, id, model);
      haptic('success');
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Could not change the model');
    } finally {
      setSavingId(null);
    }
  };

  const message = error ?? (agent ? null : listError);

  return (
    <SubPage
      title="Model"
      subtitle={`The AI model ${agent?.name ?? 'your agent'} uses from its next reply.`}
      backHref="/new-chat">
      {message ? (
        <ThemedText accessibilityRole="alert" type="small" style={{ color: DANGER }}>
          {message}
        </ThemedText>
      ) : null}
      <AgentModelPicker
        value={agent?.model ?? null}
        onChange={handleChange}
        savingId={savingId}
        disabled={!agent || savingId !== null}
      />
    </SubPage>
  );
}
