import { TextAttributes } from "@opentui/core";
import { useState } from "react";
import type { RuntimeConfig } from "./config.js";
import { clean, type Video } from "./model.js";
import { cachedThumbnail } from "./services.js";
import { VideoMeta } from "./VideoMeta.js";
import { colors, infoColors } from "./theme.js";
import { Line } from "./ui.js";

export function SearchRow({
  video,
  active,
  config,
  directory,
  version,
  error,
  onSelect,
  marked = false,
}: {
  video: Video;
  active: boolean;
  config: RuntimeConfig;
  directory: string;
  version: number;
  marked?: boolean;
  error?: string | undefined;
  onSelect?: () => void;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const path = cachedThumbnail(video, config, directory);
  return (
    <box
      id={`search-video-${video.id}`}
      onMouseDown={(event) => {
        if (event.button === 0) onSelect?.();
      }}
      height={6}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={active ? colors.panel : colors.background}
    >
      {path && failed !== `${path}-${version}` ? (
        <image
          id={`result-image-${video.id}`}
          key={`${path}-${version}`}
          source={path}
          width={20}
          height={5}
          flexShrink={0}
          protocol={config.imageProtocol}
          fit="fit"
          onError={() => setFailed(`${path}-${version}`)}
        />
      ) : (
        <box width={20} height={5} flexShrink={0} alignItems="center" justifyContent="center">
          <text fg={colors.muted}>
            {error || failed ? "Image unavailable\ni retries selected" : "No cached image"}
          </text>
        </box>
      )}
      <box flexGrow={1} minWidth={1} flexDirection="column" paddingLeft={1} overflow="hidden">
        <box height={2} marginBottom={1}>
          <text
            attributes={active ? TextAttributes.BOLD : 0}
            fg={active ? colors.text : infoColors.title}
            wrapMode="word"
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
