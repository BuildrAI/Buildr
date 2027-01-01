import { useContext, type ReactNode } from 'react';
import { Modal } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import { WorkspaceViewActiveContext } from '../app/pageTabs';
import { WorkEnvironmentVisibleContext } from '../app/work-environment-visibility';

export type ModalShellProps = {
  active?: boolean;
  open: boolean;
  /** 标识行（eyebrow），如「工作空间」「计划」。 */
  eyebrow?: string;
  title: string;
  /** 副标题，通常为对象上下文。 */
  sub?: ReactNode;
  onClose: () => void;
  /** 底部区域：状态文案 + 主按钮，由调用方组合。 */
  footer?: ReactNode;
  width?: number | string;
  children: ReactNode;
  maskClosable?: boolean;
  keyboard?: boolean;
  closeAriaLabel?: string;
  closeDisabled?: boolean;
  /** 头部额外动作（在关闭按钮左侧）。 */
  extra?: ReactNode;
  rootClassName?: string;
  /** 透传给弹窗内部主容器的 id（供既有测试与锚点引用）。 */
  id?: string;
  titleId?: string;
  afterOpenChange?: (visible: boolean) => void;
};

/**
 * 统一居中遮罩弹窗壳（对齐模型管理弹窗视觉与结构）：
 * 固定头部 + 可滚动正文 + 固定底部，短内容自然包裹、长内容仅滚动正文。
 * 通过 Ant Design Modal 原生 title/closable 确保 role="dialog" 拥有准确的 aria-labelledby。
 */
export function ModalShell({
  open,
  active = true,
  eyebrow,
  title,
  sub,
  onClose,
  footer,
  width = 'min(640px, calc(100vw - 32px))',
  children,
  maskClosable = true,
  keyboard = true,
  closeAriaLabel = '关闭',
  closeDisabled = false,
  extra,
  rootClassName,
  afterOpenChange,
  id,
  titleId,
}: ModalShellProps) {
  const viewActive = useContext(WorkspaceViewActiveContext);
  const environmentVisible = useContext(WorkEnvironmentVisibleContext);
  const surfaceActive = active && viewActive && environmentVisible;
  const hasMetaRow = Boolean(eyebrow || sub || extra);
  return (
    <Modal
      open={open && surfaceActive}
      centered
      width={width}
      closable={{
        closeIcon: <CloseOutlined />,
        disabled: closeDisabled,
        'aria-label': closeAriaLabel,
      }}
      maskClosable={maskClosable}
      keyboard={keyboard}
      title={<span className="modal-shell-title" id={titleId}>{title}</span>}
      footer={footer ?? null}
      rootClassName={['modal-shell', hasMetaRow ? 'has-meta-row' : '', rootClassName].filter(Boolean).join(' ')}
      className="modal-shell-dialog"
      onCancel={onClose}
      destroyOnClose={!open || surfaceActive}
      modalRender={content => (id ? <div id={id} className="modal-shell-frame">{content}</div> : content)}
      afterOpenChange={visible => {
        // Hiding a cached view is not a domain close and must retain its draft.
        if (surfaceActive || !open) afterOpenChange?.(visible);
      }}
    >
      {hasMetaRow ? (
        <div className="modal-shell-meta">
          <div className="modal-shell-meta-text">
            {eyebrow ? <span className="modal-shell-eyebrow">{eyebrow}</span> : null}
            {sub ? <span className="modal-shell-sub">{sub}</span> : null}
          </div>
          {extra ? <div className="modal-shell-extra">{extra}</div> : null}
        </div>
      ) : null}
      <div className="modal-shell-scroll">
        {children}
      </div>
    </Modal>
  );
}
