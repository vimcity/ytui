import { clean, durationLabel, relativeDate, type Video } from "./model.js";
import { colors, infoColors } from "./theme.js";
import { Line } from "./ui.js";

export function VideoMeta({
  video,
  showDate = true,
  showCreator = true,
  indent = false,
}: {
  video: Video;
  showDate?: boolean;
  showCreator?: boolean;
  indent?: boolean;
}) {
  return (
    <Line>
      {indent && "  "}
      {showCreator && (
        <span
          fg={
            video.channel === "Unknown creator" || !video.channel
              ? colors.subtle
              : infoColors.creator
          }
        >
          {clean(video.channel || "Unknown creator", 200)}
        </span>
      )}
      {showDate && (
        <>
          {showCreator && <span fg={colors.subtle}> · </span>}
          <span fg={video.published ? infoColors.date : colors.subtle}>
            {video.published ? "~" : ""}
            {relativeDate(video.published)}
          </span>
        </>
      )}
      {(showCreator || showDate) && <span fg={colors.subtle}> · </span>}
      <span fg={video.duration === null ? colors.subtle : infoColors.duration}>
        {durationLabel(video.duration)}
      </span>
      {video.later && <span fg={infoColors.saved}> · saved</span>}
      {video.watched ? (
        <span fg={infoColors.watched}> · marked watched</span>
      ) : (
        Boolean(video.history_events?.length) && <span fg={infoColors.watched}> · visited</span>
      )}
      {video.download && <span fg={infoColors.saved}> · downloaded</span>}
      {video.liked && <span fg={infoColors.date}> · liked</span>}
    </Line>
  );
}
