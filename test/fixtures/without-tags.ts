/** The text of server-rendered HTML, with `gap` in place of each tag. Entities stay as they are. */
export function withoutTags(html: string, gap = ""): string {
  return html.split(/<[^>]*>/u).join(gap);
}
