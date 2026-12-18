type Source = { title: string; id: string; startAt?: { toMillis(): number } | null };
export function sourceLabel(event: Source, events: Source[]) {
  const time = event.startAt?.toMillis();
  const date = time == null ? "日時未設定" : new Date(time).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short",
  });
  const same = events.filter(other => other.title === event.title &&
    Math.floor((other.startAt?.toMillis() ?? -1) / 60000) === Math.floor((time ?? -1) / 60000));
  const suffix = same.length > 1 || time == null ? " · " + event.id : "";
  return date + " " + event.title + suffix;
}
