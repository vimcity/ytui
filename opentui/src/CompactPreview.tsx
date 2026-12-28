import { TextAttributes } from "@opentui/core";
import { useEffect, useState } from "react";
import type { RuntimeConfig } from "./config.js";
import { CachedThumbnail } from "./CachedThumbnail.js";
import { clean, type Video } from "./model.js";
import { cachedThumbnail } from "./services.js";
import { colors, infoColors } from "./theme.js";
import { Line } from "./ui.js";
import { VideoMeta } from "./VideoMeta.js";

export function CompactPreview({
  video,
  config,
  showThumbnail = true,
  directory,
  version,
  width,
  height,
  status,
  onExpand,
}: {
  video: Video;
  config: RuntimeConfig;
  showThumbnail?: boolean;
  directory: string;
  version: number;
  width: number;
  height: number;
  status: string | null;
  onExpand: () => void;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const path = cachedThumbnail(video, config, directory);
  const imageKey = `${path}-${version}`;
  const imageFailed = failed === imageKey;
  useEffect(() => setFailed(null), [imageKey]);
  const imageWidth = Math.min(Math.floor(width * 0.38), Math.floor((height * 32) / 9));
  const copyWidth = Math.max(1, width - imageWidth - 4);
  return (
    <box
      id="compact-preview"
      width={width}
      height={height}
      flexShrink={0}
      flexDirection="row"
      gap={2}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={colors.black}
      onMouseDown={(event) => {
        if (event.button === 0) onExpand();
      }}
    >
      <box
        width={imageWidth}
        height={height}
        flexShrink={0}
        justifyContent="center"
        alignItems="center"
      >
        {showThumbnail && path && !imageFailed ? (
          <CachedThumbnail
            id="compact-thumbnail"
            path={path}
            version={version}
            protocol={config.imageProtocol}
            width={imageWidth}
            height={height}
            onError={() => setFailed(imageKey)}
          />
        ) : showThumbnail ? (
          <text fg={colors.subtle} wrapMode="word">
            {imageFailed
              ? "Image unavailable · i retries"
              : (status ?? "Image not cached · i loads")}
          </text>
        ) : null}
      </box>
      <box
        width={copyWidth}
        height={height}
        flexDirection="column"
        justifyContent="center"
        overflow="hidden"
      >
        <box height={2} flexShrink={0}>
          <text
            fg={infoColors.title}
            attributes={TextAttributes.BOLD}
            wrapMode="word"
            maxHeight={2}
            truncate
          >
            {clean(video.title, 500)}
          </text>
        </box>
        <VideoMeta video={video} showDate={false} />
        {height >= 6 && <Line fg={colors.subtle}>Click to expand · Tab switches panes</Line>}
      </box>
    </box>
  );
}
