import type { ChatComposerProps } from '@/hooks/use-chat-composer.web';

const DEFAULTS: ChatComposerProps = {};

/** Native uses the chat library's own message box; only web needs the changes in `.web.tsx`. */
export function useChatComposer(): ChatComposerProps {
  return DEFAULTS;
}
