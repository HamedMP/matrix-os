import { chatMemoryView } from "@matrix-os/contracts/mobile";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { warningHaptic } from "@/lib/haptics";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { readChatLearning, setChatLearning } from "@/lib/requests/chat-memory";
import { showToast } from "@/lib/toast";

const UNAVAILABLE = "Memory unavailable. Try again.";

/**
 * M5.9: the chat's "Save what I learn here" switch. `view` is null while it is
 * read, when it cannot be, and for a shared chat, which never learns.
 */
export function useChatMemory(chatId: string | null) {
  const queryClient = useQueryClient();
  const gateway = useActiveGateway();
  const { userId, computerKey } = gateway;
  const key = ["chat-memory-learning", userId, computerKey, chatId] as const;

  const state = useQuery({
    queryKey: key,
    enabled: Boolean(chatId),
    retry: false,
    queryFn: async () => {
      const session = await gateway.session();
      if (!session || !chatId) throw new Error(UNAVAILABLE);
      return readChatLearning(session.getToken ?? session.token, session.gatewayUrl, chatId);
    },
  });

  const change = useMutation({
    mutationFn: async (learning: "on" | "off") => {
      const session = await gateway.session();
      const current = state.data;
      if (!session || !chatId || !current) throw new Error(UNAVAILABLE);
      return setChatLearning(session.getToken ?? session.token, session.gatewayUrl, chatId, learning, current.revision);
    },
    onSuccess: (answer) => queryClient.setQueryData(key, { ...state.data!, ...answer }),
    onError: (error: Error) => {
      warningHaptic();
      showToast(error.message, "error");
      // A refusal usually means the switch moved elsewhere; show where it is now.
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  return {
    view: chatMemoryView(state.data ?? null),
    setSave: (on: boolean) => change.mutate(on ? "on" : "off"),
    saving: change.isPending,
  };
}
