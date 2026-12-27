import { TextAttributes } from "@opentui/core";
import { useRef, useState } from "react";
import { classifyLink } from "./links.js";
import { colors, infoColors } from "./theme.js";

export function DescriptionLink({
  url,
  text,
  index,
  active,
  version,
  onActivate,
  onSelect,
}: {
  url: string;
  text: string;
  index: number;
  active: boolean;
  version: string;
  onActivate: (url: string) => void;
  onSelect: (index: number) => void;
}) {
  const [hover, setHover] = useState(false);
  const dragged = useRef(false);
  const pressed = useRef(false);
  const external = classifyLink(url).kind === "external";
  return (
    <text
      id={`detail-link-${index}`}
      key={`${version}-${index}`}
      fg={active || hover ? colors.background : infoColors.link}
      bg={active || hover ? infoColors.link : colors.background}
      wrapMode="word"
      flexShrink={0}
      selectable
      selectionBg={infoColors.link}
      selectionFg={colors.background}
      attributes={TextAttributes.UNDERLINE}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => {
        setHover(false);
        pressed.current = false;
      }}
      onMouseDown={(event) => {
        dragged.current = false;
        pressed.current = event.button === 0;
      }}
      onMouseDrag={() => {
        dragged.current = true;
      }}
      onMouseUp={(event) => {
        if (pressed.current && !dragged.current) {
          event.stopPropagation();
          onSelect(index);
          onActivate(url);
        }
        pressed.current = false;
      }}
    >
      {external ? <a href={url}>{text}</a> : text}
    </text>
  );
}
