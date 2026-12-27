import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useEffect, useMemo, useState, type RefObject } from "react"
import type { RuntimeConfig } from "./config.js"
import { DescriptionLink } from "./DescriptionLink.js"
import { descriptionParts } from "./links.js"
import { clean, compact, videoUrl, type Video } from "./model.js"
import { cachedThumbnail } from "./services.js"
import { colors, infoColors } from "./theme.js"
import { Divider, EmptyState, Line } from "./ui.js"
import { VideoMeta } from "./VideoMeta.js"

export function Detail({ video, width, height, config, directory, imageVersion, scrollRef, thumbnailStatus, linkIndex, onLinkSelect, onLinkOpen }: {
  linkIndex: number; onLinkSelect: (index: number) => void; onLinkOpen: (url: string) => void; thumbnailStatus: string | null; video: Video | null; width: number; height: number; config: RuntimeConfig; directory: string; imageVersion: number; scrollRef: RefObject<ScrollBoxRenderable | null>
}) {
  const [imageError, setImageError] = useState<string | null>(null)
  useEffect(() => { setImageError(null); scrollRef.current?.scrollTo(0) }, [video?.id, imageVersion, scrollRef])
  const parts = useMemo(() => descriptionParts((video?.description || "No description cached. Press m to fetch selected-video details.").split("\n").map((line) => clean(line, 10_000)).join("\n")), [video?.description])
  useEffect(() => {
    const scroll = scrollRef.current
    if (linkIndex < 0 || !scroll) return
    const link = scroll.content.findDescendantById(`detail-link-${linkIndex}`)
    // OpenTUI's nearest-edge helper skips links exactly as tall as the viewport.
    if (link && link.height === scroll.viewport.height) scroll.scrollBy(link.y - scroll.viewport.y)
    else scroll.scrollChildIntoView(`detail-link-${linkIndex}`)
  }, [linkIndex, scrollRef])
  if (!video) return <EmptyState lines={["No video selected."]} />

  const contentWidth = Math.max(1, width - 2)
  const titleRows = Math.min(2, Math.max(1, height - 1))
  const stats = [[video.view_count, "views", infoColors.stats], [video.like_count, "likes", infoColors.saved], [video.comment_count, "comments", infoColors.watched]] as const
  const counts = stats.filter(([value]) => typeof value === "number")
  const url = videoUrl(video)
  const urlRows = Math.max(1, Math.ceil(url.length / contentWidth))
  const metadataRows = 2 + (counts.length ? 1 : 0) + (!video.details_fetched_at ? 1 : 0)
  const fixedRows = titleRows + metadataRows + 1 + urlRows
  // When fixed chrome would crowd out the description, let secondary details scroll instead.
  const compactLayout = height < fixedRows + 2
  const guidanceRows = height >= 4 ? 1 : 0
  const descriptionRows = compactLayout ? 1 : 3
  const decorationRows = !compactLayout && height >= fixedRows + descriptionRows + 6 ? 3 : 0
  const imageSpace = Math.max(0, height - (compactLayout ? titleRows + guidanceRows : fixedRows) - descriptionRows - decorationRows)
  const imageHeight = imageSpace >= 3 ? Math.min(20, Math.max(3, Math.floor(height * 0.4)), imageSpace) : 0
  const thumbnail = cachedThumbnail(video, config, directory)
  const thumbnailMessage = imageError ? `i: reload image · ${imageError}` : config.thumbnailMode === "off" ? "Thumbnails disabled in config" : thumbnail && imageHeight === 0 ? "Enlarge terminal for image" : thumbnailStatus ?? "Thumbnail not cached · i: download"
  const releaseDate = video.published ? `~${new Date(video.published * 1000).toISOString().slice(0, 10)}` : null
  const releaseLabel = releaseDate ? contentWidth >= 34 ? `Released ${releaseDate} · approximate` : contentWidth >= 20 ? `Released ${releaseDate}` : releaseDate : "Release date unknown"
  const videoLinkIndex = parts.filter((part) => part.url).length
  const videoLink = <DescriptionLink version={video.id} url={url} text={url} index={videoLinkIndex} active={linkIndex === videoLinkIndex} onSelect={onLinkSelect} onActivate={onLinkOpen} />
  const metadata = <>
    <VideoMeta video={video} showDate={false} />
    <Line fg={colors.subtle}>{releaseLabel}</Line>
    {counts.length > 0 && <Line>{counts.map(([value, label, color], i) => <span key={label}><span fg={colors.subtle}>{i ? " · " : ""}</span><span fg={color}>{compact(value)} {label}</span></span>)}</Line>}
    {!video.details_fetched_at && <Line fg={colors.yellow}>{video.metadata_unavailable ? "Metadata unavailable · m retries" : "m: resolve this video · Y: resolve this view"}</Line>}
  </>

  return <box width={width} height={height} flexDirection="column" paddingLeft={1} paddingRight={1} overflow="hidden">
    {thumbnail && imageHeight > 0 && !imageError
      ? <image id="selected-thumbnail" key={`${thumbnail}-${imageVersion}`} source={thumbnail} fit="fit" protocol={config.imageProtocol} width={contentWidth} height={imageHeight} flexShrink={0} onError={(error: unknown) => setImageError(clean(String(error instanceof Error ? error.message : error), 3000))} />
      : imageSpace > 0 ? <Line fg={colors.subtle}>{thumbnailMessage}</Line> : null}
    {decorationRows > 0 && <box height={1} flexShrink={0} />}
    <box height={titleRows} flexShrink={0} overflow="hidden">
      <text fg={infoColors.title} attributes={TextAttributes.BOLD} wrapMode="word" maxHeight={titleRows} truncate>{clean(video.title, 500)}</text>
    </box>
    {!compactLayout && metadata}
    {decorationRows > 0 && <Divider width={contentWidth} />}
    <scrollbox id="detail-description" ref={scrollRef} flexGrow={1} flexBasis={0} minHeight={1} focusable={false}>
      {compactLayout && <>{metadata}<Divider width={contentWidth} /></>}
      {parts.map((part, i) => part.url ? <DescriptionLink key={`${video.id}-${i}`} version={video.id} url={part.url} text={part.text} index={part.index!} active={linkIndex === part.index} onSelect={onLinkSelect} onActivate={onLinkOpen} />
        : <text key={`${video.id}-${i}`} fg={colors.text} wrapMode="word" selectable selectionBg={infoColors.link} selectionFg={colors.background}>{part.text}</text>)}
      {compactLayout && <><Divider width={contentWidth} />{videoLink}</>}
    </scrollbox>
    {decorationRows > 0 && <Divider width={contentWidth} />}
    {guidanceRows > 0 && <Line fg={colors.subtle}>[ / ] links · Enter open · drag selects</Line>}
    {!compactLayout && videoLink}
  </box>
}
