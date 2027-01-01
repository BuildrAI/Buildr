import type { ReactNode } from 'react';
import './composer-footer.css';

type Props = {
  children: ReactNode;
  location?: ReactNode;
  reviewHint?: string;
};

export function ComposerFooter({ children, location, reviewHint }: Props) {
  return <div className="ac-composer-footer">
    <div className="ac-location-meta">{location}</div>
    {children}
    <div className="ac-footer-hint">
      {reviewHint ? <small title={reviewHint}>{reviewHint}</small> :
        <small className="ac-location-keys">Enter 发送 · Shift+Enter 换行</small>}
    </div>
  </div>;
}
