export type FeedPosition = { following: boolean; top: number };

export function alignFeed(view: HTMLElement, position: FeedPosition) {
  if (!position.following || !view.clientHeight) return;
  view.scrollTop = view.scrollHeight;
  position.top = view.scrollTop;
}

// Markdown, attachments and the split layout can settle after the last message
// is committed. The viewport and the message stack resize independently.
export function observeFeedLayout(view: HTMLElement, content: HTMLElement, position: FeedPosition, onLayout?: () => void) {
  const observer = new ResizeObserver(() => {
    alignFeed(view, position);
    onLayout?.();
  });
  observer.observe(view);
  observer.observe(content);
  return () => observer.disconnect();
}

// The button can disappear before the reader reaches the actual end.
export function latestButtonVisible(gap: number, visible: boolean) {
  if (gap > 48) return true;
  if (gap < 16) return false;
  return visible;
}

export function atFeedBottom(view: HTMLElement) {
  return view.scrollHeight - view.clientHeight - view.scrollTop <= 1;
}

export function trackFeedScroll(view: HTMLElement, position: FeedPosition, exactBottom = false) {
  const top = view.scrollTop;
  const up = top < position.top;
  const gap = view.scrollHeight - view.clientHeight - top;
  // A queued scroll (including native scroll anchoring) can arrive after the
  // content grew but before ResizeObserver. A larger gap alone isn't a scroll up.
  if (up && gap > 1) position.following = false;
  if (top > position.top && (exactBottom ? atFeedBottom(view) : gap < 80)) position.following = true;
  position.top = top;
  return up;
}

// Only move the feed, not the surrounding workbench or the document.
export function alignUnread(view: HTMLElement, marker: HTMLElement, position: FeedPosition) {
  position.following = false;
  view.scrollTop += marker.getBoundingClientRect().top - view.getBoundingClientRect().top - 12;
  position.top = view.scrollTop;
  position.following = atFeedBottom(view);
}
