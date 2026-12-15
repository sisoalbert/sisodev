import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';

export type SummariseResult = {
  summary: string;
  model: string;
};

export async function summariseNote(
  token: string,
  input: { content: string; title?: string }
): Promise<SummariseResult> {
  const response = await authFetch('/api/v1/ai/summarise', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }

  return (await response.json()) as SummariseResult;
}
