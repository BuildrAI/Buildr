export type FeedPosition = { following: boolean; top: number };

export function alignFeed(view: HTMLElement, position: FeedPosition) {
  if (!position.following || !view.clientHeight) return;
  view.scrollTop = view.scrollHeight;
  position.top = view.scrollTop;
}

// Markdown, attachments and the split layout can settle after the last message
// is committed. The viewport and the message stack resize independently.
export function observeFeedLayout(view: HTMLElement, content: HTMLElement, position: FeedPosition) {
  const observer = new ResizeObserver(() => alignFeed(view, position));
  observer.observe(view);
  observer.observe(content);
  return () => observer.disconnect();
}

export function trackFeedScroll(view: HTMLElement, position: FeedPosition) {
  const top = view.scrollTop;
  const up = top < position.top;
  const gap = view.scrollHeight - view.clientHeight - top;
  // A queued scroll (including native scroll anchoring) can arrive after the
  // content grew but before ResizeObserver. A larger gap alone isn't a scroll up.
  if (up && gap > 1) position.following = false;
  if (top > position.top && gap < 80) position.following = true;
  position.top = top;
  return up;
}
