import { tokenizeKeywords } from "../routing/qrp";
import type { QueryDescriptor, ShareFile } from "../types";

export type ShareSearchName = Pick<ShareFile, "name" | "keywords">;

function matchSearch(
  entry: ShareSearchName,
  term: string,
  keywords: string[],
): boolean {
  const name = entry.name.toLowerCase();
  if (!keywords.length) return name.includes(term);
  return keywords.every(
    (keyword) =>
      entry.keywords.includes(keyword) || name.includes(keyword),
  );
}

/** Match a share against query keywords and content URNs. */
export function matchQuery(
  q: QueryDescriptor,
  share: ShareSearchName & Pick<ShareFile, "sha1Urn">,
  memberNames: ShareSearchName[] = [],
): boolean {
  if (q.urns.length) {
    if (!share.sha1Urn) return false;
    const urnSet = new Set(q.urns.map((x) => x.toLowerCase()));
    if (!urnSet.has(share.sha1Urn.toLowerCase())) return false;
  }
  const term = q.search.trim();
  if (!term) return q.urns.length > 0;
  const keywords = tokenizeKeywords(term);
  const search = term.toLowerCase();
  return (
    matchSearch(share, search, keywords) ||
    memberNames.some((member) => matchSearch(member, search, keywords))
  );
}
