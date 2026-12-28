import type { NativeImage } from "@opentui/core";
import { useEffect, useRef, useState } from "react";
import type { RuntimeConfig } from "./config.js";
import { loadCachedThumbnail } from "./thumbnailPresentation.js";

export function CachedThumbnail({
  id,
  path,
  version,
  protocol,
  width,
  height,
  onError,
}: {
  id: string;
  path: string;
  version: number;
  protocol: RuntimeConfig["imageProtocol"];
  width: number;
  height: number;
  onError: (error: unknown) => void;
}) {
  const key = `${path}-${version}`;
  const [loaded, setLoaded] = useState<{ key: string; image: NativeImage } | null>(null);
  const ownedImage = useRef<NativeImage | null>(null);
  const errorHandler = useRef({ key, onError });
  errorHandler.current = { key, onError };
  useEffect(() => {
    const requestKey = `${path}-${version}`;
    const controller = new AbortController();
    let owned: NativeImage | null = null;
    void loadCachedThumbnail(path, controller.signal).then(
      (image) => {
        if (controller.signal.aborted || errorHandler.current.key !== requestKey) {
          image.dispose();
          return;
        }
        owned = image;
        ownedImage.current = image;
        setLoaded({ key: requestKey, image });
      },
      (error: unknown) => {
        if (!controller.signal.aborted && errorHandler.current.key === requestKey)
          errorHandler.current.onError(error);
      },
    );
    return () => {
      controller.abort();
      // A previous key can return before its replacement finishes loading. Never
      // reuse that key's disposed state; the renderer retains its own handle.
      if (ownedImage.current === owned) ownedImage.current = null;
      owned?.dispose();
    };
  }, [path, version]);

  if (loaded?.key !== key || loaded.image !== ownedImage.current)
    return <box width={width} height={height} flexShrink={0} />;
  return (
    <image
      id={id}
      key={key}
      source={loaded.image}
      protocol={protocol}
      fit="fit"
      width={width}
      height={height}
      flexShrink={0}
      onError={onError}
    />
  );
}
