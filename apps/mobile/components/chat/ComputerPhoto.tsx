import { useState } from "react";
import { Image, StyleSheet, View } from "react-native";

import { Skeleton } from "@/components/ui";
import { useComputerFilePreview } from "@/lib/queries/use-computer-file-preview";

import { AttachmentFileChip, type ComputerPhotoRequest } from "./MessageAttachments";

/**
 * A message's photo read from the computer, signed in as the person. Its place
 * is held while it is asked for, and it is named instead when it cannot be shown.
 */
export function ComputerPhoto({ path, label, style, fit }: ComputerPhotoRequest) {
  const { preview, isPending } = useComputerFilePreview(path);
  const [failedPreview, setFailedPreview] = useState<typeof preview>();
  const [width, setWidth] = useState(0);
  const isReplyPhoto = fit === "contain";
  const frameStyle = [style, isReplyPhoto && width > 0 ? { height: width } : null];

  if (isPending) return <Skeleton testID="message-photo-loading" style={frameStyle} />;
  if (preview?.kind !== "image" || preview === failedPreview) return <AttachmentFileChip label={label} />;
  // Give the reply image an explicit height once its full-width frame is measured.
  return (
    <View
      testID="message-photo-frame"
      onLayout={isReplyPhoto ? ({ nativeEvent }) => setWidth(nativeEvent.layout.width) : undefined}
      style={[frameStyle, styles.frame]}
    >
      <Image
        accessibilityLabel={label}
        source={{ uri: preview.uri, headers: { Authorization: preview.authorization } }}
        resizeMode={fit}
        onError={() => setFailedPreview(preview)}
        style={styles.photo}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { overflow: "hidden" },
  photo: { ...StyleSheet.absoluteFill, width: "100%", height: "100%" },
});
