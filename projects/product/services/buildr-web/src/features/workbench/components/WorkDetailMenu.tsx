import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Dropdown, type MenuProps } from 'antd';
import { EllipsisOutlined } from '@ant-design/icons';

function MenuPopup({ open, children }: { open: boolean; children: ReactNode }) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) popup.current?.querySelector<HTMLElement>('[role="menu"]')?.focus({ preventScroll: true });
  }, [open]);
  return <div ref={popup}>{children}</div>;
}

export function WorkDetailMenu({ label, menu, disabled }: {
  label: string;
  menu: MenuProps;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function closeAndRestoreFocus() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  return <div className="development-detail-tools" onKeyDownCapture={event => {
    if (!open || (event.key !== 'Escape' && event.key !== 'Tab')) return;
    event.stopPropagation();
    if (event.key === 'Escape') event.preventDefault();
    closeAndRestoreFocus();
  }}>
    <Dropdown trigger={['click']} disabled={disabled} open={open} onOpenChange={setOpen}
      popupRender={content => <MenuPopup open={open}>{content}</MenuPopup>} menu={{
        ...menu,
        onClick: info => {
          closeAndRestoreFocus();
          menu.onClick?.(info);
        },
      }}>
      <Button ref={trigger} type="text" className="development-detail-menu" icon={<EllipsisOutlined aria-hidden />}
        disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-label={label} />
    </Dropdown>
  </div>;
}
