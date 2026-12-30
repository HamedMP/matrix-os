import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef } from "react";

import { computerFileRoute, resolveChatFile } from "@/lib/computer-files";
import { showToast } from "@/lib/toast";

import type { OpenChatFile } from "./chat-files";

/**
 * Opens a file named in the chat above it, so going back returns to the same
 * place. The same function while the chat changes: every reply is drawn with it.
 */
export function useOpenChatFile(detail: CanonicalChatDetailResponse | null): OpenChatFile {
  const router = useRouter();
  const latest = useRef(detail);
  useEffect(() => { latest.current = detail; }, [detail]);
  return useCallback((target, messageId) => {
    const file = resolveChatFile(target, latest.current, messageId);
    if (file) router.push(computerFileRoute(file) as never);
    else showToast("This file cannot be opened from here.", "error");
  }, [router]);
}
