import { TextAttributes } from "@opentui/core";
import { useState } from "react";
import type { RuntimeConfig } from "./config.js";
import { CachedThumbnail } from "./CachedThumbnail.js";
import { clean, type Video } from "./model.js";
import { cachedThumbnail } from "./services.js";
import { VideoMeta } from "./VideoMeta.js";
import { colors, infoColors } from "./theme.js";
import { Line } from "./ui.js";

export const SEARCH_ROW_HEIGHT = 4;

export function SearchRow({
  video,
  active,
  config,
  showThumbnail = true,
  directory,
  version,
  error,
  onSelect,
  marked = false,
}: {
  video: Video;
  active: boolean;
  config: RuntimeConfig;
  showThumbnail?: boolean;
  directory: string;
  version: number;
  marked?: boolean;
  error?: string | undefined;
  onSelect?: () => void;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const path = cachedThumbnail(video, config, directory);
  const imageKey = `${path}-${version}`;
  const imageFailed = failed === imageKey;
  return (
    <box
      id={`search-video-${video.id}`}
      onMouseDown={(event) => {
        if (event.button === 0) onSelect?.();
      }}
      height={SEARCH_ROW_HEIGHT}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={active ? colors.panel : colors.background}
    >
      {showThumbnail && path && !imageFailed ? (
        <CachedThumbnail
          id={`result-image-${video.id}`}
          path={path}
          version={version}
          width={16}
          height={SEARCH_ROW_HEIGHT}
          protocol={config.imageProtocol}
          onError={() => setFailed(imageKey)}
        />
      ) : (
        <box
          width={16}
          height={SEARCH_ROW_HEIGHT}
          flexShrink={0}
          alignItems="center"
          justifyContent="center"
        >
          {showThumbnail && (
            <text fg={colors.muted}>
              {error || imageFailed ? "Image unavailable\ni retries" : "No cached image"}
            </text>
          )}
        </box>
      )}
      <box flexGrow={1} minWidth={1} flexDirection="column" paddingLeft={1} overflow="hidden">
        <box height={2} flexShrink={0} overflow="hidden">
          <text
            attributes={active ? TextAttributes.BOLD : 0}
            fg={active ? colors.text : infoColors.title}
            wrapMode="word"
            maxHeight={2}
            truncate
          >
            <span fg={marked ? colors.green : active ? colors.accent : colors.subtle}>
              {marked ? "✓" : active ? "▎" : " "}
            </span>
            {` ${clean(video.title, 500)}${marked ? " [selected]" : ""}`}
          </text>
        </box>
        <Line fg={infoColors.creator}>
          {"  "}
          {clean(video.channel, 200)}
        </Line>
        <VideoMeta video={video} showCreator={false} indent />
      </box>
    </box>
  );
}
