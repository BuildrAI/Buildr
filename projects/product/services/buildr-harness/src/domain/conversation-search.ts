/** Bound the number of message scans per conversation, as in history search. */
export function conversationSearchTerms(query?: string) {
  return (query ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
}
