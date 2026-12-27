import { clean, validChannelId, type Library } from "./model.js";

export function manageLibrary(
  library: Library,
  command: string,
  selectedId: string | null,
): Library {
  const match = command
    .trim()
    .match(/^(new|rename|delete|add|remove|up|down|subscribe|unsubscribe)\s+(.+)$/);
  if (!match)
    throw new Error(
      "Use: new NAME · rename OLD => NEW · delete NAME · add/remove/up/down NAME · subscribe/unsubscribe UC_ID",
    );
  const [, action, raw] = match;
  const name = raw!.trim();
  const validName = (s: string) => {
    if (!s || Array.from(s).length > 60 || clean(s, 60) !== s)
      throw new Error("Playlist name must be 1–60 printable characters");
  };
  if (action === "subscribe" || action === "unsubscribe") {
    if (!validChannelId(name))
      throw new Error(
        "Use a canonical UC creator ID (visible in library export); or U to follow the selected creator",
      );
    if (action === "unsubscribe")
      return { ...library, channels: library.channels.filter((c) => c.id !== name) };
    const video = library.videos.find((v) => v.channel_id === name);
    if (library.channels.some((c) => c.id === name)) return library;
    return {
      ...library,
      channels: [
        ...library.channels,
        {
          id: name,
          name: video?.channel ?? name,
          url: `https://www.youtube.com/channel/${name}/videos`,
          refreshed_at: 0,
        },
      ],
    };
  }
  const playlists: Record<string, string[]> = Object.assign(Object.create(null), library.playlists);
  if (action === "rename") {
    const parts = name.split(" => ");
    if (parts.length !== 2) throw new Error("Use rename OLD => NEW");
    const [old, next] = parts as [string, string];
    validName(next);
    if (!Object.hasOwn(playlists, old) || Object.hasOwn(playlists, next))
      throw new Error("Old playlist missing or new name already exists");
    playlists[next] = playlists[old]!;
    delete playlists[old];
  } else if (action === "new") {
    validName(name);
    if (Object.hasOwn(playlists, name)) throw new Error("Playlist already exists");
    playlists[name] = [];
  } else {
    if (!Object.hasOwn(playlists, name)) throw new Error("Playlist not found");
    if (action === "delete") delete playlists[name];
    else {
      if (!selectedId || !library.videos.some((v) => v.id === selectedId))
        throw new Error("Select a saved/local video first");
      const ids = [...playlists[name]!];
      const index = ids.indexOf(selectedId);
      if (action === "add" && index < 0) ids.push(selectedId);
      if (action === "remove" && index >= 0) ids.splice(index, 1);
      if ((action === "up" || action === "down") && index >= 0) {
        const next = Math.max(0, Math.min(ids.length - 1, index + (action === "up" ? -1 : 1)));
        [ids[index], ids[next]] = [ids[next]!, ids[index]!];
      }
      playlists[name] = ids;
    }
  }
  return { ...library, playlists };
}
